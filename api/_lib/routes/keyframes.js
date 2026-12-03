// Keyframes (start frames): plan → generate (sync, image model) → review (approve / regenerate / upload own).
import { route } from '../router.js';
import { HttpError, toInt } from '../http.js';
import { one, query, transaction } from '../db.js';
import { putFile } from '../blob.js';
import { assertBudget } from '../spend.js';
import { getPresetVersion } from '../presets.js';
import { buildPrompts } from '../prompt-builder.js';
import { generateImage } from '../providers/gemini-image.js';
import { jobsOnKeyframeApproved, syncWaitingJobs } from '../jobs.js';
import { ANGLES, ASPECT_RATIOS, estimateKeyframeCost, getImageModel, keyframeDefaults } from '../../../models.config.js';

const KF_SELECT = `SELECT k.*, e.name AS exercise_name, e.slug AS exercise_slug
                     FROM keyframes k JOIN exercises e ON e.id = k.exercise_id`;
const STALE = `interval '6 minutes'`;

async function getKeyframe(id) {
  const kf = await one(`${KF_SELECT} WHERE k.id = $1`, [id]);
  if (!kf) throw new HttpError(404, 'Кадр не найден');
  return kf;
}

async function exerciseImages(exerciseId, limit = keyframeDefaults.maxExerciseImages) {
  return (await query('SELECT url FROM exercise_images WHERE exercise_id = $1 ORDER BY sort, id LIMIT $2', [exerciseId, limit]))
    .map((r) => r.url);
}

/** Front keyframe used as a consistency reference for the side angle. */
async function frontReference(kf) {
  const row = await one(
    `SELECT image_url FROM keyframes
      WHERE exercise_id = $1 AND angle = 'front' AND aspect_ratio = $2 AND image_url IS NOT NULL
        AND status IN ('approved', 'review')
      ORDER BY (status = 'approved') DESC, created_at DESC LIMIT 1`,
    [kf.exercise_id, kf.aspect_ratio],
  );
  return row?.image_url || null;
}

async function refGroupsFor(kf, version) {
  const refs = version.ref_images || [];
  const byRole = (role) => refs.filter((r) => r.role === role).map((r) => r.url);
  const groups = [
    { label: 'Trainer reference — keep exactly this person: same face, body build and outfit.', urls: byRole('trainer') },
    { label: 'Studio / environment reference — use this background, lighting and atmosphere.', urls: byRole('gym') },
    { label: 'Additional style reference.', urls: byRole('other') },
    {
      label: 'Exercise reference images — use them only for the equipment and the starting posture, not for the identity of the person.',
      urls: await exerciseImages(kf.exercise_id),
    },
  ];
  if (kf.angle === 'side') {
    const front = await frontReference(kf);
    if (front) {
      groups.push({
        label: 'Front-view frame of the same scene — keep the same trainer, outfit, equipment and environment; only move the camera to a side (profile) view.',
        urls: [front],
      });
    }
  }
  return groups.filter((g) => g.urls.length);
}

function approveStatements(kf) {
  return [
    [`UPDATE keyframes SET status = 'review'
       WHERE exercise_id = $1 AND angle = $2 AND aspect_ratio = $3 AND status = 'approved' AND id <> $4`,
    [kf.exercise_id, kf.angle, kf.aspect_ratio, kf.id]],
    [`UPDATE keyframes SET status = 'approved' WHERE id = $1`, [kf.id]],
    jobsOnKeyframeApproved(kf),
  ];
}

route('GET', '/keyframes', async ({ query: q }) => {
  const where = [];
  const params = [];
  if (q.get('status')) { params.push(q.get('status').split(',')); where.push(`k.status = ANY($${params.length}::text[])`); }
  if (q.get('exercise_id')) { params.push(toInt(q.get('exercise_id'), 'exercise_id')); where.push(`k.exercise_id = $${params.length}`); }
  const rows = await query(
    `${KF_SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY k.created_at DESC, k.id DESC LIMIT 3000`, params);
  return { keyframes: rows };
});

/**
 * Creates pending keyframes for exercises × angles.
 * Body: { exercise_ids, angles, preset_id?, aspect_ratio, image_size?, refinement?, skip_approved? }
 */
