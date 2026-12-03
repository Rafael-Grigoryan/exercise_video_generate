// Compare: every finished version of one exercise side by side, played in sync.
import { api, getConfig } from '../api.js';
import { $, $$, fmtDate, html, store, toast } from '../ui.js';
import { bindPlayers, playerHtml } from '../lib/player.js';
import { nextRating, reviewBadge, saveReview, starsHtml } from '../lib/review-ui.js';

const ANGLE = { front: 'Спереди', side: 'Сбоку' };

/** Distinct values of a job field, for filter selects. */
const distinct = (jobs, fn) => [...new Set(jobs.map(fn).filter((v) => v != null && v !== ''))].sort((a, b) => (typeof a === 'number' ? a - b : String(a).localeCompare(String(b))));

/** Filters shared with stats: duration, resolution, aspect, audio ('1' | '0'). */
export function matchesParams(j, f) {
  const p = j.params || {};
  if (f.duration && Number(p.duration) !== Number(f.duration)) return false;
  if (f.resolution && p.resolution !== f.resolution) return false;
  if (f.aspect && p.aspectRatio !== f.aspect) return false;
  if (f.audio === '1' && !j.has_audio) return false;
  if (f.audio === '0' && j.has_audio) return false;
  return true;
}

export async function render(root, { id } = {}) {
  const [{ exercises }, config] = await Promise.all([api('/exercises'), getConfig()]);
  const models = config.videoModels;
  const label = (mid) => models.find((m) => m.id === mid)?.label || mid;
  const withVideos = exercises.filter((e) => e.videos_count > 0);
  const f = { angle: '', duration: '', resolution: '', aspect: '', audio: '', ...store.get('compare.filter', {}) };
  let exId = Number(id) || store.get('compare.exercise', null);
  if (!withVideos.some((e) => e.id === exId)) exId = withVideos[0]?.id ?? null;
  let jobs = [];

  root.innerHTML = String(html`
    <div class="page-head">
      <div><h1>Сравнение</h1><div class="muted small">Все готовые версии упражнения рядом. Клик по видео — пауза/воспроизведение всех сразу.</div></div>
      <div class="actions"><a class="btn" href="#/review">Проверка</a><a class="btn" href="#/stats">Статистика моделей</a></div>
    </div>
    ${withVideos.length ? html`
    <div class="toolbar">
      <select id="f-ex" style="max-width:320px">${withVideos.map((e) => html`<option value="${e.id}" ${e.id === exId ? 'selected' : ''}>${e.name} (${e.videos_count})</option>`)}</select>
      <span id="filters" class="row" style="gap:10px"></span>
    </div>
    <div class="toolbar sync-bar">
      <button id="play" class="btn-primary">▶ Все</button>
      <button id="pause">⏸ Пауза</button>
      <button id="restart" title="Все с начала">⟲ С начала</button>
      <label class="check small"><input type="checkbox" id="slow"> 0.5×</label>
      <span class="spacer"></span><span class="muted small" id="count"></span>
    </div>
    <div id="grid"></div>` : html`<div class="card empty">Готовых видео пока нет. <a href="#/generate">Генерация →</a></div>`}`);
  if (!withVideos.length) return null;

  const grid = $('#grid', root);
  bindPlayers(grid);
  const videos = () => $$('video', grid);
  const playAll = (fromStart = false) => {
    const rate = $('#slow', root).checked ? 0.5 : 1;
    for (const v of videos()) {
      if (fromStart) v.currentTime = 0;
      v.playbackRate = rate;
      v.play().catch(() => {});
    }
  };
  const pauseAll = () => videos().forEach((v) => v.pause());

  const drawFilters = () => {
    const sel = (key, title, values, fmt = (v) => v) => html`<select data-f="${key}"><option value="">${title}</option>${values.map((v) => html`<option value="${v}" ${String(f[key]) === String(v) ? 'selected' : ''}>${fmt(v)}</option>`)}</select>`;
    $('#filters', root).innerHTML = String(html`
      ${sel('angle', 'Оба ракурса', distinct(jobs, (j) => j.angle), (v) => ANGLE[v])}
      ${sel('duration', 'Любая длительность', distinct(jobs, (j) => Number(j.params?.duration) || null), (v) => `${v} с`)}
      ${sel('resolution', 'Любое разрешение', distinct(jobs, (j) => j.params?.resolution))}
      ${sel('aspect', 'Любой формат', distinct(jobs, (j) => j.params?.aspectRatio))}
      <select data-f="audio"><option value="">Звук: любой</option><option value="1" ${f.audio === '1' ? 'selected' : ''}>Со звуком</option><option value="0" ${f.audio === '0' ? 'selected' : ''}>Без звука</option></select>`);
  };

  const cardHtml = (j) => {
    const p = j.params || {};
    const edit = j.provider_meta?.edit;
    return html`
      <div class="cmp-card ${j.review_status === 'approved' ? 'approved' : ''}" data-job="${j.id}">
        ${playerHtml(j, { models, compact: true, autoplay: false, hover: false })}
        <div class="cmp-info small">
          <div class="row" style="gap:6px"><strong>${label(j.model_id)}</strong><span class="spacer"></span>${reviewBadge(j)}</div>
          <div class="muted">#${j.id}${edit ? html` · правка: «${edit.instruction}»` : ''}</div>
          <div>${p.resolution} · ${p.aspectRatio} · ${p.duration} с${j.has_audio ? ' · 🔊' : ''}</div>
          <div><span title="Время генерации">⏱ ${j.gen_time_ms ? `${Math.round(j.gen_time_ms / 1000)} с` : '—'}</span> · <span title="Оценка стоимости">≈ $${Number(j.est_cost_usd).toFixed(3)}</span> · <span class="muted">${fmtDate(j.finished_at)}</span></div>
          <div class="row" style="gap:6px;margin-top:4px">${starsHtml(j.rating)}<span class="spacer"></span>
            ${j.review_status === 'approved' ? '' : html`<button class="btn-sm" data-act="approve" title="Одобрить">✓</button>`}
            ${j.review_status === 'rejected' ? '' : html`<button class="btn-sm btn-ghost" data-act="reject" title="Отклонить">✕</button>`}</div>
        </div>
      </div>`;
  };

  const drawGrid = () => {
    const list = jobs.filter((j) => (!f.angle || j.angle === f.angle) && matchesParams(j, f));
    $('#count', root).textContent = `Версий: ${list.length}${list.length !== jobs.length ? ` из ${jobs.length}` : ''}`;
    if (!list.length) { grid.innerHTML = '<div class="card empty">Нет видео с такими параметрами.</div>'; return; }
    const angles = ['front', 'side'].filter((a) => list.some((j) => j.angle === a));
    // models in config order, then newest version first
    const order = (j) => models.findIndex((m) => m.id === j.model_id);
    grid.innerHTML = String(html`${angles.map((a) => html`
      <h2 class="cmp-title">${ANGLE[a]}</h2>
      <div class="cmp-grid">${list.filter((j) => j.angle === a).sort((x, y) => order(x) - order(y) || y.id - x.id).map(cardHtml)}</div>`)}`);
  };

  const load = async () => {
    store.set('compare.exercise', exId);
    if (location.hash !== `#/compare/${exId}`) history.replaceState(null, '', `#/compare/${exId}`);
    grid.innerHTML = '<div class="empty"><span class="spinner"></span></div>';
    ({ jobs } = await api(`/jobs?exercise_id=${exId}&status=done&limit=300`));
    jobs = jobs.filter((j) => j.video_url);
    drawFilters();
    drawGrid();
  };

  $('#f-ex', root).addEventListener('change', (e) => { exId = Number(e.target.value); load().catch((err) => toast(err.message, 'err')); });
  $('#filters', root).addEventListener('change', (e) => {
    const k = e.target.dataset.f;
    if (!k) return;
    f[k] = e.target.value;
    store.set('compare.filter', f);
    drawGrid();
  });
  $('#play', root).addEventListener('click', () => playAll(false));
  $('#pause', root).addEventListener('click', pauseAll);
  $('#restart', root).addEventListener('click', () => playAll(true));
  $('#slow', root).addEventListener('change', (e) => videos().forEach((v) => { v.playbackRate = e.target.checked ? 0.5 : 1; }));

  grid.addEventListener('click', async (e) => {
    if (e.target.closest('video')) {
      videos().some((v) => !v.paused) ? pauseAll() : playAll(false);
      return;
    }
    const card = e.target.closest('[data-job]');
    const btn = e.target.closest('[data-rate], [data-act]');
    if (!card || !btn) return;
    const j = jobs.find((x) => x.id === Number(card.dataset.job));
    const patch = btn.dataset.rate ? { rating: nextRating(j.rating, Number(btn.dataset.rate)) } : { review_status: btn.dataset.act === 'approve' ? 'approved' : 'rejected' };
    try {
      const { job } = await saveReview(j, patch);
      if (job.review_status === 'approved') {
        for (const x of jobs) if (x.angle === job.angle && x.review_status === 'approved') x.review_status = 'pending';
      }
      Object.assign(j, job);
      // keep playback position: redraw only the info blocks of this angle, not the players
      const tmp = document.createElement('div');
      for (const x of jobs.filter((y) => y.angle === job.angle)) {
        const c = grid.querySelector(`[data-job="${x.id}"]`);
        if (!c) continue;
        tmp.innerHTML = String(cardHtml(x));
        c.querySelector('.cmp-info').replaceWith(tmp.querySelector('.cmp-info'));
        c.classList.toggle('approved', x.review_status === 'approved');
      }
    } catch (err) { toast(err.message, 'err'); }
  });

  if (exId) await load();
  return null;
}
