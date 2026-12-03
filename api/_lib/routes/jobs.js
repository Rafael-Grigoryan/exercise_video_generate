// Batches (N exercises × M models × angles) and video jobs: submit → poll status → video in Blob.
import { route } from '../router.js';
import { HttpError, toInt } from '../http.js';
import { one, query, transaction } from '../db.js';
import { assertBudget } from '../spend.js';
import { getPresetVersion } from '../presets.js';
import { buildPrompts } from '../prompt-builder.js';
import { getAdapter } from '../providers/index.js';
import { JOB_SELECT, TERMINAL, checkBatchDone, failJob, finalizeJob, getJob } from '../jobs.js';
import { estimateVideoCost, resolveParams } from '../../../public/js/shared/params.js';
import { ANGLES, ASPECT_RATIOS, RESOLUTIONS, estimateKeyframeCost, getImageModel, getVideoModel, keyframeDefaults } from '../../../models.config.js';

// ---------------------------------------------------------------- batches

/**
 * Plans (dry_run) or creates a batch.
 * Body: { exercise_ids, model_ids, angles, preset_id, params: {aspectRatio, resolution, duration, audio, loop},
 *         refinement, mode: 'i2v'|'t2v', auto_approve_keyframes, keyframe_image_size, dry_run }
 */
