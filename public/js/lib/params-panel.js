// Video params panel: quality, aspect ratio, duration, audio, angle — bounded by the selected models'
// capabilities, with per-model warnings about substituted values. Last choice is remembered.
import { $, html } from '../ui.js';
import { ALL_ASPECTS, resolveParams, unionCaps } from '../shared/params.js';

const STORE_KEY = 'evs.videoParams';

export function loadParams(fallback) {
  try { return { ...fallback, ...JSON.parse(localStorage.getItem(STORE_KEY) || '{}') }; } catch { return { ...fallback }; }
}

/**
 * @param {HTMLElement} el
 * @param {{ models: object[], params: object, showAngles?: boolean, withKeyframe?: boolean, lockAspect?: boolean,
 *           persist?: boolean, onChange?: Function }} o
 */
export function mountParamsPanel(el, o) {
  let models = o.models;
  let p = { aspectRatio: '9:16', resolution: '720p', duration: 5, audio: false, angles: ['front'], loop: true, ...o.params };
  let withKeyframe = o.withKeyframe !== false;

  function draw() {
    const u = models.length ? unionCaps(models, { withKeyframe }) : { aspectRatios: ALL_ASPECTS, resolutions: ['720p'], minDuration: 3, maxDuration: 15 };
    const aspects = ALL_ASPECTS.filter((a) => u.aspectRatios.includes(a));
    if (!u.resolutions.includes(p.resolution)) p.resolution = u.resolutions.includes('720p') ? '720p' : u.resolutions[0];
    if (!aspects.includes(p.aspectRatio)) p.aspectRatio = aspects[0];
    p.duration = Math.min(Math.max(p.duration, u.minDuration), u.maxDuration);
    const notes = models.map((m) => ({ m, r: resolveParams(p, m.capabilities, { withKeyframe }) }));

    el.innerHTML = String(html`
      <div class="form-grid">
        <label class="field"><span>Качество</span>
          <select data-p="resolution" style="width:100%">${u.resolutions.map((r) => html`<option ${r === p.resolution ? 'selected' : ''}>${r}</option>`)}</select></label>
        <label class="field"><span>Соотношение сторон</span>
          <select data-p="aspectRatio" style="width:100%" ${o.lockAspect ? 'disabled title="Соотношение сторон задаёт ключевой кадр"' : ''}>${aspects.map((a) => html`<option ${a === p.aspectRatio ? 'selected' : ''}>${a}</option>`)}</select></label>
        <label class="field"><span>Длительность: <strong data-dur>${p.duration} с</strong></span>
          <input type="range" data-p="duration" min="${u.minDuration}" max="${u.maxDuration}" step="1" value="${p.duration}" style="width:100%"></label>
        <div class="checks">
          <label><input type="checkbox" data-p="audio" ${p.audio ? 'checked' : ''}> Звук</label>
          <label title="Тот же кадр передаётся как последний, если модель умеет"><input type="checkbox" data-p="loop" ${p.loop ? 'checked' : ''}> Бесшовный цикл</label>
        </div>
        ${o.showAngles !== false ? html`
        <label class="field"><span>Ракурс</span>
          <select data-p="angles" style="width:100%">
            <option value="front" ${p.angles.join() === 'front' ? 'selected' : ''}>Спереди</option>
            <option value="side" ${p.angles.join() === 'side' ? 'selected' : ''}>Сбоку</option>
            <option value="front,side" ${p.angles.length === 2 ? 'selected' : ''}>Оба</option>
          </select></label>` : ''}
      </div>
      ${notes.some((n) => n.r.adjustments.length) ? html`
        <div class="adjustments small">${notes.filter((n) => n.r.adjustments.length).map((n) => html`
          <div><strong>${n.m.label}:</strong> ${n.r.adjustments.map((a) => a.note).join('; ')}</div>`)}</div>` : ''}`);
  }

  function emit() {
    if (o.persist !== false) localStorage.setItem(STORE_KEY, JSON.stringify(p));
    o.onChange?.(api.get());
  }

  el.addEventListener('input', (e) => {
    if (e.target.dataset.p === 'duration') {
      p.duration = Number(e.target.value);
      $('[data-dur]', el).textContent = `${p.duration} с`;
    }
  });
  el.addEventListener('change', (e) => {
    const k = e.target.dataset.p;
    if (!k) return;
    if (k === 'audio' || k === 'loop') p[k] = e.target.checked;
    else if (k === 'duration') p.duration = Number(e.target.value);
    else if (k === 'angles') p.angles = e.target.value.split(',');
    else p[k] = e.target.value;
    draw();
    emit();
  });

  const api = {
    get: () => ({ ...p, angles: [...p.angles] }),
    setModels(list) { models = list; draw(); emit(); },
    setParams(np) { p = { ...p, ...np }; draw(); emit(); },
    setWithKeyframe(v) { withKeyframe = v; draw(); },
  };
  draw();
  return api;
}
