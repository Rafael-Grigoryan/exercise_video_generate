// Runs video jobs in the browser queue: submit → poll every ~12 s → done (video moved to Blob by the server).
// State lives in the DB; after a reload unfinished jobs are picked up again.
import { api, getConfig } from '../api.js';
import { queue } from '../queue.js';
import { toast } from '../ui.js';

const POLL_MS = 12_000;
const ANGLE = { front: 'спереди', side: 'сбоку' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function publishJob(job) {
  window.dispatchEvent(new CustomEvent('job', { detail: job }));
}

async function modelInfo(id) {
  const cfg = await getConfig();
  return cfg.videoModels.find((m) => m.id === id) || { id, label: id, queue: id };
}

async function runJob(id, task) {
  let { job } = await api(`/jobs/${id}`);
  if (['queued', 'failed'].includes(job.status)) {
    ({ job } = await api(`/jobs/${id}/submit`, { method: 'POST' }));
    publishJob(job);
  }
  let netErrors = 0;
  while (['submitted', 'processing'].includes(job.status)) {
    await sleep(POLL_MS + Math.random() * 3000);
    if (task.state === 'canceled') return job;
    try {
      const r = await api(`/jobs/${id}/status`);
      job = r.job;
      netErrors = 0;
      publishJob(job);
      if (r.batchDone) notifyBatchDone(job.batch_id);
    } catch (e) {
      // keep polling through transient errors (network, 5xx, provider 429 on GET)
      if ((e.status === 0 || e.status >= 500 || e.status === 429) && ++netErrors <= 6) continue;
      throw e;
    }
  }
  if (job.status === 'failed') {
    const err = new Error(job.error || 'Ошибка генерации');
    err.data = { retryable: false };
    throw err;
  }
  if (job.status === 'done' && !job.batch_id) {
    const m = await modelInfo(job.model_id);
    toast(`Готово: ${job.exercise_name} · ${ANGLE[job.angle]} · ${m.label}${job.mode === 'edit' ? ' (правка)' : ''}`, 'ok');
  }
  return job;
}

export async function enqueueJobs(jobs) {
  for (const job of jobs) {
    if (!['queued', 'submitted', 'processing'].includes(job.status)) continue;
    if (['paused', 'canceled'].includes(job.batch_status)) continue;
    const m = await modelInfo(job.model_id);
    queue.add({
      key: `job:${job.id}`,
      group: job.batch_id ? `batch:${job.batch_id}` : 'edits',
      kind: 'job',
      provider: m.queue,
      label: `${job.exercise_name} · ${ANGLE[job.angle]} · ${m.label}`,
      run: (task) => runJob(job.id, task),
    });
  }
}

/** Picks up jobs that became 'queued' (e.g. after a keyframe approval) or were left running before a reload. */
export async function resumeJobs() {
  try {
    const { jobs } = await api('/jobs?status=queued,submitted,processing&limit=2000');
    await enqueueJobs(jobs.reverse());
  } catch (e) {
    console.warn('resume jobs failed', e);
  }
}

// ---- batch completion notifications
const notified = new Set(JSON.parse(sessionStorage.getItem('evs.notifiedBatches') || '[]'));
export async function notifyBatchDone(batchId) {
  if (!batchId || notified.has(batchId)) return;
  notified.add(batchId);
  sessionStorage.setItem('evs.notifiedBatches', JSON.stringify([...notified]));
  let text = `Пачка #${batchId} завершена`;
  try {
    const { batch } = await api(`/batches/${batchId}`);
    text += `: готово ${batch.done}${batch.failed ? `, ошибок ${batch.failed}` : ''}${batch.canceled ? `, отменено ${batch.canceled}` : ''}`;
  } catch { /* ignore */ }
  toast(text, 'ok', 8000);
  if ('Notification' in window && Notification.permission === 'granted') {
    try { new Notification('Exercise Video Studio', { body: text, tag: `batch-${batchId}` }); } catch { /* ignore */ }
  }
}

export function askNotificationPermission() {
  if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
}

// A keyframe approval moves waiting jobs to 'queued' on the server → pick them up.
let refreshTimer = null;
window.addEventListener('keyframe', (e) => {
  if (e.detail?.status !== 'approved') return;
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(resumeJobs, 500);
});
