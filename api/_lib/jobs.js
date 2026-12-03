// Video job lifecycle helpers: keyframe ↔ job sync, finalization (provider → Blob), batch completion.
import { HttpError } from './http.js';
import { one, query } from './db.js';
import { putFile } from './blob.js';
import { getVideoModel } from '../../models.config.js';
import { getAdapter } from './providers/index.js';
import { ProviderError } from './providers/errors.js';
import { detectContainer, trackHandlers } from './media.js';

export const TERMINAL = ['done', 'failed', 'canceled'];

export const JOB_SELECT = `
  SELECT j.*, e.name AS exercise_name, e.slug AS exercise_slug, b.status AS batch_status
    FROM jobs j JOIN exercises e ON e.id = j.exercise_id LEFT JOIN batches b ON b.id = j.batch_id`;

export async function getJob(id) {
  const job = await one(`${JOB_SELECT} WHERE j.id = $1`, [id]);
  if (!job) throw new HttpError(404, 'Задача не найдена');
  return job;
}

/** Statements that move waiting i2v jobs forward once a keyframe is approved. */
export function jobsOnKeyframeApproved(kf) {
  return [
    `UPDATE jobs SET status = 'queued', keyframe_id = $1, keyframe_url = $2
      WHERE exercise_id = $3 AND angle = $4 AND params->>'aspectRatio' = $5 AND mode = 'i2v'
        AND status IN ('keyframe', 'keyframe_review')`,
    [kf.id, kf.image_url, kf.exercise_id, kf.angle, kf.aspect_ratio],
  ];
}

/** Jobs waiting for a keyframe: 'keyframe' (generating) ↔ 'keyframe_review' (waiting for my approval). */
export async function syncWaitingJobs(kf, status) {
  const from = status === 'keyframe_review' ? 'keyframe' : 'keyframe_review';
  await query(
    `UPDATE jobs SET status = $5
      WHERE exercise_id = $1 AND angle = $2 AND params->>'aspectRatio' = $3 AND mode = 'i2v' AND status = $4`,
    [kf.exercise_id, kf.angle, kf.aspect_ratio, from, status],
  );
}

/** Marks the batch done when all its jobs are terminal. Returns true if it just completed. */
export async function checkBatchDone(batchId) {
  if (!batchId) return false;
  const row = await one(
    `UPDATE batches SET status = 'done', finished_at = now()
      WHERE id = $1 AND status IN ('active', 'paused')
        AND NOT EXISTS (SELECT 1 FROM jobs WHERE batch_id = $1 AND status NOT IN ('done', 'failed', 'canceled'))
      RETURNING id`, [batchId]);
  return Boolean(row);
}


/** Downloads the finished video from the provider, stores it in Blob and marks the job done. */
export async function finalizeJob(job, video) {
  const claimed = await one(
    `UPDATE jobs SET provider_meta = provider_meta || jsonb_build_object('finalizing_at', now())
      WHERE id = $1 AND status IN ('submitted', 'processing')
        AND (provider_meta->>'finalizing_at' IS NULL OR (provider_meta->>'finalizing_at')::timestamptz < now() - interval '5 minutes')
      RETURNING id`, [job.id]);
  if (!claimed) return getJob(job.id); // another request is already transferring it

  try {
    const model = getVideoModel(job.model_id);
    let buf;
    if (video.base64) buf = Buffer.from(video.base64, 'base64');
    else if (video.url) {
      const headers = getAdapter(model).downloadHeaders?.() || {};
      const res = await fetch(video.url, { headers, redirect: 'follow', signal: AbortSignal.timeout(180_000) });
      if (!res.ok) throw new ProviderError(`Не удалось скачать видео у провайдера (${res.status})`, { retryable: res.status >= 500 });
      buf = Buffer.from(await res.arrayBuffer());
    } else throw new ProviderError('Провайдер не вернул видео');

    const container = detectContainer(buf);
    const handlers = container === 'mp4' || container === 'mov' ? trackHandlers(buf) : null;
    const hasAudio = handlers ? handlers.includes('soun') : Boolean(job.has_audio);
    const warnings = [];
    if (container !== 'mp4') warnings.push(`Провайдер вернул контейнер «${container}» (${video.mimeType}), а не MP4`);
    const ext = container === 'webm' ? 'webm' : container === 'mov' ? 'mov' : 'mp4';
    const name = `${job.exercise_slug}_${job.angle}_${model?.fileSlug || job.model_id}`;
    const blob = await putFile(`videos/${job.exercise_slug}/${name}.${ext}`, buf, container === 'mp4' ? 'video/mp4' : video.mimeType);

    await one(
      `UPDATE jobs SET status = 'done', video_url = $2, finished_at = now(), has_audio = $4,
              gen_time_ms = (extract(epoch FROM now() - submitted_at) * 1000)::int,
              provider_meta = (provider_meta - 'finalizing_at') || $3::jsonb
        WHERE id = $1 RETURNING id`,
      [job.id, blob.url, JSON.stringify({ container, sizeBytes: buf.length, tracks: handlers, warnings: [...(job.provider_meta?.warnings || []), ...warnings] }), hasAudio]);
  } catch (e) {
    await one(`UPDATE jobs SET provider_meta = provider_meta - 'finalizing_at' WHERE id = $1 RETURNING id`, [job.id]);
    throw e;
  }
  await checkBatchDone(job.batch_id);
  return getJob(job.id);
}

export async function failJob(job, message) {
  await one(
    `UPDATE jobs SET status = 'failed', error = $2, finished_at = now(),
            gen_time_ms = CASE WHEN submitted_at IS NULL THEN NULL ELSE (extract(epoch FROM now() - submitted_at) * 1000)::int END
      WHERE id = $1 RETURNING id`, [job.id, String(message).slice(0, 1000)]);
  await checkBatchDone(job.batch_id);
}
