// Queue: batches with progress, jobs with statuses/time/errors, pause/cancel/retry, concurrency per provider.
import { api, getConfig } from '../api.js';
import { $, $$, confirmDialog, fmtDate, html, toast } from '../ui.js';
import { queue } from '../queue.js';
import { askNotificationPermission, enqueueJobs, publishJob } from '../lib/job-runner.js';
import { bindPlayers, playerHtml } from '../lib/player.js';
import { openEditDialog } from '../lib/edit-dialog.js';

const STATUS = {
  queued: ['badge-muted', 'в очереди'], keyframe: ['badge-info', 'ключевой кадр'], keyframe_review: ['badge-warn', 'проверка кадра'],
  submitted: ['badge-info', 'отправлено'], processing: ['badge-info', 'генерация'], done: ['badge-ok', 'готово'],
  failed: ['badge-err', 'ошибка'], canceled: ['badge-muted', 'отменено'],
};
const BATCH = { active: ['badge-info', 'идёт'], paused: ['badge-warn', 'пауза'], canceled: ['badge-muted', 'отменена'], done: ['badge-ok', 'завершена'] };
const ANGLE = { front: 'спереди', side: 'сбоку' };

function fmtDuration(ms) {
  if (ms == null || ms < 0) return '—';
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} с` : `${Math.floor(s / 60)} мин ${String(s % 60).padStart(2, '0')} с`;
}

export async function render(root) {
  const config = await getConfig();
  const models = config.videoModels;
  const modelLabel = (id) => models.find((m) => m.id === id)?.label || id;
  let { batches } = await api('/batches');
  const open = new Set(batches.filter((b) => b.status === 'active' || b.status === 'paused').slice(0, 3).map((b) => b.id));
  const jobsByBatch = new Map();
  const providers = [...new Set(['gemini-image', ...models.map((m) => m.queue)])];
  const providerLabel = { 'gemini-image': 'Кадры (Gemini)', 'gemini-omni': 'Gemini Omni', 'ai-gateway': 'AI Gateway', fal: 'fal' };

  root.innerHTML = String(html`
    <div class="page-head">
      <div><h1>Очередь</h1><div class="muted small">Очередь ведёт этот браузер; состояние хранится в базе — после перезагрузки всё продолжится.</div></div>
      <div class="actions"><a class="btn btn-primary" href="#/generate">+ Новая пачка</a></div>
    </div>
    <div class="card row" id="controls"></div>
    <div id="batches" class="stack" style="margin-top:16px"></div>
    <dialog class="wide" id="video-dlg"></dialog>`);

  function drawControls() {
    const c = queue.counts();
    const perm = 'Notification' in window ? Notification.permission : 'unsupported';
    $('#controls', root).innerHTML = String(html`
      <strong>Браузерная очередь</strong>
      <span class="small">в работе ${c.running} · ждут ${c.queued + c.waiting}</span>
      ${queue.paused ? html`<button class="btn-sm" data-q="resume">▶ Продолжить</button>` : html`<button class="btn-sm" data-q="pause">⏸ Пауза</button>`}
      <span class="spacer"></span>
      <span class="small muted">Параллельно:</span>
      ${providers.map((p) => html`<label class="small">${providerLabel[p] || p} <input type="text" inputmode="numeric" data-limit="${p}" value="${queue.limit(p)}" style="width:42px;padding:4px 6px"></label>`)}
      ${perm === 'default' ? html`<button class="btn-sm btn-ghost" data-q="notify">🔔 Уведомления</button>` : ''}`);
  }

  function progressBar(b) {
    const pct = (n) => (b.total ? (n / b.total) * 100 : 0);
    return html`<div class="progress"><div class="seg-ok" style="width:${pct(b.done)}%"></div><div class="seg-err" style="width:${pct(b.failed)}%"></div><div class="seg-run" style="width:${pct(b.running)}%"></div></div>`;
  }

  function jobRow(j) {
    const [cls, label] = STATUS[j.status];
    const task = queue.get(`job:${j.id}`);
    const elapsed = j.status === 'done' || j.status === 'failed' ? j.gen_time_ms
      : j.submitted_at && ['submitted', 'processing'].includes(j.status) ? Date.now() - new Date(j.submitted_at).getTime() : null;
    return html`
      <tr data-job="${j.id}">
        <td><a href="#/exercise/${j.exercise_id}">${j.exercise_name}</a></td>
        <td>${ANGLE[j.angle]}</td>
        <td>${modelLabel(j.model_id)}<div class="small muted">${j.params.resolution} · ${j.params.aspectRatio} · ${j.params.duration} с${j.params.lastFrame ? ' · цикл' : ''}</div>
          ${j.mode === 'edit' ? html`<div class="small" title="${j.provider_meta?.edit?.instruction || ''}">✎ правка #${j.parent_job_id}: «${(j.provider_meta?.edit?.instruction || '').slice(0, 60)}»</div>` : ''}</td>
        <td><span class="badge ${cls}">${label}</span>
          ${j.status === 'keyframe' || j.status === 'keyframe_review' ? html` <a class="small" href="#/keyframes">кадры →</a>` : ''}
          ${task?.state === 'waiting' ? html`<div class="small warn-text">повтор: ${task.error}</div>` : ''}</td>
        <td class="small">${fmtDuration(elapsed)}${j.attempts > 1 ? html`<div class="muted">попыток ${j.attempts}</div>` : ''}</td>
        <td class="small">$${Number(j.est_cost_usd).toFixed(3)}</td>
        <td class="err-text">${j.error || ''}${(j.provider_meta?.warnings || []).map((w) => html`<div class="warn-text">${w}</div>`)}</td>
        <td style="white-space:nowrap">
          ${j.video_url ? html`<button class="btn-sm" data-act="play">▶</button>` : ''}
          ${j.status === 'done' ? html`<button class="btn-sm" data-act="edit" title="Поправить">✎</button>` : ''}
          ${['failed', 'canceled'].includes(j.status) ? html`<button class="btn-sm" data-act="retry">Повторить</button>` : ''}
          ${!['done', 'failed', 'canceled'].includes(j.status) ? html`<button class="btn-sm btn-ghost" data-act="cancel" title="Отменить">✕</button>` : ''}
        </td>
      </tr>`;
  }

  function batchCard(b) {
    const [cls, label] = BATCH[b.status];
    const jobs = jobsByBatch.get(b.id);
    return html`
      <div class="card batch" data-batch="${b.id}">
        <div class="batch-head">
          <button class="btn-ghost btn-sm" data-toggle>${open.has(b.id) ? '▾' : '▸'}</button>
          <strong>#${b.id}${b.title ? ` · ${b.title}` : ''}</strong>
          <span class="badge ${cls}">${label}</span>
          <span class="small muted">${fmtDate(b.created_at)} · ${b.model_ids.map(modelLabel).join(', ')} · пресет v${b.preset_version ?? '—'} · ≈ $${Number(b.est_cost_usd).toFixed(2)}</span>
          <span class="spacer"></span>
          ${b.status === 'active' ? html`<button class="btn-sm" data-b="pause">⏸ Пауза</button>` : ''}
          ${b.status === 'paused' ? html`<button class="btn-sm" data-b="resume">▶ Продолжить</button>` : ''}
          ${['active', 'paused'].includes(b.status) ? html`<button class="btn-sm btn-danger" data-b="cancel">Отменить</button>` : ''}
        </div>
        ${progressBar(b)}
        <div class="small muted">готово ${b.done} из ${b.total}${b.running ? ` · генерируется ${b.running}` : ''}${b.queued ? ` · в очереди ${b.queued}` : ''}${b.waiting_keyframe ? ` · ждут кадр ${b.waiting_keyframe}` : ''}${b.failed ? ` · ошибок ${b.failed}` : ''}${b.canceled ? ` · отменено ${b.canceled}` : ''}${b.finished_at ? ` · завершена ${fmtDate(b.finished_at)}` : ''}</div>
        ${open.has(b.id) ? (jobs ? html`
          <div style="overflow-x:auto;margin-top:10px"><table class="table jobs-table">
            <thead><tr><th>Упражнение</th><th>Ракурс</th><th>Модель</th><th>Статус</th><th>Время</th><th>Оценка</th><th>Ошибка</th><th></th></tr></thead>
            <tbody>${jobs.map(jobRow)}</tbody></table></div>` : html`<div class="small muted" style="margin-top:8px"><span class="spinner"></span></div>`) : ''}
      </div>`;
  }

  // Edits (and other jobs outside batches) live in a pseudo-batch with id 0.
  function standaloneCard() {
    const jobs = jobsByBatch.get(0) || [];
    if (!jobs.length) return '';
    const running = jobs.filter((j) => ['queued', 'submitted', 'processing'].includes(j.status)).length;
    return html`
      <div class="card batch" data-batch="0">
        <div class="batch-head"><strong>Правки</strong><span class="small muted">последние ${jobs.length}${running ? ` · в работе ${running}` : ''}</span></div>
        <div style="overflow-x:auto;margin-top:10px"><table class="table jobs-table">
          <thead><tr><th>Упражнение</th><th>Ракурс</th><th>Модель</th><th>Статус</th><th>Время</th><th>Оценка</th><th>Ошибка</th><th></th></tr></thead>
          <tbody>${jobs.map(jobRow)}</tbody></table></div>
      </div>`;
  }

  function drawBatches() {
    $('#batches', root).innerHTML = batches.length || jobsByBatch.get(0)?.length
      ? String(html`${standaloneCard()}${batches.map(batchCard)}`)
      : '<div class="empty">Пачек пока нет. <a href="#/generate">Создайте первую</a>.</div>';
  }

  async function loadBatch(id) {
    if (id === 0) {
      jobsByBatch.set(0, (await api('/jobs?standalone=1&limit=30')).jobs);
      return;
    }
    const { batch, jobs } = await api(`/batches/${id}`);
    jobsByBatch.set(id, jobs);
    const i = batches.findIndex((b) => b.id === id);
    if (i >= 0) batches[i] = batch;
  }

  async function refresh() {
    ({ batches } = await api('/batches'));
    await Promise.all([0, ...open].map((id) => loadBatch(id).catch(() => {})));
    drawBatches();
  }

  root.addEventListener('click', async (e) => {
    const q = e.target.closest('[data-q]')?.dataset.q;
    if (q === 'pause') queue.pause();
    if (q === 'resume') queue.resume();
    if (q === 'notify') { askNotificationPermission(); setTimeout(drawControls, 1500); }
    const card = e.target.closest('[data-batch]');
    if (!card) return;
    const id = Number(card.dataset.batch);
    if (e.target.closest('[data-toggle]')) {
      open.has(id) ? open.delete(id) : open.add(id);
      if (open.has(id) && !jobsByBatch.has(id)) loadBatch(id).then(drawBatches);
      return drawBatches();
    }
    const bAct = e.target.closest('[data-b]')?.dataset.b;
    if (bAct) {
      if (bAct === 'cancel' && !(await confirmDialog('Отменить пачку? Незапущенные задачи будут отменены, запущенные — по возможности остановлены у провайдера.', { okText: 'Отменить пачку', danger: true }))) return;
      try {
        await api(`/batches/${id}/${bAct}`, { method: 'POST' });
        if (bAct !== 'resume') {
          // stop starting new jobs of this batch; running ones keep polling (pause) or are dropped (cancel)
          for (const t of queue.list((t) => t.group === `batch:${id}`)) if (bAct === 'cancel' || t.state !== 'running') queue.cancel(t.key);
        }
        await loadBatch(id);
        if (bAct === 'resume') await enqueueJobs(jobsByBatch.get(id));
        drawBatches();
      } catch (err) { toast(err.message, 'err'); }
      return;
    }
    const row = e.target.closest('[data-job]');
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!row || !act) return;
    const jobId = Number(row.dataset.job);
    const job = jobsByBatch.get(id)?.find((j) => j.id === jobId);
    try {
      if (act === 'play') return openVideo(job);
      if (act === 'edit') {
        if (!(await openEditDialog(job))) return;
        await loadBatch(0);
        return drawBatches();
      }
      if (act === 'retry') {
        const { job: j } = await api(`/jobs/${jobId}/retry`, { method: 'POST' });
        publishJob(j);
        await enqueueJobs([j]);
      }
      if (act === 'cancel') {
        const { job: j } = await api(`/jobs/${jobId}/cancel`, { method: 'POST' });
        queue.cancel(`job:${jobId}`);
        publishJob(j);
      }
      await loadBatch(id);
      drawBatches();
    } catch (err) { toast(err.message, 'err'); }
  });
  root.addEventListener('change', (e) => { if (e.target.dataset.limit) queue.setLimit(e.target.dataset.limit, e.target.value); });

  function openVideo(job) {
    const dlg = $('#video-dlg', root);
    dlg.innerHTML = String(html`
      <div class="row" style="margin-bottom:10px"><strong>${job.exercise_name} · ${ANGLE[job.angle]} · ${modelLabel(job.model_id)}</strong><span class="spacer"></span><button data-close>✕</button></div>
      <div class="lightbox">
        <div>${playerHtml(job, { models })}</div>
        <div class="stack small">
          <div>Время генерации: ${fmtDuration(job.gen_time_ms)} · оценка $${Number(job.est_cost_usd).toFixed(3)}${job.has_audio ? ' · модель добавила звук (в приложении — muted)' : ''}</div>
          ${job.mode === 'edit' ? html`<div>Правка видео #${job.parent_job_id}: «${job.provider_meta?.edit?.instruction}» (${job.provider_meta?.edit?.strategy === 'native' ? 'нативная' : 'новая генерация'})</div>` : ''}
          <div><button class="btn-sm" data-edit>✎ Поправить</button> <a class="small" href="#/exercise/${job.exercise_id}">все версии →</a></div>
          <details><summary class="muted" style="cursor:pointer">Промпт</summary><pre class="prompt-text" style="margin-top:8px">${job.final_prompt}</pre></details>
        </div>
      </div>`);
    dlg.onclick = async (e) => {
      if (e.target === dlg || e.target.closest('[data-close]')) { dlg.close(); dlg.innerHTML = ''; }
      if (e.target.closest('[data-edit]')) {
        dlg.close();
        dlg.innerHTML = '';
        if (await openEditDialog(job)) { await loadBatch(0); drawBatches(); }
      }
    };
    dlg.showModal();
  }
  bindPlayers($('#video-dlg', root));

  // live updates
  const onJob = (e) => {
    const j = e.detail;
    const list = jobsByBatch.get(j.batch_id ?? 0);
    if (list) { const i = list.findIndex((x) => x.id === j.id); if (i >= 0) list[i] = { ...list[i], ...j }; }
    scheduleRefresh();
  };
  let t = null;
  const scheduleRefresh = () => { clearTimeout(t); t = setTimeout(() => refresh().catch(() => {}), 800); };
  const onQueue = () => drawControls();
  window.addEventListener('job', onJob);
  window.addEventListener('keyframe', scheduleRefresh);
  queue.addEventListener('change', onQueue);
  const ticker = setInterval(() => {
    const editsRunning = (jobsByBatch.get(0) || []).some((j) => !['done', 'failed', 'canceled'].includes(j.status));
    if (editsRunning || batches.some((b) => b.status === 'active')) refresh().catch(() => {});
  }, 15_000);

  drawControls();
  await refresh();
  return () => {
    window.removeEventListener('job', onJob);
    window.removeEventListener('keyframe', scheduleRefresh);
    queue.removeEventListener('change', onQueue);
    clearInterval(ticker);
    clearTimeout(t);
  };
}