route('POST', '/batches', async ({ body }) => {
  const b = await body();
  const ids = (b.exercise_ids || []).map((x) => toInt(x, 'exercise_id'));
  if (!ids.length) throw new HttpError(400, 'Не выбраны упражнения');
  const models = (b.model_ids || []).map((id) => getVideoModel(id) || (() => { throw new HttpError(400, `Неизвестная модель ${id}`); })());
  if (!models.length) throw new HttpError(400, 'Не выбрана модель');
  const angles = (b.angles || []).filter((a) => ANGLES.includes(a));
  if (!angles.length) throw new HttpError(400, 'Не выбран ракурс');
  const mode = b.mode === 't2v' ? 't2v' : 'i2v';
  const p = b.params || {};
  const requested = {
    aspectRatio: ASPECT_RATIOS.includes(p.aspectRatio) ? p.aspectRatio : '9:16',
    resolution: RESOLUTIONS.includes(p.resolution) ? p.resolution : '720p',
    duration: Number(p.duration) || 5,
    audio: Boolean(p.audio),
    loop: p.loop !== false,
  };
  const refinement = String(b.refinement || '').trim();
  const version = await getPresetVersion(b.preset_id ? toInt(b.preset_id) : null);
  const imageModel = getImageModel();
  const imageSize = imageModel.imageSizes.includes(b.keyframe_image_size) ? b.keyframe_image_size : keyframeDefaults.imageSize;

  const exercises = await query('SELECT * FROM exercises WHERE id = ANY($1::int[]) ORDER BY lower(name)', [ids]);
  const kfRows = await query(
    `SELECT DISTINCT ON (exercise_id, angle, aspect_ratio, status = 'approved') id, exercise_id, angle, aspect_ratio, status, image_url
       FROM keyframes WHERE exercise_id = ANY($1::int[]) AND status IN ('approved', 'pending', 'generating', 'review')
      ORDER BY exercise_id, angle, aspect_ratio, status = 'approved', id DESC`, [ids]);
  const approvedKf = new Map();
  const openKf = new Map();
  for (const k of kfRows) (k.status === 'approved' ? approvedKf : openKf).set(`${k.exercise_id}:${k.angle}:${k.aspect_ratio}`, k);
  const imgCounts = new Map((await query(
    'SELECT exercise_id, count(*)::int AS n FROM exercise_images WHERE exercise_id = ANY($1::int[]) GROUP BY exercise_id', [ids]))
    .map((r) => [r.exercise_id, r.n]));

  const perModel = models.map((m) => {
    const r = resolveParams(requested, m.capabilities, { withKeyframe: mode === 'i2v' });
    return { model: m, ...r, cost: estimateVideoCost(m.capabilities, r.params) };
  });

  const jobs = [];
  const newKeyframes = new Map();
  for (const ex of exercises) {
    for (const angle of angles) {
      const prompts = buildPrompts({ version, exercise: ex, angle, duration: requested.duration, refinement });
      for (const pm of perModel) {
        const caps = pm.model.capabilities;
        const prompt = buildPrompts({ version, exercise: ex, angle, duration: pm.params.duration, refinement }).video;
        const job = {
          ex, angle, model: pm.model, cost: pm.cost, hasAudio: pm.hasAudio,
          params: { ...pm.params, lastFrame: pm.useLastFrame, seed: null },
          prompt: caps.supportsNegativePrompt ? prompt.prompt : prompt.full,
          negative: caps.supportsNegativePrompt ? prompt.negative : '',
          status: 'queued', keyframeId: null, keyframeUrl: null,
        };
        if (mode === 'i2v') {
          const key = `${ex.id}:${angle}:${pm.params.aspectRatio}`;
          const approved = approvedKf.get(key);
          const open = openKf.get(key);
          if (approved) Object.assign(job, { keyframeId: approved.id, keyframeUrl: approved.image_url });
          else if (open) job.status = open.status === 'review' ? 'keyframe_review' : 'keyframe';
          else {
            job.status = 'keyframe';
            if (!newKeyframes.has(key)) {
              const refCount = (version.ref_images?.length || 0) + Math.min(imgCounts.get(ex.id) || 0, keyframeDefaults.maxExerciseImages) + (angle === 'side' ? 1 : 0);
              newKeyframes.set(key, {
                ex, angle, aspect: pm.params.aspectRatio, prompt: prompts.keyframe.full,
                cost: estimateKeyframeCost({ model: imageModel.id, imageSize, refCount }),
              });
            }
          }
        }
        jobs.push(job);
      }
    }
  }
  const kfList = [...newKeyframes.values()].sort((a, c) => (a.angle === c.angle ? 0 : a.angle === 'front' ? -1 : 1));
  const estVideos = jobs.reduce((s, j) => s + j.cost, 0);
  const estKeyframes = kfList.reduce((s, k) => s + k.cost, 0);
  const summary = {
    jobs: jobs.length,
    keyframes_to_generate: kfList.length,
    jobs_waiting_keyframe: jobs.filter((j) => j.status !== 'queued').length,
    est_videos_usd: estVideos,
    est_keyframes_usd: estKeyframes,
    est_total_usd: estVideos + estKeyframes,
    models: perModel.map((pm) => ({ id: pm.model.id, label: pm.model.label, params: pm.params, useLastFrame: pm.useLastFrame, adjustments: pm.adjustments, est_per_video_usd: pm.cost })),
  };
  if (b.dry_run) return summary;
  if (!jobs.length) throw new HttpError(400, 'Нечего генерировать');
  await assertBudget(summary.est_total_usd);

  const batch = await one(
    `INSERT INTO batches (title, preset_id, preset_version, refinement, params, model_ids, angles, auto_approve_keyframes, est_cost_usd)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
    [String(b.title || '').trim() || null, version.preset_id, version.version, refinement,
      JSON.stringify({ ...requested, mode, keyframeImageSize: imageSize }), models.map((m) => m.id), angles,
      Boolean(b.auto_approve_keyframes), summary.est_total_usd]);
  try {
    await transaction([
      ...kfList.map((k) => [
        `INSERT INTO keyframes (exercise_id, angle, batch_id, preset_id, preset_version, prompt, image_model, aspect_ratio, est_cost_usd, params)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [k.ex.id, k.angle, batch.id, version.preset_id, version.version, k.prompt, imageModel.id, k.aspect, k.cost,
          JSON.stringify({ imageSize, refinement, autoApprove: Boolean(b.auto_approve_keyframes) })]]),
      ...jobs.map((j) => [
        `INSERT INTO jobs (batch_id, exercise_id, angle, keyframe_id, model_id, provider, mode, preset_id, preset_version,
                           final_prompt, refinement, keyframe_url, params, has_audio, status, est_cost_usd, provider_meta)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
        [batch.id, j.ex.id, j.angle, j.keyframeId, j.model.id, j.model.adapter, mode, version.preset_id, version.version,
          j.prompt, refinement, j.keyframeUrl, JSON.stringify(j.params), j.hasAudio, j.status, j.cost,
          JSON.stringify(j.negative ? { negative: j.negative } : {})]]),
    ]);
  } catch (e) {
    await one('DELETE FROM batches WHERE id = $1 RETURNING id', [batch.id]);
    throw e;
  }
  const createdKeyframes = await query(
    `SELECT k.*, e.name AS exercise_name, e.slug AS exercise_slug FROM keyframes k JOIN exercises e ON e.id = k.exercise_id
      WHERE k.batch_id = $1 ORDER BY (k.angle = 'front') DESC, k.id`, [batch.id]);
  const createdJobs = await query(`${JOB_SELECT} WHERE j.batch_id = $1 ORDER BY j.id`, [batch.id]);
  return { batch, ...summary, keyframes: createdKeyframes, jobs: createdJobs };
});

const BATCH_COUNTS = `
  SELECT b.*,
    count(j.id)::int AS total,
    count(j.id) FILTER (WHERE j.status = 'done')::int AS done,
    count(j.id) FILTER (WHERE j.status = 'failed')::int AS failed,
    count(j.id) FILTER (WHERE j.status = 'canceled')::int AS canceled,
    count(j.id) FILTER (WHERE j.status IN ('submitted', 'processing'))::int AS running,
    count(j.id) FILTER (WHERE j.status IN ('keyframe', 'keyframe_review'))::int AS waiting_keyframe,
    count(j.id) FILTER (WHERE j.status = 'queued')::int AS queued
  FROM batches b LEFT JOIN jobs j ON j.batch_id = b.id`;

route('GET', '/batches', async ({ query: q }) => {
  const limit = Math.min(Number(q.get('limit')) || 30, 200);
  return { batches: await query(`${BATCH_COUNTS} GROUP BY b.id ORDER BY b.id DESC LIMIT $1`, [limit]) };
});

route('GET', '/batches/:id', async ({ params }) => {
  const id = toInt(params.id);
  const batch = await one(`${BATCH_COUNTS} WHERE b.id = $1 GROUP BY b.id`, [id]);
  if (!batch) throw new HttpError(404, 'Пачка не найдена');
  return { batch, jobs: await query(`${JOB_SELECT} WHERE j.batch_id = $1 ORDER BY j.id`, [id]) };
});

route('POST', '/batches/:id/:action', async ({ params }) => {
  const id = toInt(params.id);
  const { action } = params;
  if (action === 'pause') await one(`UPDATE batches SET status = 'paused' WHERE id = $1 AND status = 'active' RETURNING id`, [id]);
  else if (action === 'resume') await one(`UPDATE batches SET status = 'active' WHERE id = $1 AND status = 'paused' RETURNING id`, [id]);
  else if (action === 'cancel') {
    const running = await query(`SELECT * FROM jobs WHERE batch_id = $1 AND status IN ('submitted', 'processing') AND provider_task_id IS NOT NULL`, [id]);
    await transaction([
      [`UPDATE jobs SET status = 'canceled', finished_at = now() WHERE batch_id = $1 AND status NOT IN ('done', 'failed', 'canceled')`, [id]],
      [`UPDATE batches SET status = 'canceled', finished_at = now() WHERE id = $1 AND status IN ('active', 'paused')`, [id]],
      [`UPDATE keyframes SET status = 'rejected' WHERE batch_id = $1 AND status = 'pending'`, [id]],
    ]);
    await Promise.allSettled(running.map((j) => getAdapter(getVideoModel(j.model_id)).cancel?.(j.provider_task_id, j)));
  } else throw new HttpError(404, 'Неизвестное действие');
  return { batch: await one(`${BATCH_COUNTS} WHERE b.id = $1 GROUP BY b.id`, [id]) };
});

// ---------------------------------------------------------------- jobs

route('GET', '/jobs', async ({ query: q }) => {
  const where = [];
  const params = [];
  const add = (sql, v) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)); };
  if (q.get('batch_id')) add('j.batch_id = ?', toInt(q.get('batch_id'), 'batch_id'));
  if (q.get('exercise_id')) add('j.exercise_id = ?', toInt(q.get('exercise_id'), 'exercise_id'));
  if (q.get('status')) add('j.status = ANY(?::text[])', q.get('status').split(','));
  if (q.get('standalone')) where.push('j.batch_id IS NULL');
  const limit = Math.min(Number(q.get('limit')) || 500, 2000);
  params.push(limit);
  return { jobs: await query(`${JOB_SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY j.id DESC LIMIT $${params.length}`, params) };
});

route('GET', '/jobs/:id', async ({ params }) => ({ job: await getJob(toInt(params.id)) }));

/** Sends a queued job to its provider (async), or runs it synchronously if the model has no async mode. */
route('POST', '/jobs/:id/submit', async ({ params }) => {
  const id = toInt(params.id);
  let job = await getJob(id);
  if (['submitted', 'processing', 'done'].includes(job.status)) return { job };
  if (!['queued', 'failed'].includes(job.status)) throw new HttpError(409, `Задача в статусе «${job.status}» — отправить нельзя`);
  if (['paused', 'canceled'].includes(job.batch_status)) throw new HttpError(409, `Пачка ${job.batch_status === 'paused' ? 'на паузе' : 'отменена'}`);
  const edit = job.mode === 'edit' ? job.provider_meta?.edit : null;
  const baseMode = edit ? edit.baseMode : job.mode;
  if (baseMode === 'i2v' && !job.keyframe_url) throw new HttpError(409, 'Нет одобренного ключевого кадра');
  const model = getVideoModel(job.model_id);
  if (!model) throw new HttpError(400, `Модель ${job.model_id} больше не в реестре`);
  const adapter = getAdapter(model);
  await assertBudget(Number(job.est_cost_usd));

  const claimed = await one(
    `UPDATE jobs SET status = 'submitted', submitted_at = now(), finished_at = NULL, attempts = attempts + 1,
            error = NULL, provider_task_id = NULL, gen_time_ms = NULL
      WHERE id = $1 AND status IN ('queued', 'failed') RETURNING id`, [id]);
  if (!claimed) return { job: await getJob(id) };

  let refImages = [];
  if (baseMode === 't2v' && job.preset_id) {
    const v = await getPresetVersion(job.preset_id, job.preset_version).catch(() => null);
    refImages = (v?.ref_images || []).filter((r) => r.role !== 'other').map((r) => r.url);
  }
  // final_prompt becomes the exact text sent (adapters may add frame instructions); keep the original for retries
  const basePrompt = job.provider_meta?.basePrompt ?? job.final_prompt;
  const generate = (prompt) => adapter.submit({
    model: model.id,
    modelConfig: model,
    mode: baseMode,
    prompt,
    negative: job.provider_meta?.negative || '',
    keyframeUrl: job.keyframe_url,
    lastFrameUrl: job.params.lastFrame ? job.keyframe_url : null,
    refImages,
    params: job.params,
  });
  try {
    let r;
    if (edit?.strategy === 'native') {
      try {
        r = await adapter.edit({ model: model.id, modelConfig: model, previousInteractionId: edit.parentInteractionId, prompt: job.final_prompt, params: job.params });
      } catch (e) {
        if (!adapter.isMissingParent?.(e)) throw e;
        // the source interaction expired or was not stored — regenerate from the keyframe instead
        r = await generate(edit.regeneratePrompt);
        r.meta = { ...r.meta, edit: { ...edit, strategy: 'regenerate', fallbackReason: e.message.slice(0, 300) } };
      }
    } else {
      r = await generate(edit ? edit.regeneratePrompt : basePrompt);
    }
    await one(
      `UPDATE jobs SET status = 'processing', provider_task_id = $2, provider_meta = provider_meta || $3::jsonb, final_prompt = $4
        WHERE id = $1 RETURNING id`,
      [id, r.taskId, JSON.stringify({ ...r.meta, ...(edit ? {} : { basePrompt }) }), r.sentPrompt || job.final_prompt]);
    job = await getJob(id);
    if (r.done) job = await finalizeJob(job, r.video);
    return { job };
  } catch (e) {
    await failJob(job, e.message);
    throw e;
  }
});

/** Polls the provider once; when the video is ready, transfers it to Blob. */
route('GET', '/jobs/:id/status', async ({ params }) => {
  const id = toInt(params.id);
  let job = await getJob(id);
  if (!['submitted', 'processing'].includes(job.status) || !job.provider_task_id) return { job };
  const model = getVideoModel(job.model_id);
  const st = await getAdapter(model).status(job.provider_task_id, job);
  if (st.state === 'done') {
    job = await finalizeJob(job, st.video);
  } else if (st.state === 'failed') {
    await failJob(job, st.error || 'Провайдер сообщил об ошибке');
    job = await getJob(id);
  } else if (job.status === 'submitted') {
    await one(`UPDATE jobs SET status = 'processing' WHERE id = $1 RETURNING id`, [id]);
    job = await getJob(id);
  }
  const batchDone = job.batch_id && TERMINAL.includes(job.status)
    ? (await one('SELECT status FROM batches WHERE id = $1', [job.batch_id]))?.status === 'done' : false;
  return { job, progress: st.progress ?? null, batchDone };
});

route('POST', '/jobs/:id/cancel', async ({ params }) => {
  const job = await getJob(toInt(params.id));
  if (TERMINAL.includes(job.status)) return { job };
  await one(`UPDATE jobs SET status = 'canceled', finished_at = now() WHERE id = $1 RETURNING id`, [job.id]);
  if (job.provider_task_id) {
    await getAdapter(getVideoModel(job.model_id)).cancel?.(job.provider_task_id, job).catch(() => {});
  }
  await checkBatchDone(job.batch_id);
  return { job: await getJob(job.id) };
});

route('POST', '/jobs/:id/retry', async ({ params }) => {
  const job = await getJob(toInt(params.id));
  if (!['failed', 'canceled'].includes(job.status)) throw new HttpError(409, 'Повторить можно только задачу с ошибкой или отменённую');
  const status = job.mode === 'i2v' && !job.keyframe_url ? 'keyframe' : 'queued';
  await one(`UPDATE jobs SET status = $2, error = NULL, finished_at = NULL WHERE id = $1 RETURNING id`, [job.id, status]);
  if (job.batch_id) await one(`UPDATE batches SET status = 'active', finished_at = NULL WHERE id = $1 AND status = 'done' RETURNING id`, [job.batch_id]);
  return { job: await getJob(job.id) };
});
