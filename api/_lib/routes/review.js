// Review (approve / reject / rating), model statistics and the list of approved videos for export.
import { route } from '../router.js';
import { HttpError, toInt } from '../http.js';
import { one, query, transaction } from '../db.js';
import { getJob, JOB_SELECT } from '../jobs.js';
import { safetyNotes } from '../importer.js';

export const REVIEW_STATUSES = ['pending', 'approved', 'rejected'];

/** Validates a review update. Returns only the fields that were sent. */
export function parseReview(b) {
  const out = {};
  if (b.review_status !== undefined) {
    if (!REVIEW_STATUSES.includes(b.review_status)) throw new HttpError(400, 'Некорректный статус проверки');
    out.review_status = b.review_status;
  }
  if (b.rating !== undefined) {
    const r = b.rating === null || b.rating === '' || Number(b.rating) === 0 ? null : Number(b.rating);
    if (r !== null && !(Number.isInteger(r) && r >= 1 && r <= 5)) throw new HttpError(400, 'Оценка — целое число от 1 до 5');
    out.rating = r;
  }
  if (b.review_notes !== undefined) out.review_notes = String(b.review_notes ?? '').slice(0, 4000);
  return out;
}

/**
 * Body: { review_status?, rating?, review_notes? }.
 * Only one approved video per exercise × angle: approving this one returns the previous one to 'pending'.
 */
route('POST', '/jobs/:id/review', async ({ params, body }) => {
  const id = toInt(params.id);
  const data = parseReview((await body()) || {});
  if (!Object.keys(data).length) throw new HttpError(400, 'Нечего сохранять');
  const job = await getJob(id);
  if (job.status !== 'done' || !job.video_url) throw new HttpError(409, 'Проверять можно только готовое видео');

  const sets = [];
  const values = [id];
  for (const [k, v] of Object.entries(data)) { values.push(v); sets.push(`${k} = $${values.length}`); }
  const stmts = [];
  let demoted = null;
  if (data.review_status === 'approved') {
    demoted = await one(
      `SELECT id FROM jobs WHERE exercise_id = $1 AND angle = $2 AND review_status = 'approved' AND id <> $3`,
      [job.exercise_id, job.angle, id]);
    stmts.push([`UPDATE jobs SET review_status = 'pending'
                  WHERE exercise_id = $1 AND angle = $2 AND review_status = 'approved' AND id <> $3`, [job.exercise_id, job.angle, id]]);
  }
  stmts.push([`UPDATE jobs SET ${sets.join(', ')} WHERE id = $1`, values]);
  await transaction(stmts);
  return { job: await getJob(id), demoted_job_id: demoted?.id ?? null };
});

/**
 * Videos to review, with what the reviewer needs next to them.
 * Query: review_status (pending|approved|rejected|all, default pending), model_id, exercise_id, limit.
 */
route('GET', '/review', async ({ query: q }) => {
  const where = [`j.status = 'done'`, 'j.video_url IS NOT NULL'];
  const values = [];
  const add = (sql, v) => { values.push(v); where.push(sql.replace('?', `$${values.length}`)); };
  const rs = q.get('review_status') || 'pending';
  if (rs !== 'all') {
    if (!REVIEW_STATUSES.includes(rs)) throw new HttpError(400, 'Некорректный статус проверки');
    add('j.review_status = ?', rs);
  }
  if (q.get('model_id')) add('j.model_id = ?', q.get('model_id'));
  if (q.get('exercise_id')) add('j.exercise_id = ?', toInt(q.get('exercise_id'), 'exercise_id'));
  values.push(Math.min(Number(q.get('limit')) || 500, 2000));
  const jobs = await query(
    `${JOB_SELECT} WHERE ${where.join(' AND ')} ORDER BY lower(e.name), j.angle, j.id LIMIT $${values.length}`, values);

  const ids = [...new Set(jobs.map((j) => j.exercise_id))];
  const exercises = {};
  const approved = {};
  if (ids.length) {
    for (const e of await query(
      'SELECT id, slug, name, instructions, back_issue_restrictions FROM exercises WHERE id = ANY($1::int[])', [ids])) {
      exercises[e.id] = { id: e.id, slug: e.slug, name: e.name, instructions: e.instructions, safety_notes: safetyNotes(e.back_issue_restrictions) };
    }
    for (const r of await query(
      `SELECT exercise_id, angle, id FROM jobs WHERE review_status = 'approved' AND exercise_id = ANY($1::int[])`, [ids])) {
      approved[`${r.exercise_id}:${r.angle}`] = r.id;
    }
  }
  const counts = await one(`
    SELECT count(*) FILTER (WHERE review_status = 'pending')::int AS pending,
           count(*) FILTER (WHERE review_status = 'approved')::int AS approved,
           count(*) FILTER (WHERE review_status = 'rejected')::int AS rejected
      FROM jobs WHERE status = 'done' AND video_url IS NOT NULL`);
  return { jobs, exercises, approved, counts };
});

