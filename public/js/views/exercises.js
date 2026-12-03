// Exercise list: search, filters, multi-select.
import { api } from '../api.js';
import { $, $$, confirmDialog, debounce, html, humanizeMuscle, store, toast } from '../ui.js';
import { openExportDialog } from '../lib/export.js';

export async function render(root) {
  const { exercises } = await api('/exercises');
  const filters = store.get('ex.filters', { q: '', muscle: '', approved: '', restrictions: '' });
  const selection = new Set(store.get('ex.selection', []).filter((id) => exercises.some((e) => e.id === id)));
  const muscles = [...new Set(exercises.flatMap((e) => e.muscle_groups))].sort();

  root.innerHTML = String(html`
    <div class="page-head">
      <div>
        <h1>Упражнения</h1>
        <div class="muted small" id="count"></div>
      </div>
      <div class="actions"><button id="export" title="ZIP со всеми одобренными видео и manifest.json">⬇ Экспорт ZIP</button><a class="btn btn-primary" href="#/import">+ Импорт</a></div>
    </div>
    <div class="toolbar">
      <input type="search" id="f-q" placeholder="Поиск по названию, slug, описанию…" value="${filters.q}">
      <select id="f-muscle">
        <option value="">Все группы мышц</option>
        ${muscles.map((m) => html`<option value="${m}" ${m === filters.muscle ? 'selected' : ''}>${humanizeMuscle(m)}</option>`)}
      </select>
      <select id="f-approved">
        <option value="">Видео: все</option>
        <option value="yes" ${filters.approved === 'yes' ? 'selected' : ''}>Есть одобренное</option>
        <option value="no" ${filters.approved === 'no' ? 'selected' : ''}>Нет одобренного</option>
      </select>
      <select id="f-restrictions">
        <option value="">Ограничения: все</option>
        <option value="yes" ${filters.restrictions === 'yes' ? 'selected' : ''}>Есть ограничения для спины</option>
        <option value="no" ${filters.restrictions === 'no' ? 'selected' : ''}>Без ограничений</option>
      </select>
    </div>
    <div class="card" style="padding:0 8px">
      <table class="table">
        <thead><tr>
          <th style="width:32px"><input type="checkbox" id="check-all" title="Выбрать все видимые"></th>
          <th style="width:64px"></th>
          <th>Упражнение</th>
          <th>Группы мышц</th>
          <th>Спина</th>
          <th>Картинки</th>
          <th>Видео</th>
        </tr></thead>
        <tbody id="rows"></tbody>
      </table>
      <div id="empty" class="empty hidden"></div>
    </div>
    <div class="selection-bar hidden" id="selbar">
      <strong id="sel-count"></strong>
      <button class="btn-ghost btn-sm" id="sel-clear">Снять выбор</button>
      <span class="spacer"></span>
      <a class="btn btn-sm" href="#/keyframes" id="sel-kf">Ключевые кадры →</a>
      <a class="btn btn-sm btn-primary" href="#/generate" id="sel-gen">Видео →</a>
      <button class="btn-danger btn-sm" id="sel-delete">Удалить</button>
    </div>`);

  const visible = () => {
    const q = filters.q.trim().toLowerCase();
    return exercises.filter((e) => {
      if (q && !`${e.name} ${e.slug} ${e.description}`.toLowerCase().includes(q)) return false;
      if (filters.muscle && !e.muscle_groups.includes(filters.muscle)) return false;
      if (filters.approved === 'yes' && !e.approved_count) return false;
      if (filters.approved === 'no' && e.approved_count) return false;
      if (filters.restrictions === 'yes' && !e.restrictions_count) return false;
      if (filters.restrictions === 'no' && e.restrictions_count) return false;
      return true;
    });
  };

  const draw = () => {
    store.set('ex.filters', filters);
    store.set('ex.selection', [...selection]);
    const list = visible();
    $('#count', root).textContent = `${list.length} из ${exercises.length}`;
    $('#rows', root).innerHTML = String(html`${list.map((e) => html`
      <tr class="${selection.has(e.id) ? 'selected' : ''}" data-id="${e.id}">
        <td class="col-check"><input type="checkbox" class="row-check" ${selection.has(e.id) ? 'checked' : ''}></td>
        <td class="col-thumb">${e.thumb_url
          ? html`<img class="thumb" src="${e.thumb_url}" alt="" loading="lazy">`
          : html`<div class="thumb thumb-empty">🏋️</div>`}</td>
        <td class="col-wide"><a class="ex-name" href="#/exercise/${e.id}">${e.name}</a><div class="muted small">${e.slug}</div></td>
        <td class="col-wide">${e.muscle_groups.map((m) => html`<span class="chip">${humanizeMuscle(m)}</span>`)}</td>
        <td class="col-wide">${e.restrictions_count ? html`<span class="badge badge-warn">⚠ ${e.restrictions_count}</span>` : html`<span class="muted small dash">—</span>`}</td>
        <td class="col-wide">${e.images_count ? html`<span class="small">🖼 ${e.images_count}</span>` : html`<span class="badge badge-muted">нет картинок</span>`}</td>
        <td class="col-wide">${e.approved_count
          ? html`<span class="badge badge-ok">✓ одобрено</span>`
          : e.videos_count ? html`<span class="badge badge-info">${e.videos_count} на проверке</span>` : html`<span class="muted small dash">—</span>`}</td>
      </tr>`)}`);
    const empty = $('#empty', root);
    empty.classList.toggle('hidden', list.length > 0);
    empty.innerHTML = exercises.length
      ? 'Ничего не найдено по фильтрам'
      : 'Упражнений пока нет. <a href="#/import">Импортируйте JSON</a>.';
    const allChecked = list.length > 0 && list.every((e) => selection.has(e.id));
    $('#check-all', root).checked = allChecked;
    $('#selbar', root).classList.toggle('hidden', selection.size === 0);
    $('#sel-count', root).textContent = `Выбрано: ${selection.size}`;
  };

  $('#export', root).addEventListener('click', () => openExportDialog().catch((e) => toast(e.message, 'err')));
  $('#f-q', root).addEventListener('input', debounce((e) => { filters.q = e.target.value; draw(); }, 150));
  for (const key of ['muscle', 'approved', 'restrictions']) {
    $(`#f-${key}`, root).addEventListener('change', (e) => { filters[key] = e.target.value; draw(); });
  }
  $('#rows', root).addEventListener('change', (e) => {
    if (!e.target.classList.contains('row-check')) return;
    const id = Number(e.target.closest('tr').dataset.id);
    e.target.checked ? selection.add(id) : selection.delete(id);
    draw();
  });
  $('#check-all', root).addEventListener('change', (e) => {
    for (const ex of visible()) e.target.checked ? selection.add(ex.id) : selection.delete(ex.id);
    draw();
  });
  $('#sel-gen', root).addEventListener('click', () => store.set('gen.exercise', null));
  $('#sel-kf', root).addEventListener('click', () => {
    const f = store.get('kf.form', {});
    store.set('kf.form', { ...f, source: 'selected' });
  });
  $('#sel-clear', root).addEventListener('click', () => { selection.clear(); draw(); });
  $('#sel-delete', root).addEventListener('click', async () => {
    const ok = await confirmDialog(`Удалить ${selection.size} упражнений вместе с картинками, кадрами и видео?`, { okText: 'Удалить', danger: true });
    if (!ok) return;
    try {
      await api('/exercises/bulk-delete', { method: 'POST', body: { ids: [...selection] } });
      toast('Удалено', 'ok');
      selection.clear();
      store.set('ex.selection', []);
      render(root);
    } catch (e) {
      toast(e.message, 'err');
    }
  });

  draw();
  $$('input[type=search]', root)[0]?.focus({ preventScroll: true });
}
