// Style presets: versioned templates + reference images + default video params, with live prompt preview.
import { api } from '../api.js';
import { $, $$, confirmDialog, debounce, html, store, toast } from '../ui.js';
import { uploadImage } from '../lib/upload.js';
import { mountPromptPreview } from '../lib/prompt-preview.js';

const ROLES = { trainer: 'Тренер / аватар', gym: 'Зал / фон', other: 'Другое' };

export async function render(root, params) {
  const [{ presets, variables }, config, { exercises }] = await Promise.all([api('/presets'), api('/config'), api('/exercises')]);
  if (!presets.length) { root.innerHTML = '<div class="empty">Пресетов нет — примените миграции</div>'; return; }
  const id = Number(params.id) || (presets.find((p) => p.is_default) || presets[0]).id;
  if (!params.id) { history.replaceState(null, '', `#/presets/${id}`); }
  let data = await api(`/presets/${id}`);
  let viewingOld = false;
  let draft = structuredClone(data.preset);
  let dirty = false;

  root.innerHTML = String(html`
    <div class="page-head">
      <div><h1>Стилевые пресеты</h1><div class="muted small">Каждое сохранение создаёт новую версию; задачи ссылаются на ту версию, с которой генерировались.</div></div>
      <div class="actions"><button id="new">+ Новый пресет</button></div>
    </div>
    <div class="presets-layout">
      <nav class="preset-list">${presets.map((p) => html`
        <a href="#/presets/${p.id}" class="${p.id === id ? 'active' : ''} ${p.archived ? 'archived' : ''}">
          <div><strong>${p.name}</strong></div>
          <div class="small muted">v${p.current_version}${p.is_default ? html` · <span class="badge badge-ok">по умолчанию</span>` : ''}${p.archived ? ' · архив' : ''}</div>
        </a>`)}</nav>
      <div class="stack" id="editor"></div>
    </div>`);

  const editor = $('#editor', root);

  function drawEditor() {
    const p = draft;
    const dp = p.default_params || {};
    editor.innerHTML = String(html`
      <div class="card stack">
        <div class="row">
          <label class="field" style="flex:1;min-width:220px"><span>Название</span><input type="text" data-f="name" value="${p.name}"></label>
          <label class="field"><span>Версия</span>
            <select id="version">${data.versions.map((v) => html`<option value="${v.version}" ${v.version === data.preset.version ? 'selected' : ''}>v${v.version}${v.version === data.preset.current_version ? ' (текущая)' : ''} · ${new Date(v.created_at).toLocaleDateString('ru-RU')}</option>`)}</select>
          </label>
        </div>
        ${viewingOld ? html`<div class="readonly-note small">Вы смотрите старую версию v${data.preset.version}. Сохранение создаст новую версию с этим содержимым.</div>` : ''}
        <div class="small muted">Используется: ${data.usage.keyframes} кадров, ${data.usage.jobs} видео-задач.</div>
        <div class="var-chips small"><span class="muted">Переменные (клик — вставить):</span> ${variables.map((v) => html`<span class="chip" data-var="${v}">{{${v}}}</span>`)}</div>
        <label class="field"><span>Шаблон ключевого кадра (стартовая позиция, неподвижное фото)</span>
          <textarea class="mono" data-f="keyframe_template" rows="12">${p.keyframe_template}</textarea></label>
        <label class="field"><span>Шаблон видео</span>
          <textarea class="mono" data-f="video_template" rows="16">${p.video_template}</textarea></label>
        <div class="row">
          <label class="field" style="flex:3;min-width:240px"><span>Негативные ограничения (через запятую)</span>
            <textarea data-f="negative" rows="2">${p.negative}</textarea></label>
          <label class="field" style="flex:1;min-width:120px"><span>Повторы {{reps}}</span><input type="text" data-f="reps" value="${p.reps}"></label>
        </div>
      </div>

      <div class="card">
        <h2>Параметры видео по умолчанию</h2>
        <div class="form-grid">
          <label class="field"><span>Соотношение сторон</span><select data-p="aspectRatio" style="width:100%">${config.aspectRatios.map((a) => html`<option ${a === dp.aspectRatio ? 'selected' : ''}>${a}</option>`)}</select></label>
          <label class="field"><span>Разрешение</span><select data-p="resolution" style="width:100%">${config.resolutions.map((a) => html`<option ${a === dp.resolution ? 'selected' : ''}>${a}</option>`)}</select></label>
          <label class="field"><span>Длительность, с</span><input type="text" inputmode="numeric" data-p="duration" value="${dp.duration}"></label>
          <div class="checks">
            <label><input type="checkbox" data-p="audio" ${dp.audio ? 'checked' : ''}> Звук</label>
            <label><input type="checkbox" data-angle="front" ${dp.angles?.includes('front') ? 'checked' : ''}> Спереди</label>
            <label><input type="checkbox" data-angle="side" ${dp.angles?.includes('side') ? 'checked' : ''}> Сбоку</label>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="row" style="margin-bottom:10px"><h2 style="margin:0">Референсные картинки</h2><span class="spacer"></span>
          <button class="btn-sm" id="add-ref">+ Загрузить</button><input type="file" id="ref-file" accept="image/jpeg,image/png,image/webp" multiple hidden></div>
        <div class="small muted" style="margin-bottom:10px">Тренер/аватар и зал передаются модели изображений при генерации каждого ключевого кадра.</div>
        <div class="ref-grid">${(p.ref_images || []).map((r, i) => html`
          <div class="img-tile" data-i="${i}">
            <a href="${r.url}" target="_blank" rel="noopener"><img src="${r.url}" alt=""></a>
            <button class="btn-sm del" data-remove-ref title="Убрать">✕</button>
            <div class="tile-actions" style="padding-top:8px">
              <select data-ref-role>${Object.entries(ROLES).map(([k, v]) => html`<option value="${k}" ${k === r.role ? 'selected' : ''}>${v}</option>`)}</select>
            </div>
          </div>`)}</div>
        ${(p.ref_images || []).length ? '' : html`<div class="muted small">Референсов нет. Добавьте фото тренера и зала, чтобы все видео были в одном стиле.</div>`}
      </div>

      <div class="card">
        <div class="row" style="margin-bottom:10px">
          <h2 style="margin:0">Превью финального промпта</h2><span class="spacer"></span>
          <select id="pv-ex"><option value="">— упражнение —</option>${exercises.map((e) => html`<option value="${e.id}">${e.name}</option>`)}</select>
          <select id="pv-angle"><option value="front">спереди</option><option value="side">сбоку</option></select>
        </div>
        <div id="preview"></div>
      </div>

      <div class="card row" style="position:sticky;bottom:12px;box-shadow:var(--shadow)">
        <button class="btn-primary" id="save" ${dirty || viewingOld ? '' : 'disabled'}>Сохранить как v${data.preset.current_version + 1}</button>
        <button id="duplicate">Дублировать</button>
        <span class="spacer"></span>
        ${data.preset.is_default ? html`<span class="badge badge-ok">по умолчанию</span>` : html`<button class="btn-ghost" id="make-default">Сделать по умолчанию</button>`}
        ${data.preset.is_default ? '' : html`<button class="btn-ghost btn-danger" id="archive">${data.preset.archived ? 'Вернуть из архива' : 'В архив'}</button>`}
      </div>`);

    const pvEx = $('#pv-ex', editor);
    pvEx.value = store.get('preset.pvEx', exercises[0]?.id ?? '');
    $('#pv-angle', editor).value = store.get('preset.pvAngle', 'front');
    preview = mountPromptPreview($('#preview', editor), () => ({
      exercise_id: Number(pvEx.value) || null,
      preset_id: id,
      angle: $('#pv-angle', editor).value,
      duration: Number(draft.default_params?.duration) || undefined,
      draft: { video_template: draft.video_template, keyframe_template: draft.keyframe_template, negative: draft.negative, reps: draft.reps },
    }));
    preview.refresh();
  }

  let preview;
  let lastFocused = null;
  const refreshPreview = debounce(() => preview?.refresh(), 400);
  const markDirty = () => { dirty = true; const b = $('#save', editor); if (b) b.disabled = false; refreshPreview(); };

  editor.addEventListener('focusin', (e) => { if (e.target.matches('textarea[data-f]')) lastFocused = e.target; });
  editor.addEventListener('input', (e) => {
    const t = e.target;
    if (t.dataset.f) { draft[t.dataset.f] = t.value; markDirty(); }
    if (t.dataset.p === 'duration') { draft.default_params.duration = Number(t.value) || 5; markDirty(); }
  });
  editor.addEventListener('change', (e) => {
    const t = e.target;
    if (t.id === 'version') return loadVersion(Number(t.value));
    if (t.id === 'pv-ex') { store.set('preset.pvEx', t.value); return preview.refresh(); }
    if (t.id === 'pv-angle') { store.set('preset.pvAngle', t.value); return preview.refresh(); }
    if (t.dataset.p === 'aspectRatio' || t.dataset.p === 'resolution') { draft.default_params[t.dataset.p] = t.value; markDirty(); }
    if (t.dataset.p === 'audio') { draft.default_params.audio = t.checked; markDirty(); }
    if (t.dataset.angle) {
      const set = new Set(draft.default_params.angles || []);
      t.checked ? set.add(t.dataset.angle) : set.delete(t.dataset.angle);
      draft.default_params.angles = ['front', 'side'].filter((a) => set.has(a));
      markDirty();
    }
    if (t.matches('[data-ref-role]')) { draft.ref_images[Number(t.closest('[data-i]').dataset.i)].role = t.value; markDirty(); }
  });
  editor.addEventListener('click', async (e) => {
    const chip = e.target.closest('[data-var]');
    if (chip) {
      const ta = lastFocused || $('textarea[data-f=video_template]', editor);
      const ins = `{{${chip.dataset.var}}}`;
      const pos = ta.selectionStart ?? ta.value.length;
      ta.setRangeText(ins, pos, ta.selectionEnd ?? pos, 'end');
      ta.focus();
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    if (e.target.closest('[data-remove-ref]')) {
      draft.ref_images.splice(Number(e.target.closest('[data-i]').dataset.i), 1);
      markDirty();
      return drawEditor();
    }
    if (e.target.closest('#add-ref')) return $('#ref-file', editor).click();
    if (e.target.closest('#save')) return save();
    if (e.target.closest('#duplicate')) return duplicate();
    if (e.target.closest('#make-default')) {
      await api(`/presets/${id}/default`, { method: 'POST' }).catch((err) => toast(err.message, 'err'));
      return render(root, { id });
    }
    if (e.target.closest('#archive')) {
      await api(`/presets/${id}/archive`, { method: 'POST', body: { archived: !data.preset.archived } }).catch((err) => toast(err.message, 'err'));
      return render(root, { id });
    }
  });
  editor.addEventListener('change', async (e) => {
    if (e.target.id !== 'ref-file') return;
    const files = [...e.target.files];
    e.target.value = '';
    for (const f of files) {
      try {
        const meta = await uploadImage(f, 'presets');
        const hasTrainer = draft.ref_images.some((r) => r.role === 'trainer');
        const hasGym = draft.ref_images.some((r) => r.role === 'gym');
        draft.ref_images.push({ url: meta.url, role: !hasTrainer ? 'trainer' : !hasGym ? 'gym' : 'other', label: f.name });
        markDirty();
      } catch (err) {
        toast(err.message, 'err');
      }
    }
    drawEditor();
  });

  async function loadVersion(v) {
    if (dirty && !(await confirmDialog('Несохранённые изменения будут потеряны. Продолжить?'))) { drawEditor(); return; }
    data = await api(`/presets/${id}?version=${v}`);
    viewingOld = v !== data.preset.current_version;
    draft = structuredClone(data.preset);
    dirty = false;
    drawEditor();
  }

  const payload = () => ({
    name: draft.name, video_template: draft.video_template, keyframe_template: draft.keyframe_template,
    negative: draft.negative, reps: draft.reps, ref_images: draft.ref_images, default_params: draft.default_params,
  });

  async function save() {
    try {
      const res = await api(`/presets/${id}`, { method: 'PUT', body: payload() });
      res.warnings?.forEach((w) => toast(w, 'err'));
      toast(res.unchanged ? 'Изменений нет — новая версия не создана' : `Сохранено как v${res.version}`, 'ok');
      dirty = false;
      render(root, { id });
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  async function duplicate() {
    try {
      const res = await api('/presets', { method: 'POST', body: { ...payload(), name: `${draft.name} (копия)` } });
      dirty = false;
      location.hash = `#/presets/${res.id}`;
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  $('#new', root).addEventListener('click', async () => {
    const base = data.preset;
    try {
      const res = await api('/presets', { method: 'POST', body: { ...payload(), name: 'Новый пресет', ref_images: [], video_template: base.video_template, keyframe_template: base.keyframe_template } });
      location.hash = `#/presets/${res.id}`;
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  const onUnload = (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } };
  window.addEventListener('beforeunload', onUnload);
  drawEditor();
  return () => window.removeEventListener('beforeunload', onUnload);
}
