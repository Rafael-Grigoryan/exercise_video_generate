// Review: one video at a time (loop, sound on demand) next to the instructions and the safety checklist.
// Hotkeys (any keyboard layout): A approve, R reject, E edit, 1–5 rating, U back to review, ←/→ previous/next, M sound, Space pause.
import { api, getConfig } from '../api.js';
import { $, debounce, html, store, toast } from '../ui.js';
import { bindPlayers, playerHtml } from '../lib/player.js';
import { openEditDialog } from '../lib/edit-dialog.js';
import { openExportDialog } from '../lib/export.js';
import { nextRating, reviewBadge, saveReview, starsHtml } from '../lib/review-ui.js';

const ANGLE = { front: 'спереди', side: 'сбоку' };
const FILTERS = [['pending', 'На проверке'], ['approved', 'Одобренные'], ['rejected', 'Отклонённые'], ['all', 'Все готовые']];

export async function render(root) {
  const config = await getConfig();
  const models = config.videoModels;
  const label = (id) => models.find((m) => m.id === id)?.label || id;
  const f = store.get('review.filter', { status: 'pending', model: '' });
  let data = { jobs: [], exercises: {}, approved: {}, counts: {} };
  let idx = 0;
  let busy = false;

  root.innerHTML = String(html`
    <div class="page-head">
      <div><h1>Проверка</h1><div class="muted small" id="counts"></div></div>
      <div class="actions">
        <a class="btn" href="#/compare">Сравнение</a>
        <button class="btn-primary" id="export">⬇ Экспорт ZIP</button>
      </div>
    </div>
    <div class="toolbar">
      <select id="f-status">${FILTERS.map(([v, t]) => html`<option value="${v}" ${f.status === v ? 'selected' : ''}>${t}</option>`)}</select>
      <select id="f-model"><option value="">Все модели</option>${models.map((m) => html`<option value="${m.id}" ${f.model === m.id ? 'selected' : ''}>${m.label}</option>`)}</select>
      <span class="spacer"></span>
      <span class="muted small" id="pos"></span>
    </div>
    <div id="body"></div>`);

  const body = $('#body', root);
  bindPlayers(body);

  const load = async (keepId) => {
    const qs = new URLSearchParams({ review_status: f.status });
    if (f.model) qs.set('model_id', f.model);
    data = await api(`/review?${qs}`);
    const at = keepId ? data.jobs.findIndex((j) => j.id === keepId) : -1;
    idx = at >= 0 ? at : Math.min(idx, Math.max(0, data.jobs.length - 1));
    draw();
  };

  const cur = () => data.jobs[idx];

  const drawCounts = () => {
    const c = data.counts;
    $('#counts', root).textContent = `На проверке: ${c.pending ?? 0} · одобрено: ${c.approved ?? 0} · отклонено: ${c.rejected ?? 0}`;
    $('#pos', root).textContent = data.jobs.length ? `${idx + 1} / ${data.jobs.length}` : '';
  };

  const draw = () => {
    drawCounts();
    const j = cur();
    if (!j) {
      body.innerHTML = String(html`<div class="card empty">
        ${f.status === 'pending' ? 'Всё проверено 🎉 Новые видео появятся здесь, когда будут готовы.' : 'Видео нет.'}
        <div style="margin-top:10px"><a href="#/generate">Генерация →</a></div></div>`);
      return;
    }
    const ex = data.exercises[j.exercise_id] || {};
    const approvedId = data.approved[`${j.exercise_id}:${j.angle}`];
    const edit = j.provider_meta?.edit;
    const p = j.params || {};
    body.innerHTML = String(html`
      <div class="review">
        <div class="review-main">
          <div class="review-video">${playerHtml(j, { models })}</div>
          <div class="review-actions">
            <button id="prev" title="Предыдущее (←)" ${idx === 0 ? 'disabled' : ''}>←</button>
            <button class="btn-ok" id="approve" title="Одобрить (A)">✓ Одобрить <kbd>A</kbd></button>
            <button class="btn-danger" id="reject" title="Отклонить (R)">✕ Отклонить <kbd>R</kbd></button>
            <button id="edit" title="Поправить (E)">✎<span class="lbl"> Поправить</span> <kbd>E</kbd></button>
            ${j.review_status !== 'pending' ? html`<button class="btn-ghost" id="unreview" title="Вернуть на проверку (U)">↺<span class="lbl"> На проверку</span></button>` : ''}
            <button id="next" title="Следующее (→)" ${idx >= data.jobs.length - 1 ? 'disabled' : ''}>→</button>
          </div>
          <div class="row review-rating"><span class="muted small">Оценка</span>${starsHtml(j.rating)}<span class="spacer"></span>${reviewBadge(j)}</div>
          <label class="field"><span>Заметки</span><textarea id="notes" rows="2" placeholder="что не так / что хорошо">${j.review_notes}</textarea></label>
          <div class="muted small hotkeys">Клавиши: <kbd>A</kbd> одобрить · <kbd>R</kbd> отклонить · <kbd>E</kbd> поправить · <kbd>1</kbd>–<kbd>5</kbd> оценка · <kbd>U</kbd> на проверку · <kbd>←</kbd> <kbd>→</kbd> листать · <kbd>M</kbd> звук · <kbd>Пробел</kbd> пауза</div>
        </div>
        <div class="review-side">
          <div class="card">
            <h2 style="margin-bottom:4px"><a href="#/exercise/${j.exercise_id}">${ex.name || j.exercise_name}</a></h2>
            <div class="small muted" style="margin-bottom:8px">${ANGLE[j.angle]} · <strong>${label(j.model_id)}</strong> · #${j.id}${j.parent_job_id ? ` · правка #${j.parent_job_id}` : ''}</div>
            <div class="small">${p.resolution} · ${p.aspectRatio} · ${p.duration} с · ${j.has_audio ? 'со звуком' : 'без звука'} · ${j.mode === 'edit' ? 'правка' : j.mode}</div>
            <div class="small muted">≈ $${Number(j.est_cost_usd).toFixed(3)}${j.gen_time_ms ? ` · генерация ${Math.round(j.gen_time_ms / 1000)} с` : ''}${j.batch_id ? ` · пачка #${j.batch_id}` : ''}</div>
            ${edit ? html`<div class="small vt-instr" style="margin-top:6px">Правка: «${edit.instruction}»</div>` : ''}
            ${approvedId && approvedId !== j.id ? html`<div class="notice small" style="margin-top:8px">Для «${ANGLE[j.angle]}» уже одобрено видео #${approvedId}. Одобрение этого снимет одобрение с прежнего.</div>` : ''}
            <div class="small" style="margin-top:8px"><a href="#/compare/${j.exercise_id}">Сравнить все версии →</a></div>
          </div>
          <div class="card">
            <h2>Инструкция</h2>
            <div class="pre-wrap small">${ex.instructions || '—'}</div>
          </div>
          <div class="card">
            <h2>Проверить технику</h2>
            ${ex.safety_notes?.length
              ? html`<div class="stack review-checks">${ex.safety_notes.map((n) => html`<label class="check"><input type="checkbox"> <span>${n}</span></label>`)}</div>`
              : html`<div class="muted small">Ограничений для спины нет.</div>`}
          </div>
        </div>
      </div>`);
  };

  const setReview = async (patch, { advance = false } = {}) => {
    const j = cur();
    if (!j || busy) return;
    busy = true;
    try {
      const { job } = await saveReview(j, patch);
      if (job.review_status === 'approved') {
        data.approved[`${job.exercise_id}:${job.angle}`] = job.id;
      } else if (data.approved[`${job.exercise_id}:${job.angle}`] === job.id) delete data.approved[`${job.exercise_id}:${job.angle}`];
      if ('review_status' in patch && patch.review_status !== j.review_status) {
        data.counts[j.review_status] = Math.max(0, (data.counts[j.review_status] || 0) - 1);
        data.counts[job.review_status] = (data.counts[job.review_status] || 0) + 1;
      }
      const leaves = f.status !== 'all' && job.review_status !== f.status;
      if (leaves) {
        data.jobs.splice(idx, 1);
        if (idx >= data.jobs.length) idx = Math.max(0, data.jobs.length - 1);
      } else {
        data.jobs[idx] = { ...j, ...job };
        if (advance && idx < data.jobs.length - 1) idx++;
      }
      // a demoted video comes back to "pending": simplest is to reload when it may belong to this list
      if (patch.review_status === 'approved' && ['pending', 'all'].includes(f.status)) await load(cur()?.id);
      else draw();
    } catch (e) {
      toast(e.message, 'err');
    } finally {
      busy = false;
    }
  };

  const go = (d) => {
    const n = idx + d;
    if (n < 0 || n >= data.jobs.length) return;
    idx = n;
    draw();
  };

  const edit = async () => {
    const j = cur();
    if (!j) return;
    const created = await openEditDialog(j);
    if (created) toast('Правка в очереди — появится здесь, когда будет готова', 'ok');
  };

  const saveNotes = debounce(async (value) => {
    const j = cur();
    if (!j || value === j.review_notes) return;
    try {
      const { job } = await saveReview(j, { review_notes: value });
      j.review_notes = job.review_notes;
    } catch (e) { toast(e.message, 'err'); }
  }, 600);

  body.addEventListener('click', (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.rate) setReview({ rating: nextRating(cur()?.rating, Number(t.dataset.rate)) });
    else if (t.id === 'approve') setReview({ review_status: 'approved' }, { advance: true });
    else if (t.id === 'reject') setReview({ review_status: 'rejected' }, { advance: true });
    else if (t.id === 'unreview') setReview({ review_status: 'pending' });
    else if (t.id === 'edit') edit();
    else if (t.id === 'prev') go(-1);
    else if (t.id === 'next') go(1);
  });
  body.addEventListener('input', (e) => { if (e.target.id === 'notes') saveNotes(e.target.value); });

  const onKey = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open]')) return;
    if (e.target.closest?.('input, textarea, select, [contenteditable]')) {
      if (e.key === 'Escape') e.target.blur();
      return;
    }
    const video = $('video', body);
    const map = {
      KeyA: () => setReview({ review_status: 'approved' }, { advance: true }),
      KeyR: () => setReview({ review_status: 'rejected' }, { advance: true }),
      KeyE: edit,
      KeyU: () => cur()?.review_status !== 'pending' && setReview({ review_status: 'pending' }),
      ArrowLeft: () => go(-1),
      ArrowRight: () => go(1),
      KeyJ: () => go(1),
      KeyK: () => go(-1),
      KeyM: () => $('[data-sound]', body)?.click(),
      Space: () => video && (video.paused ? video.play().catch(() => {}) : video.pause()),
    };
    const digit = /^(?:Digit|Numpad)([1-5])$/.exec(e.code);
    const fn = digit ? () => setReview({ rating: nextRating(cur()?.rating, Number(digit[1])) }) : map[e.code];
    if (!fn) return;
    e.preventDefault();
    fn();
  };
  window.addEventListener('keydown', onKey);

  const onFilter = () => {
    f.status = $('#f-status', root).value;
    f.model = $('#f-model', root).value;
    store.set('review.filter', f);
    idx = 0;
    load().catch((e) => toast(e.message, 'err'));
  };
  $('#f-status', root).addEventListener('change', onFilter);
  $('#f-model', root).addEventListener('change', onFilter);
  $('#export', root).addEventListener('click', () => openExportDialog().catch((e) => toast(e.message, 'err')));

  // New videos finishing while the page is open → refresh the list, keeping the current video.
  const refresh = debounce(() => { if (!busy) load(cur()?.id).catch(() => {}); }, 1500);
  const onJob = (e) => {
    const j = e.detail;
    if (j.status === 'done' && !data.jobs.some((x) => x.id === j.id)) refresh();
  };
  window.addEventListener('job', onJob);

  await load();
  return () => {
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('job', onJob);
  };
}
