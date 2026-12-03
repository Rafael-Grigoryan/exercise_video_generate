// New batch: N exercises × M models × angles → keyframes (if needed) → video jobs in the browser queue.
import { api, getConfig } from '../api.js';
import { $, $$, confirmDialog, debounce, esc, html, store, toast } from '../ui.js';
import { loadParams, mountParamsPanel } from '../lib/params-panel.js';
import { enqueueKeyframes } from '../lib/keyframe-runner.js';
import { askNotificationPermission, enqueueJobs } from '../lib/job-runner.js';

export async function render(root) {
  const [config, { presets }, { exercises }] = await Promise.all([getConfig(true), api('/presets'), api('/exercises')]);
  const selection = store.get('ex.selection', []).filter((id) => exercises.some((e) => e.id === id));
  const single = store.get('gen.exercise', null);
  const saved = JSON.parse(localStorage.getItem('evs.genForm') || '{}');
  const form = {
    source: single ? 'single' : selection.length ? 'selected' : 'missing',
    model_ids: saved.model_ids?.filter((id) => config.videoModels.some((m) => m.id === id)) || [config.videoModels[0]?.id].filter(Boolean),
    preset_id: saved.preset_id && presets.some((p) => p.id === saved.preset_id && !p.archived) ? saved.preset_id : (presets.find((p) => p.is_default) || presets[0])?.id,
    mode: saved.mode || 'i2v',
    auto_approve_keyframes: saved.auto_approve_keyframes ?? false,
    keyframe_image_size: saved.keyframe_image_size || config.keyframeDefaults.imageSize,
    refinement: '',
    title: '',
  };
  const preset = () => presets.find((p) => p.id === Number(form.preset_id));
  const selectedModels = () => config.videoModels.filter((m) => form.model_ids.includes(m.id));

  root.innerHTML = String(html`
    <div class="page-head">
      <div><h1>Новая пачка</h1><div class="muted small">Упражнения × модели × ракурсы. Сначала ключевые кадры, затем видео из одобренных кадров.</div></div>
      <div class="actions"><a class="btn" href="#/queue">Очередь →</a></div>
    </div>
    <div class="grid-2">
      <div class="stack">
        <div class="card stack">
          <h2 style="margin:0">Упражнения</h2>
          <div class="checks">
            ${single ? html`<label><input type="radio" name="source" value="single" ${form.source === 'single' ? 'checked' : ''}> Одно: ${exercises.find((e) => e.id === single)?.name || '—'}</label>` : ''}
            <label><input type="radio" name="source" value="selected" ${form.source === 'selected' ? 'checked' : ''}> Выбранные в списке (${selection.length})</label>
            <label><input type="radio" name="source" value="missing" ${form.source === 'missing' ? 'checked' : ''}> Все без одобренного видео</label>
            <label><input type="radio" name="source" value="all" ${form.source === 'all' ? 'checked' : ''}> Все (${exercises.length})</label>
          </div>
          <div class="chips-wrap small" id="ex-chips"></div>
        </div>

        <div class="card">
          <h2>Модели</h2>
          <div id="models">${config.videoModels.map((m) => {
            const c = m.capabilities;
            const price = c.pricePerSecondUsd;
            const prices = typeof price === 'number' ? [price] : Object.values(price);
            const priceText = prices.length === 1 ? `≈ $${prices[0].toFixed(3)}/с` : `≈ $${Math.min(...prices).toFixed(3)}–${Math.max(...prices).toFixed(3)}/с`;
            const dur = c.durations.values ? c.durations.values.join('/') : `${c.durations.min}–${c.durations.max}`;
            const aspects = c.aspectFromKeyframe ? `из кадра — любое, из текста — ${c.aspectRatios.join(', ')}` : c.aspectRatios.join(', ');
            const audio = c.supportsAudio === false ? 'без звука' : c.supportsNoAudio ? 'звук по выбору' : 'всегда со звуком';
            return html`
            <label class="model-option">
              <input type="checkbox" value="${m.id}" ${form.model_ids.includes(m.id) ? 'checked' : ''}>
              <div><strong>${m.label}</strong> <code class="muted small">${m.id}</code>
                <small>${priceText} · ${c.resolutions.join('/')} · ${aspects} · ${dur} с · ${c.supportsLastFrame ? 'первый+последний кадр' : 'только первый кадр'} · ${audio}</small></div>
            </label>`;
          })}</div>
        </div>

        <div class="card stack">
          <div class="row">
            <h2 style="margin:0">Параметры видео</h2><span class="spacer"></span>
            <button class="btn-ghost btn-sm" id="preset-defaults">Из пресета</button>
          </div>
          <div id="params"></div>
        </div>
      </div>

      <div class="stack">
        <div class="card stack">
          <label class="field"><span>Стилевой пресет</span>
            <select id="preset" style="width:100%">${presets.filter((p) => !p.archived).map((p) => html`<option value="${p.id}" ${p.id === Number(form.preset_id) ? 'selected' : ''}>${p.name} (v${p.current_version})</option>`)}</select></label>
          <div class="checks">
            <label><input type="radio" name="mode" value="i2v" ${form.mode === 'i2v' ? 'checked' : ''}> Из ключевого кадра (рекомендуется)</label>
            <label><input type="radio" name="mode" value="t2v" ${form.mode === 't2v' ? 'checked' : ''}> Text-to-video</label>
          </div>
          <div class="checks" id="kf-opts">
            <label><input type="checkbox" id="auto-approve" ${form.auto_approve_keyframes ? 'checked' : ''}> Автоодобрение кадров</label>
            <label class="small muted">Размер кадра <select id="kf-size">${(config.imageModels[0]?.imageSizes || ['2K']).map((s) => html`<option ${s === form.keyframe_image_size ? 'selected' : ''}>${s}</option>`)}</select></label>
          </div>
          <label class="field"><span>Уточнение для всей пачки</span><textarea id="refinement" rows="2" placeholder="e.g. slower tempo, emphasize the hip hinge"></textarea></label>
          <label class="field"><span>Название пачки (необязательно)</span><input type="text" id="title" placeholder="например: спина, тест Omni"></label>
        </div>
        <div class="card stack" style="position:sticky;top:70px">
          <h2 style="margin:0">Оценка</h2>
          <div id="estimate" class="estimate muted">…</div>
          <button class="btn-primary" id="start" disabled style="justify-content:center">Запустить</button>
          <div class="small muted">Цены — оценки из models.config.js. Лимит за 24 ч: ${config.spend.limitUsd ? `$${config.spend.limitUsd} (потрачено ≈ $${config.spend.spent24hUsd.toFixed(2)})` : 'не задан'}.</div>
        </div>
      </div>
    </div>`);

  const presetParams = () => {
    const dp = preset()?.default_params || {};
    return { aspectRatio: dp.aspectRatio, resolution: dp.resolution, duration: dp.duration, audio: dp.audio, angles: dp.angles };
  };
  const panel = mountParamsPanel($('#params', root), {
    models: selectedModels(),
    params: loadParams({ loop: true, ...presetParams() }),
    withKeyframe: form.mode === 'i2v',
    onChange: () => estimate(),
  });

  const exerciseIds = () => {
    if (form.source === 'single') return [single];
    if (form.source === 'selected') return selection;
    if (form.source === 'all') return exercises.map((e) => e.id);
    return exercises.filter((e) => !e.approved_count).map((e) => e.id);
  };

  const body = () => {
    const p = panel.get();
    return {
      exercise_ids: exerciseIds(),
      model_ids: form.model_ids,
      angles: p.angles,
      preset_id: Number(form.preset_id),
      params: { aspectRatio: p.aspectRatio, resolution: p.resolution, duration: p.duration, audio: p.audio, loop: p.loop },
      mode: form.mode,
      auto_approve_keyframes: form.auto_approve_keyframes,
      keyframe_image_size: form.keyframe_image_size,
      refinement: $('#refinement', root).value,
      title: $('#title', root).value,
    };
  };

  function drawChips() {
    const ids = exerciseIds();
    const names = ids.map((id) => exercises.find((e) => e.id === id)?.name).filter(Boolean);
    $('#ex-chips', root).innerHTML = String(html`${names.slice(0, 12).map((n) => html`<span class="chip">${n}</span>`)}${names.length > 12 ? html`<span class="muted">+${names.length - 12}</span>` : ''}${names.length ? '' : html`<span class="muted">Нет упражнений</span>`}`);
  }

  let lastEstimate = null;
  const estimate = debounce(async () => {
    localStorage.setItem('evs.genForm', JSON.stringify({ model_ids: form.model_ids, preset_id: Number(form.preset_id), mode: form.mode, auto_approve_keyframes: form.auto_approve_keyframes, keyframe_image_size: form.keyframe_image_size }));
    drawChips();
    const el = $('#estimate', root);
    const b = body();
    $('#start', root).disabled = true;
    if (!b.exercise_ids.length || !b.model_ids.length || !b.angles.length) { el.textContent = 'Выберите упражнения, модели и ракурс'; return; }
    try {
      const r = await api('/batches', { method: 'POST', body: { ...b, dry_run: true } });
      lastEstimate = r;
      el.innerHTML = String(html`
        <div><strong>${r.jobs}</strong> видео (${b.exercise_ids.length} упр. × ${b.model_ids.length} мод. × ${b.angles.length} ракурс.) ≈ <strong>$${r.est_videos_usd.toFixed(2)}</strong></div>
        ${b.mode === 'i2v' ? html`<div>Ключевых кадров сгенерировать: <strong>${r.keyframes_to_generate}</strong> ≈ $${r.est_keyframes_usd.toFixed(2)}${r.jobs_waiting_keyframe ? html` <span class="small">· ${r.jobs_waiting_keyframe} видео ждут одобрения кадра</span>` : ''}</div>` : ''}
        <div style="margin-top:6px">Итого ≈ <strong>$${r.est_total_usd.toFixed(2)}</strong></div>
        <div class="small" style="margin-top:6px">${r.models.map((m) => html`<div>${m.label}: ${m.params.resolution}, ${m.params.aspectRatio}, ${m.params.duration} с${m.useLastFrame ? ', цикл' : ''} · ≈ $${m.est_per_video_usd.toFixed(3)}/видео</div>`)}</div>`);
      $('#start', root).disabled = r.jobs === 0;
    } catch (e) {
      el.innerHTML = `<span class="err-text">${esc(e.message)}</span>`;
    }
  }, 300);

  root.addEventListener('change', (e) => {
    const t = e.target;
    if (t.name === 'source') form.source = t.value;
    else if (t.name === 'mode') { form.mode = t.value; panel.setWithKeyframe(form.mode === 'i2v'); $('#kf-opts', root).classList.toggle('hidden', form.mode !== 'i2v'); }
    else if (t.closest('#models')) { form.model_ids = $$('#models input:checked', root).map((x) => x.value); panel.setModels(selectedModels()); }
    else if (t.id === 'preset') form.preset_id = Number(t.value);
    else if (t.id === 'auto-approve') form.auto_approve_keyframes = t.checked;
    else if (t.id === 'kf-size') form.keyframe_image_size = t.value;
    else return;
    estimate();
  });
  $('#preset-defaults', root).addEventListener('click', () => panel.setParams(presetParams()));
  $('#kf-opts', root).classList.toggle('hidden', form.mode !== 'i2v');

  $('#start', root).addEventListener('click', async () => {
    const b = body();
    const r = lastEstimate;
    if (!r) return;
    const ok = await confirmDialog(
      `Запустить ${r.jobs} видео${r.keyframes_to_generate ? ` и ${r.keyframes_to_generate} ключевых кадров` : ''}? Оценка стоимости ≈ $${r.est_total_usd.toFixed(2)}.`,
      { okText: 'Запустить' });
    if (!ok) return;
    askNotificationPermission();
    try {
      const res = await api('/batches', { method: 'POST', body: b });
      enqueueKeyframes(res.keyframes);
      await enqueueJobs(res.jobs);
      store.set('gen.exercise', null);
      toast(`Пачка #${res.batch.id} запущена`, 'ok');
      location.hash = '#/queue';
    } catch (e) {
      toast(e.message, 'err');
    }
  });

  estimate();
}