// ---------------------------------------------------------------- statistics

const isoOrNull = (s) => {
  if (!s) return null;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw new HttpError(400, 'Некорректная дата');
  return d.toISOString();
};

/** WHERE clause for statistics filters (shared by the aggregate and the facet queries). */
export function statsFilter(q) {
  const where = [];
  const values = [];
  const add = (sql, v) => { values.push(v); where.push(sql.replaceAll('?', `$${values.length}`)); };
  const from = isoOrNull(q.get('from'));
  const to = isoOrNull(q.get('to'));
  if (from) add('j.created_at >= ?', from);
  if (to) add('j.created_at < ?', to);
  if (q.get('preset_id')) add('j.preset_id = ?', toInt(q.get('preset_id'), 'preset_id'));
  if (q.get('resolution')) add(`j.params->>'resolution' = ?`, q.get('resolution'));
  if (q.get('aspect')) add(`j.params->>'aspectRatio' = ?`, q.get('aspect'));
  if (q.get('duration')) add(`(j.params->>'duration')::numeric = ?`, Number(q.get('duration')));
  if (q.get('audio') === '1' || q.get('audio') === '0') add('j.has_audio = ?', q.get('audio') === '1');
  if (q.get('mode')) {
    if (!['i2v', 't2v', 'edit'].includes(q.get('mode'))) throw new HttpError(400, 'Некорректный режим');
    add('j.mode = ?', q.get('mode'));
  }
  return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', values };
}

/**
 * Per-model statistics. Query: from, to (ISO), preset_id, resolution, aspect, duration, audio (1|0), mode.
 * Costs are the estimates the budget uses (providers do not return the actual price).
 */
route('GET', '/stats', async ({ query: q }) => {
  const f = statsFilter(q);
  const models = await query(`
    SELECT j.model_id,
           count(*)::int AS total,
           count(*) FILTER (WHERE j.status = 'done')::int AS done,
           count(*) FILTER (WHERE j.status = 'failed')::int AS failed,
           count(*) FILTER (WHERE j.status = 'canceled')::int AS canceled,
           count(*) FILTER (WHERE j.status NOT IN ('done', 'failed', 'canceled'))::int AS active,
           round(avg(j.gen_time_ms) FILTER (WHERE j.status = 'done'))::int AS avg_gen_time_ms,
           avg(j.est_cost_usd) FILTER (WHERE j.status = 'done')::float AS avg_cost_usd,
           COALESCE(sum(j.est_cost_usd) FILTER (WHERE j.submitted_at IS NOT NULL), 0)::float AS spent_usd,
           count(*) FILTER (WHERE j.review_status = 'approved')::int AS approved,
           count(*) FILTER (WHERE j.review_status = 'rejected')::int AS rejected,
           avg(j.rating)::float AS avg_rating,
           count(j.rating)::int AS rated
      FROM jobs j ${f.sql}
     GROUP BY j.model_id
     ORDER BY j.model_id`, f.values);
  const facets = await one(`
    SELECT COALESCE(array_agg(DISTINCT params->>'resolution') FILTER (WHERE params ? 'resolution'), '{}') AS resolutions,
           COALESCE(array_agg(DISTINCT params->>'aspectRatio') FILTER (WHERE params ? 'aspectRatio'), '{}') AS aspects,
           COALESCE(array_agg(DISTINCT (params->>'duration')::numeric) FILTER (WHERE params ? 'duration'), '{}') AS durations
      FROM jobs`);
  return { models: models.map(withRates), facets: { ...facets, durations: facets.durations.map(Number).sort((a, b) => a - b) } };
});

/** Derived percentages: errors among finished jobs, approved among ready videos. */
export function withRates(r) {
  const finished = r.done + r.failed;
  return {
    ...r,
    error_rate: finished ? r.failed / finished : null,
    approved_rate: r.done ? r.approved / r.done : null,
  };
}

// ---------------------------------------------------------------- export

/** Approved videos (one per exercise × angle) with what the ZIP manifest needs. */
route('GET', '/export/approved', async () => ({
  videos: await query(`
    SELECT j.id, j.exercise_id, e.slug, e.name, j.angle, j.model_id, j.mode, j.video_url, j.params, j.has_audio,
           j.rating, j.finished_at, j.created_at
      FROM jobs j JOIN exercises e ON e.id = j.exercise_id
     WHERE j.review_status = 'approved' AND j.status = 'done' AND j.video_url IS NOT NULL
     ORDER BY lower(e.name), j.angle`),
}));
