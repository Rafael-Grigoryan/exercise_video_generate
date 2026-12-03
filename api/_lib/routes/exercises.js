import { route } from '../router.js';
import { HttpError, toInt } from '../http.js';
import { isUniqueViolation, one, query, transaction } from '../db.js';
import { deleteFiles } from '../blob.js';
import { SLUG_RE, diffExercise, parseImport, validateExercise } from '../importer.js';

const LIST_SQL = `
  SELECT e.id, e.slug, e.name, e.description, e.muscle_groups,
         jsonb_array_length(e.back_issue_restrictions)::int AS restrictions_count,
         e.updated_at,
         (SELECT count(*)::int FROM exercise_images i WHERE i.exercise_id = e.id) AS images_count,
         (SELECT i.url FROM exercise_images i WHERE i.exercise_id = e.id ORDER BY i.sort, i.id LIMIT 1) AS thumb_url,
         (SELECT count(*)::int FROM jobs j WHERE j.exercise_id = e.id AND j.status = 'done') AS videos_count,
         (SELECT count(*)::int FROM jobs j WHERE j.exercise_id = e.id AND j.review_status = 'approved') AS approved_count
    FROM exercises e
   ORDER BY lower(e.name)`;

route('GET', '/exercises', async () => ({ exercises: await query(LIST_SQL) }));

route('GET', '/exercises/:id', async ({ params }) => {
  const id = toInt(params.id);
  const exercise = await one('SELECT * FROM exercises WHERE id = $1', [id]);
  if (!exercise) throw new HttpError(404, 'Упражнение не найдено');
  const images = await query('SELECT * FROM exercise_images WHERE exercise_id = $1 ORDER BY sort, id', [id]);
  return { exercise, images };
});

route('PATCH', '/exercises/:id', async ({ params, body }) => {
  const id = toInt(params.id);
  const input = await body();
  const existing = await one('SELECT * FROM exercises WHERE id = $1', [id]);
  if (!existing) throw new HttpError(404, 'Упражнение не найдено');

  const { data, errors } = validateExercise(input, { requireAll: false });
  if (errors.length) throw new HttpError(400, `Ошибки: ${errors.join('; ')}`, errors);

  const sets = [];
  const values = [];
  const add = (col, val) => { values.push(val); sets.push(`${col} = $${values.length}`); };
  for (const f of ['name', 'description', 'instructions']) if (f in data) add(f, data[f]);
  if ('muscle_groups' in data) add('muscle_groups', data.muscle_groups);
  if ('back_issue_restrictions' in data) add('back_issue_restrictions', JSON.stringify(data.back_issue_restrictions));
  if ('refinement' in input) add('refinement', String(input.refinement ?? '').trim());
  if ('slug' in input) {
    const slug = String(input.slug).trim();
    if (!SLUG_RE.test(slug)) throw new HttpError(400, 'Slug: только латиница, цифры и дефисы (kebab-case)');
    add('slug', slug);
  }
  // Keep raw_json in sync with manual edits of known fields, so exports stay consistent.
  const rawPatch = {};
  for (const f of ['name', 'description', 'instructions', 'muscle_groups', 'back_issue_restrictions']) {
    if (f in data) rawPatch[f] = data[f];
  }
  if (Object.keys(rawPatch).length) add('raw_json', JSON.stringify({ ...existing.raw_json, ...rawPatch }));
  if (!sets.length) return { exercise: existing };

  values.push(id);
  try {
    const exercise = await one(
      `UPDATE exercises SET ${sets.join(', ')}, updated_at = now() WHERE id = $${values.length} RETURNING *`,
      values,
    );
    return { exercise };
  } catch (e) {
    if (isUniqueViolation(e)) throw new HttpError(409, 'Такой slug уже занят другим упражнением');
    throw e;
  }
});

async function deleteExercises(ids) {
  const images = await query('SELECT url FROM exercise_images WHERE exercise_id = ANY($1::int[])', [ids]);
  await transaction([
    ['DELETE FROM exercise_images WHERE exercise_id = ANY($1::int[])', [ids]],
    ['DELETE FROM exercises WHERE id = ANY($1::int[])', [ids]],
  ]);
  await deleteFiles(images.map((i) => i.url));
}

route('DELETE', '/exercises/:id', async ({ params }) => {
  await deleteExercises([toInt(params.id)]);
  return { ok: true };
});

route('POST', '/exercises/bulk-delete', async ({ body }) => {
  const { ids } = await body();
  if (!Array.isArray(ids) || !ids.length) throw new HttpError(400, 'Не выбраны упражнения');
  await deleteExercises(ids.map((x) => toInt(x)));
  return { ok: true, deleted: ids.length };
});

/**
 * Import. Body: { payload: <object|array>, dryRun: boolean }.
 * dryRun returns a per-item report (new / updated with diff / unchanged / error) without writing.
 * Commit writes only valid items; invalid ones are reported as skipped.
 */
route('POST', '/exercises/import', async ({ body }) => {
  const { payload, dryRun = true } = await body();
  if (payload == null || (typeof payload !== 'object')) throw new HttpError(400, 'Файл должен содержать объект или массив упражнений');
  if (Array.isArray(payload) && !payload.length) throw new HttpError(400, 'Массив упражнений пуст');

  const items = parseImport(payload);
  const valid = items.filter((it) => it.data);
  const existingRows = valid.length
    ? await query('SELECT * FROM exercises WHERE slug = ANY($1::text[])', [valid.map((it) => it.slug)])
    : [];
  const bySlug = new Map(existingRows.map((r) => [r.slug, r]));

  const report = items.map((it) => {
    const base = { index: it.index, label: it.label, slug: it.slug, errors: it.errors, warnings: it.warnings };
    if (!it.data) return { ...base, status: 'error' };
    const ex = bySlug.get(it.slug);
    if (!ex) return { ...base, status: 'new' };
    const changes = diffExercise(ex, it.data, it.raw);
    return { ...base, status: changes.length ? 'updated' : 'unchanged', id: ex.id, changes };
  });

  if (!dryRun) {
    const toWrite = valid.filter((it) => report[it.index - 1].status !== 'unchanged');
    const results = await transaction(toWrite.map((it) => [
      `INSERT INTO exercises (slug, name, description, instructions, muscle_groups, back_issue_restrictions, raw_json)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (slug) DO UPDATE SET
         name = EXCLUDED.name, description = EXCLUDED.description, instructions = EXCLUDED.instructions,
         muscle_groups = EXCLUDED.muscle_groups, back_issue_restrictions = EXCLUDED.back_issue_restrictions,
         raw_json = EXCLUDED.raw_json, updated_at = now()
       RETURNING id, slug`,
      [it.slug, it.data.name, it.data.description, it.data.instructions, it.data.muscle_groups,
        JSON.stringify(it.data.back_issue_restrictions), JSON.stringify(it.raw)],
    ]));
    const ids = new Map(results.map((rows) => [rows[0].slug, rows[0].id]));
    for (const r of report) if (r.status !== 'error' && ids.has(r.slug)) r.id = ids.get(r.slug);
  }

  const known = await query('SELECT id, slug, name FROM exercises ORDER BY slug');
  const summary = { new: 0, updated: 0, unchanged: 0, error: 0 };
  for (const r of report) summary[r.status]++;
  return { dryRun: Boolean(dryRun), summary, items: report, known };
});