route('POST', '/keyframes/plan', async ({ body }) => {
  const b = await body();
  const ids = (Array.isArray(b.exercise_ids) ? b.exercise_ids : []).map((x) => toInt(x, 'exercise_id'));
  if (!ids.length) throw new HttpError(400, 'Не выбраны упражнения');
  const angles = (Array.isArray(b.angles) ? b.angles : ['front']).filter((a) => ANGLES.includes(a));
  if (!angles.length) throw new HttpError(400, 'Не выбран ракурс');
  const aspect = ASPECT_RATIOS.includes(b.aspect_ratio) ? b.aspect_ratio : '9:16';
  const model = getImageModel();
  const imageSize = model.imageSizes.includes(b.image_size) ? b.image_size : keyframeDefaults.imageSize;
  const refinement = String(b.refinement || '').trim();
  const skipApproved = b.skip_approved !== false;
  const autoApprove = Boolean(b.auto_approve);

  const version = await getPresetVersion(b.preset_id ? toInt(b.preset_id) : null);
  const exercises = await query('SELECT * FROM exercises WHERE id = ANY($1::int[]) ORDER BY lower(name)', [ids]);
  const approved = new Set((await query(
    `SELECT exercise_id, angle FROM keyframes WHERE status = 'approved' AND aspect_ratio = $1 AND exercise_id = ANY($2::int[])`,
    [aspect, ids])).map((r) => `${r.exercise_id}:${r.angle}`));
  const imgCounts = new Map((await query(
    'SELECT exercise_id, count(*)::int AS n FROM exercise_images WHERE exercise_id = ANY($1::int[]) GROUP BY exercise_id', [ids]))
    .map((r) => [r.exercise_id, r.n]));

  const rows = [];
  let skipped = 0;
  for (const ex of exercises) {
    for (const angle of angles) {
      if (skipApproved && approved.has(`${ex.id}:${angle}`)) { skipped++; continue; }
      const { keyframe } = buildPrompts({ version, exercise: ex, angle, refinement });
      const refCount = (version.ref_images?.length || 0)
        + Math.min(imgCounts.get(ex.id) || 0, keyframeDefaults.maxExerciseImages) + (angle === 'side' ? 1 : 0);
      rows.push({ ex, angle, prompt: keyframe.full, cost: estimateKeyframeCost({ model: model.id, imageSize, refCount }) });
    }
  }
  rows.sort((a, b2) => (a.angle === b2.angle ? 0 : a.angle === 'front' ? -1 : 1));
  const total = rows.reduce((s, r) => s + r.cost, 0);
  if (b.dry_run) return { count: rows.length, skipped, est_cost_usd: total };
  if (!rows.length) return { keyframes: [], skipped, est_cost_usd: 0 };
  await assertBudget(total);

  const created = await transaction(rows.map((r) => [
    `INSERT INTO keyframes (exercise_id, angle, preset_id, preset_version, prompt, image_model, aspect_ratio, est_cost_usd, params)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [r.ex.id, r.angle, version.preset_id, version.version, r.prompt, model.id, aspect, r.cost,
      JSON.stringify({ imageSize, refinement, autoApprove })],
  ]));
  const newIds = created.map((x) => x[0].id);
  return { keyframes: await query(`${KF_SELECT} WHERE k.id = ANY($1::int[]) ORDER BY k.id`, [newIds]), skipped, est_cost_usd: total };
});

/** Runs the image model for a pending/failed keyframe (synchronous, typically 10–60 s). Body: { auto_approve? } */
route('POST', '/keyframes/:id/generate', async ({ params, body }) => {
  const id = toInt(params.id);
  const b = await body();
  let kf = await getKeyframe(id);
  const autoApprove = b.auto_approve ?? kf.params?.autoApprove ?? false;
  const version = await getPresetVersion(kf.preset_id, kf.preset_version);
  const refGroups = await refGroupsFor(kf, version);
  const refCount = refGroups.reduce((s, g) => s + g.urls.length, 0);
  const imageSize = kf.params?.imageSize || keyframeDefaults.imageSize;
  const cost = estimateKeyframeCost({ model: kf.image_model, imageSize, refCount });
  await assertBudget(cost);

  const claimed = await one(
    `UPDATE keyframes SET status = 'generating', started_at = now(), attempts = attempts + 1, error = NULL, est_cost_usd = $2
      WHERE id = $1 AND (status IN ('pending', 'failed') OR (status = 'generating' AND started_at < now() - ${STALE}))
      RETURNING id`, [id, cost]);
  if (!claimed) throw new HttpError(409, `Кадр уже в статусе «${kf.status}»`);

  const t0 = Date.now();
  try {
    const img = await generateImage({
      model: kf.image_model || keyframeDefaults.model,
      prompt: kf.prompt,
      refGroups,
      aspectRatio: kf.aspect_ratio,
      imageSize,
    });
    const ext = img.mimeType === 'image/png' ? 'png' : 'jpg';
    const blob = await putFile(`keyframes/${kf.exercise_slug}/${kf.angle}.${ext}`, img.buffer, img.mimeType);
    const meta = { ...kf.params, refs: refGroups.map((g) => ({ label: g.label, count: g.urls.length })), warnings: img.warnings };
    await one(
      `UPDATE keyframes SET image_url = $2, status = 'review', finished_at = now(), gen_time_ms = $3, params = $4
        WHERE id = $1 RETURNING id`, [id, blob.url, Date.now() - t0, JSON.stringify(meta)]);
    kf = await getKeyframe(id);
    await syncWaitingJobs(kf, 'keyframe_review');
    if (autoApprove) {
      await transaction(approveStatements(kf));
      kf = await getKeyframe(id);
    }
    return { keyframe: kf };
  } catch (err) {
    await one(`UPDATE keyframes SET status = 'failed', error = $2, finished_at = now(), gen_time_ms = $3 WHERE id = $1 RETURNING id`,
      [id, String(err.message || err).slice(0, 1000), Date.now() - t0]);
    throw err;
  }
});

/** New attempt for the same exercise × angle (prompt rebuilt from current exercise data, same preset version). */
route('POST', '/keyframes/:id/regenerate', async ({ params, body }) => {
  const kf = await getKeyframe(toInt(params.id));
  const { refinement } = await body();
  const exercise = await one('SELECT * FROM exercises WHERE id = $1', [kf.exercise_id]);
  const version = await getPresetVersion(kf.preset_id, kf.preset_version).catch(() => getPresetVersion(null));
  const extra = refinement !== undefined ? String(refinement).trim() : (kf.params?.refinement || '');
  const { keyframe } = buildPrompts({ version, exercise, angle: kf.angle, refinement: extra });
  const row = await one(
    `INSERT INTO keyframes (exercise_id, angle, batch_id, preset_id, preset_version, prompt, image_model, aspect_ratio, est_cost_usd, params)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
    [kf.exercise_id, kf.angle, kf.batch_id, version.preset_id, version.version, keyframe.full,
      kf.image_model || keyframeDefaults.model, kf.aspect_ratio, kf.est_cost_usd,
      JSON.stringify({ imageSize: kf.params?.imageSize || keyframeDefaults.imageSize, refinement: extra })]);
  if (['review', 'failed'].includes(kf.status)) await one(`UPDATE keyframes SET status = 'rejected' WHERE id = $1 RETURNING id`, [kf.id]);
  await syncWaitingJobs(kf, 'keyframe');
  return { keyframe: await getKeyframe(row.id) };
});

route('POST', '/keyframes/:id/approve', async ({ params }) => {
  const kf = await getKeyframe(toInt(params.id));
  if (!kf.image_url) throw new HttpError(400, 'У кадра нет изображения');
  await transaction(approveStatements(kf));
  return { keyframe: await getKeyframe(kf.id) };
});

route('POST', '/keyframes/:id/reject', async ({ params }) => {
  const kf = await getKeyframe(toInt(params.id));
  if (['pending', 'generating'].includes(kf.status)) throw new HttpError(409, 'Кадр ещё не сгенерирован');
  await one(`UPDATE keyframes SET status = 'rejected' WHERE id = $1 RETURNING id`, [kf.id]);
  return { keyframe: await getKeyframe(kf.id) };
});

/** Own frame uploaded to Blob by the browser → approved immediately. Body: { exercise_id, angle, aspect_ratio, image_url } */
route('POST', '/keyframes/upload', async ({ body }) => {
  const b = await body();
  const exerciseId = toInt(b.exercise_id, 'exercise_id');
  if (!ANGLES.includes(b.angle)) throw new HttpError(400, 'Некорректный ракурс');
  if (!/^https:\/\/[^/]+\.public\.blob\.vercel-storage\.com\//.test(b.image_url || '')) throw new HttpError(400, 'Ожидается URL файла в Blob');
  const aspect = ASPECT_RATIOS.includes(b.aspect_ratio) ? b.aspect_ratio : '9:16';
  const row = await one(
    `INSERT INTO keyframes (exercise_id, angle, source, image_url, status, aspect_ratio, finished_at, preset_id, preset_version)
     VALUES ($1, $2, 'uploaded', $3, 'review', $4, now(), $5, $6) RETURNING id`,
    [exerciseId, b.angle, b.image_url, aspect, b.preset_id ?? null, b.preset_version ?? null]);
  const kf = await getKeyframe(row.id);
  await transaction(approveStatements(kf));
  return { keyframe: await getKeyframe(row.id) };
});
