// Keyframes: plan & generate start frames for exercises × angles, then review them
// (approve / regenerate / upload own). Generation runs in the global browser queue.
import { api } from '../api.js';
import { $, $$, confirmDialog, debounce, esc, html, store, toast } from '../ui.js';
import { queue } from '../queue.js';
import { KF_GROUP, enqueueKeyframes, publish } from '../lib/keyframe-runner.js';
import { uploadImage } from '../lib/upload.js';

const ANGLE = { front: 'спереди', side: 'сбоку' };
const STATUS = {
  pending: ['badge-muted', 'в очереди'], generating: ['badge-info', 'генерация…'], review: ['badge-warn', 'на проверке'],
  approved: ['badge-ok', 'одобрен'], rejected: ['badge-muted', 'отклонён'], failed: ['badge-err', 'ошибка'],
};
const ratio = (ar) => ar.replace(':', ' / ');

export async function render(root) {
  const [config, { presets }, { exercises }, kfRes] = await Promise.all([
    api('/config'), api('/presets'), api('/exercises'), api('/keyframes'),
  ]);
  let keyframes = kfRes.keyframes;
  const selection = store.get('ex.selection', []).filter((id) => exercises.some((e) => e.id === id));
  const imageModel = config.imageModels.find((m) => m.id === config.keyframeDefaults.model) || config.imageModels[0];
  const form = {
    source: selection.length ? 'selected' : 'missing',
    preset_id: (presets.find((p) => p.is_default) || presets[0])?.id,
    angles: ['front'],
    aspect_ratio: '9:16',
    image_size: config.keyframeDefaults.imageSize,
    refinement: '',
    auto_approve: false,
    skip_approved: true,
    ...store.get('kf.form', {}),
  };
  let filter = store.get('kf.filter', 'review');

  root.innerHTML = String(html`
    <div class="page-head">
      <div><h1>Ключевые кадры</h1><div class="muted small">Стартовый кадр упражнения → проверка → из одобренного кадра генерируется видео.</div></div>
    </div>
    <details class="card" id="gen-card" ${keyframes.length ? '' : 'open'}>
      <summary style="cursor:pointer"><strong>Сгенерировать кадры</strong></summary>
      <div class="stack" style="margin-top:14px">
        <div class="checks">
          <label><input type="radio" name="source" value="selected" ${form.source === 'selected' ? 'checked' : ''}> Выбранные в списке (${selection.length})</label>
          <label><input type="radio" name="source" value="missing" ${form.source === 'missing' ? 'checked' : ''}> Все без одобренного кадра</label>
          <label><input type="radio" name="source" value="all" ${form.source === 'all' ? 'checked' : ''}> Все упражнения (${exercises.length})</label>
        </div>
        <div class="form-grid">
          <label class="field"><span>Стилевой пресет</span><select data-k="preset_id" style="width:100%">${presets.filter((p) => !p.archived).map((p) => html`<option value="${p.id}" ${p.id === Number(form.preset_id) ? 'selected' : ''}>${p.name} (v${p.current_version})</option>`)}</select></label>
          <label class="field"><span>Соотношение сторон</span><select data-k="aspect_ratio" style="width:100%">${config.aspectRatios.map((a) => html`<option ${a === form.aspect_ratio ? 'selected' : ''}>${a}</option>`)}</select></label>
          <label class="field"><span>Размер изображения</span><select data-k="image_size" style="width:100%">${imageModel.imageSizes.map((s) => html`<option ${s === form.image_size ? 'selected' : ''}>${s}</option>`)}</select></label>
          <div class="checks">
            <label><input type="checkbox" data-angle="front" ${form.angles.includes('front') ? 'checked' : ''}> Спереди</label>
            <label><input type="checkbox" data-angle="side" ${form.angles.includes('side') ? 'checked' : ''}> Сбоку</label>
          </div>
        </div>
        <label class="field"><span>Уточнение для всей пачки (необязательно)</span><textarea data-k="refinement" rows="2" placeholder="e.g. the trainer wears a dark grey t-shirt">${form.refinement}</textarea></label>
        <div class="checks">
          <label><input type="checkbox" data-k="auto_approve" ${form.auto_approve ? 'checked' : ''}> Автоодобрение кадров</label>
          <label><input type="checkbox" data-k="skip_approved" ${form.skip_approved ? 'checked' : ''}> Пропускать пары, где кадр уже одобрен</label>
        </div>
        <div class="row">
          <button class="btn-primary" id="generate">Сгенерировать</button>
          <span class="small" id="estimate"></span>
        </div>
        <div class="small muted">Модель: ${imageModel.label} (<code>${imageModel.id}</code>). Стоимость — оценка по ценам из models.config.js.</div>
      </div>
    </details>

    <div class="card row" id="queue-bar"></div>

    <div class="toolbar" style="margin-top:16px">
      <div class="tabs" id="filters" style="margin:0">
        ${[['review', 'На проверке'], ['approved', 'Одобренные'], ['failed', 'Ошибки'], ['active', 'В работе'], ['all', 'Все']].map(([k, v]) => html`<button class="tab ${k === filter ? 'active' : ''}" data-filter="${k}">${v} <span class="muted" data-count="${k}"></span></button>`)}
      </div>
      <span class="spacer"></span>
      <input type="search" id="kf-q" placeholder="Поиск упражнения…" style="max-width:240px">
    </div>
    <div class="kf-grid" id="grid"></div>
    <div class="empty hidden" id="grid-empty"></div>

    <dialog class="wide" id="lightbox"></dialog>
    <input type="file" id="own-file" accept="image/jpeg,image/png,image/webp" hidden>`);

  // ---------- generation form ----------
  const exerciseIds = () => {
    if (form.source === 'selected') return selection;
    if (form.source === 'all') return exercises.map((e) => e.id);
    const ok = new Set(keyframes.filter((k) => k.status === 'approved' && k.aspect_ratio === form.aspect_ratio).map((k) => `${k.exercise_id}:${k.angle}`));
    return exercises.filter((e) => form.angles.some((a) => !ok.has(`${e.id}:${a}`))).map((e) => e.id);
  };
  const planBody = () => ({ ...form, exercise_ids: exerciseIds(), preset_id: Number(form.preset_id) });

  const updateEstimate = debounce(async () => {
    store.set('kf.form', { ...form, source: form.source });
    const el = $('#estimate', root);
    const body = planBody();
    if (!body.exercise_ids.length || !body.angles.length) { el.textContent = 'Нечего генерировать'; $('#generate', root).disabled = true; return; }
    try {
      const r = await api('/keyframes/plan', { method: 'POST', body: { ...body, dry_run: true } });
      $('#generate', root).disabled = r.count === 0;
      const spend = config.spend.limitUsd ? ` · за 24 ч ≈ $${config.spend.spent24hUsd.toFixed(2)} из $${config.spend.limitUsd}` : '';
      el.innerHTML = String(html`<strong>${r.count}</strong> кадров ≈ <strong>$${r.est_cost_usd.toFixed(2)}</strong>${r.skipped ? html` <span class="muted">(пропущено с одобренным кадром: ${r.skipped})</span>` : ''}<span class="muted">${spend}</span>`);
    } catch (e) {
      el.innerHTML = `<span class="err-text">${esc(e.message)}</span>`;
    }
  }, 250);

  const gen = $('#gen-card', root);
  gen.addEventListener('change', (e) => {
    const t = e.target;
    if (t.name === 'source') form.source = t.value;
    else if (t.dataset.angle) {
      const set = new Set(form.angles);
      t.checked ? set.add(t.dataset.angle) : set.delete(t.dataset.angle);
      form.angles = ['front', 'side'].filter((a) => set.has(a));
    } else if (t.dataset.k) form[t.dataset.k] = t.type === 'checkbox' ? t.checked : t.value;
    updateEstimate();
  });
  gen.addEventListener('input', (e) => { if (e.target.dataset.k === 'refinement') { form.refinement = e.target.value; store.set('kf.form', form); } });
  $('#generate', root).addEventListener('click', async () => {
    const body = planBody();
    try {
      const est = await api('/keyframes/plan', { method: 'POST', body: { ...body, dry_run: true } });
      if (!est.count) return toast('Нечего генерировать', 'err');
      if (!(await confirmDialog(`Сгенерировать ${est.count} кадров? Оценка стоимости ≈ $${est.est_cost_usd.toFixed(2)}.`, { okText: 'Запустить' }))) return;
      const res = await api('/keyframes/plan', { method: 'POST', body });
      keyframes = [...res.keyframes, ...keyframes];
      enqueueKeyframes(res.keyframes);
      filter = 'active';
      drawFilters();
      drawGrid();
      toast(`В очереди: ${res.keyframes.length} кадров`, 'ok');
    } catch (e) {
      toast(e.message, 'err');
    }
  });

  // ---------- queue bar ----------
  function drawQueueBar() {
    const c = queue.counts(KF_GROUP);
    const bar = $('#queue-bar', root);
    bar.classList.toggle('hidden', c.active === 0 && c.failed === 0 && !queue.paused);
    bar.innerHTML = String(html`
      <strong>Очередь</strong>
      <span class="small">в работе ${c.running} · ждут ${c.queued + c.waiting} · готово ${c.done}${c.failed ? html` · <span class="err-text">ошибок ${c.failed}</span>` : ''}</span>
      <span class="spacer"></span>
      <label class="small muted">Параллельно <input type="text" inputmode="numeric" id="limit" value="${queue.limit('gemini-image')}" style="width:44px;padding:4px 6px"></label>
      ${queue.paused ? html`<button class="btn-sm" id="q-resume">▶ Продолжить</button>` : html`<button class="btn-sm" id="q-pause">⏸ Пауза</button>`}
      <button class="btn-sm btn-danger" id="q-cancel" ${c.active ? '' : 'disabled'}>Отменить</button>`);
  }
  $('#queue-bar', root).addEventListener('click', async (e) => {
    if (e.target.closest('#q-pause')) queue.pause();
    if (e.target.closest('#q-resume')) queue.resume();
    if (e.target.closest('#q-cancel') && (await confirmDialog('Отменить кадры в очереди? Уже запущенные запросы завершатся на сервере.', { okText: 'Отменить', danger: true }))) {
      queue.cancelAll(KF_GROUP);
    }
  });
  $('#queue-bar', root).addEventListener('change', (e) => { if (e.target.id === 'limit') queue.setLimit('gemini-image', e.target.value); });

  // ---------- grid ----------
  /** Latest keyframe per exercise × angle × aspect + its history. */
  function groups() {
    const map = new Map();
    for (const k of keyframes) {
      const key = `${k.exercise_id}:${k.angle}:${k.aspect_ratio}`;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(k);
    }
    return [...map.values()].map((list) => {
      list.sort((a, b) => b.id - a.id);
      // show the approved one if the newest attempt was rejected/failed
      const approved = list.find((k) => k.status === 'approved');
      const top = ['pending', 'generating', 'review'].includes(list[0].status) ? list[0] : approved || list[0];
      return { top, list };
    });
  }

  const matches = (g) => {
    const s = g.top.status;
    if (filter === 'review') return s === 'review';
    if (filter === 'approved') return s === 'approved';
    if (filter === 'failed') return s === 'failed';
    if (filter === 'active') return s === 'pending' || s === 'generating';
    return true;
  };

  function drawFilters() {
    const gs = groups();
    const cnt = { review: 0, approved: 0, failed: 0, active: 0, all: gs.length };
    for (const g of gs) {
      const s = g.top.status;
      if (s === 'review') cnt.review++;
      else if (s === 'approved') cnt.approved++;
      else if (s === 'failed') cnt.failed++;
      else if (s === 'pending' || s === 'generating') cnt.active++;
    }
    $$('[data-count]', root).forEach((el) => { el.textContent = cnt[el.dataset.count] || ''; });
    $$('[data-filter]', root).forEach((b) => b.classList.toggle('active', b.dataset.filter === filter));
  }

  function card({ top: k, list }) {
    const [cls, label] = STATUS[k.status];
    const task = queue.get(`kf:${k.id}`);
    const waiting = task && ['queued', 'waiting'].includes(task.state) && k.status === 'pending';
    return html`
      <div class="kf-card ${k.status === 'approved' ? 'approved' : ''}" data-id="${k.id}">
        <div class="kf-img" style="aspect-ratio:${ratio(k.aspect_ratio)}" data-open>
          ${k.image_url ? html`<img src="${k.image_url}" alt="" loading="lazy">`
            : html`<div class="placeholder">${k.status === 'generating' || task?.state === 'running' ? html`<span class="spinner"></span><br>генерация…` : k.status === 'failed' ? '⚠' : waiting ? 'в очереди' : '—'}</div>`}
          <span class="badge ${cls}">${label}</span>
        </div>
        <div class="kf-body">
          <div><a class="ex-name" href="#/exercise/${k.exercise_id}">${k.exercise_name}</a></div>
          <div class="small muted">${ANGLE[k.angle]} · ${k.aspect_ratio}${k.source === 'uploaded' ? ' · свой' : ''}${list.length > 1 ? ` · попыток ${list.length}` : ''}${k.gen_time_ms ? ` · ${(k.gen_time_ms / 1000).toFixed(k.gen_time_ms < 10000 ? 1 : 0)} с` : ''}</div>
          ${k.status === 'failed' && k.error ? html`<div class="kf-error">${k.error}</div>` : ''}
          ${task?.state === 'waiting' ? html`<div class="small warn-text">Повтор после ошибки: ${task.error}</div>` : ''}
          <div class="kf-actions">
            ${k.status === 'review' ? html`<button class="btn-primary" data-act="approve">✓ Одобрить</button>` : ''}
            ${['review', 'approved', 'rejected', 'failed'].includes(k.status) && k.source !== 'uploaded' ? html`<button data-act="regenerate">↻ Заново</button>` : ''}
            ${k.status === 'failed' ? html`<button data-act="retry">Повторить</button>` : ''}
            ${['review', 'approved', 'rejected', 'failed'].includes(k.status) ? html`<button data-act="upload" title="Загрузить свой кадр">⤒ Свой</button>` : ''}
            ${k.status === 'review' ? html`<button class="btn-ghost" data-act="reject" title="Отклонить">✕</button>` : ''}
            ${waiting ? html`<button class="btn-ghost" data-act="cancel">Отменить</button>` : ''}
          </div>
        </div>
      </div>`;
  }

  function drawGrid() {
    const q = ($('#kf-q', root).value || '').trim().toLowerCase();
    const list = groups().filter(matches).filter((g) => !q || g.top.exercise_name.toLowerCase().includes(q))
      .sort((a, b) => a.top.exercise_name.localeCompare(b.top.exercise_name) || a.top.angle.localeCompare(b.top.angle));
    $('#grid', root).innerHTML = String(html`${list.map(card)}`);
    const empty = $('#grid-empty', root);
    empty.classList.toggle('hidden', list.length > 0);
    empty.textContent = keyframes.length ? 'В этом разделе пусто' : 'Кадров пока нет — сгенерируйте их выше.';
    drawFilters();
  }

  function upsert(kf) {
    const i = keyframes.findIndex((k) => k.id === kf.id);
    if (i >= 0) keyframes[i] = kf; else keyframes.unshift(kf);
    // approving one demotes the previously approved frame of the same pair
    if (kf.status === 'approved') {
      for (const k of keyframes) {
        if (k.id !== kf.id && k.status === 'approved' && k.exercise_id === kf.exercise_id && k.angle === kf.angle && k.aspect_ratio === kf.aspect_ratio) k.status = 'review';
      }
    }
  }

  async function act(action, id) {
    const kf = keyframes.find((k) => k.id === id);
    try {
      if (action === 'approve' || action === 'reject') {
        const { keyframe } = await api(`/keyframes/${id}/${action}`, { method: 'POST' });
        upsert(keyframe);
        if (keyframe.status === 'approved') publish(keyframe);
      } else if (action === 'regenerate') {
        const { keyframe } = await api(`/keyframes/${id}/regenerate`, { method: 'POST', body: {} });
        if (['review', 'failed'].includes(kf.status)) kf.status = 'rejected';
        upsert(keyframe);
        enqueueKeyframes([keyframe]);
      } else if (action === 'retry') {
        enqueueKeyframes([kf]);
      } else if (action === 'cancel') {
        queue.cancel(`kf:${id}`);
      } else if (action === 'upload') {
        uploadTarget = kf;
        $('#own-file', root).click();
        return;
      }
      drawGrid();
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  let uploadTarget = null;
  $('#own-file', root).addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f || !uploadTarget) return;
    const k = uploadTarget;
    try {
      const meta = await uploadImage(f, `keyframes/${k.exercise_slug}`);
      const { keyframe } = await api('/keyframes/upload', { method: 'POST', body: { exercise_id: k.exercise_id, angle: k.angle, aspect_ratio: k.aspect_ratio, image_url: meta.url, preset_id: k.preset_id, preset_version: k.preset_version } });
      upsert(keyframe);
      publish(keyframe);
      drawGrid();
      toast('Свой кадр загружен и одобрен', 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  $('#grid', root).addEventListener('click', (e) => {
    const cardEl = e.target.closest('[data-id]');
    if (!cardEl) return;
    const id = Number(cardEl.dataset.id);
    const btn = e.target.closest('[data-act]');
    if (btn) return act(btn.dataset.act, id);
    if (e.target.closest('[data-open]')) openLightbox(id);
  });
  $('#filters', root).addEventListener('click', (e) => {
    const b = e.target.closest('[data-filter]');
    if (!b) return;
    filter = b.dataset.filter;
    store.set('kf.filter', filter);
    drawGrid();
  });
  $('#kf-q', root).addEventListener('input', debounce(drawGrid, 150));

  // ---------- lightbox: large image, prompt, history ----------
  function openLightbox(id) {
    const k = keyframes.find((x) => x.id === id);
    const list = keyframes.filter((x) => x.exercise_id === k.exercise_id && x.angle === k.angle && x.aspect_ratio === k.aspect_ratio).sort((a, b) => b.id - a.id);
    const dlg = $('#lightbox', root);
    dlg.innerHTML = String(html`
      <div class="row" style="margin-bottom:12px"><h2 style="margin:0">${k.exercise_name} · ${ANGLE[k.angle]} · ${k.aspect_ratio}</h2><span class="spacer"></span><button data-close>✕</button></div>
      <div class="lightbox">
        <div>${k.image_url ? html`<img src="${k.image_url}" alt="">` : html`<div class="empty">Нет изображения</div>`}</div>
        <div class="stack">
          <div><span class="badge ${STATUS[k.status][0]}">${STATUS[k.status][1]}</span> <span class="small muted">#${k.id} · ${k.image_model || 'загружен'} · пресет v${k.preset_version ?? '—'}</span></div>
          ${k.params?.refs?.length ? html`<div class="small muted">Референсы: ${k.params.refs.map((r) => `${r.count} × ${r.label.split(' — ')[0]}`).join('; ')}</div>` : ''}
          ${k.params?.warnings?.length ? html`<div class="small warn-text">${k.params.warnings.join('; ')}</div>` : ''}
          ${k.error ? html`<div class="kf-error">${k.error}</div>` : ''}
          ${k.prompt ? html`<details><summary class="muted small" style="cursor:pointer">Промпт</summary><pre class="prompt-text" style="margin-top:8px">${k.prompt}</pre></details>` : ''}
          ${list.length > 1 ? html`<div><div class="small muted" style="margin-bottom:6px">История (${list.length})</div><div class="history">${list.filter((x) => x.image_url).map((x) => html`<img src="${x.image_url}" data-hist="${x.id}" class="${x.id === k.id ? 'current' : ''}" title="#${x.id} · ${STATUS[x.status][1]}">`)}</div></div>` : ''}
          <div class="row">
            ${k.image_url && k.status !== 'approved' ? html`<button class="btn-primary" data-lb="approve">✓ Одобрить этот кадр</button>` : ''}
            ${k.image_url ? html`<a class="btn" href="${k.image_url}" target="_blank" rel="noopener">Открыть оригинал</a>` : ''}
          </div>
        </div>
      </div>`);
    dlg.onclick = async (e) => {
      if (e.target === dlg || e.target.closest('[data-close]')) return dlg.close();
      const h = e.target.closest('[data-hist]');
      if (h) return openLightbox(Number(h.dataset.hist));
      if (e.target.closest('[data-lb=approve]')) { await act('approve', k.id); openLightbox(k.id); }
    };
    if (!dlg.open) dlg.showModal();
  }

  // ---------- live updates ----------
  const onKf = (e) => { upsert(e.detail); drawGrid(); };
  const onQueue = () => { drawQueueBar(); drawGrid(); };
  window.addEventListener('keyframe', onKf);
  queue.addEventListener('change', onQueue);
  // frames generating in another tab/session: refresh periodically while any are in progress
  const poll = setInterval(async () => {
    if (!keyframes.some((k) => k.status === 'generating')) return;
    try { keyframes = (await api('/keyframes')).keyframes; drawGrid(); } catch { /* ignore */ }
  }, 15000);

  drawQueueBar();
  drawGrid();
  updateEstimate();
  return () => {
    window.removeEventListener('keyframe', onKf);
    queue.removeEventListener('change', onQueue);
    clearInterval(poll);
  };
}
