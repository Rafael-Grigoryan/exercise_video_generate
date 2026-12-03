import { route } from '../router.js';
import { HttpError, toInt } from '../http.js';
import { one, query, transaction } from '../db.js';
import { defaultPresetId, getPresetVersion, listPresets, sameVersion, validateVersion } from '../presets.js';
import { buildPrompts } from '../prompt-builder.js';
import { VARIABLES } from '../prompt-builder.js';

route('GET', '/presets', async () => ({ presets: await listPresets(), variables: VARIABLES }));

route('GET', '/presets/:id', async ({ params, query: q }) => {
  const id = toInt(params.id);
  const version = q.get('version') ? toInt(q.get('version'), 'version') : null;
  const v = await getPresetVersion(id, version);
  const versions = await query(
    'SELECT version, name, created_at FROM style_preset_versions WHERE preset_id = $1 ORDER BY version DESC', [id]);
  const usage = await one(
    `SELECT (SELECT count(*)::int FROM jobs WHERE preset_id = $1) AS jobs,
            (SELECT count(*)::int FROM keyframes WHERE preset_id = $1) AS keyframes`, [id]);
  return { preset: { ...v, is_default: id === (await defaultPresetId()) }, versions, usage };
});

route('POST', '/presets', async ({ body }) => {
  const { version, warnings } = validateVersion(await body());
  const preset = await one('INSERT INTO style_presets (name) VALUES ($1) RETURNING *', [version.name]);
  await insertVersion(preset.id, 1, version);
  return { id: preset.id, version: 1, warnings };
});

async function insertVersion(presetId, n, v) {
  await one(
    `INSERT INTO style_preset_versions (preset_id, version, name, video_template, keyframe_template, negative, reps, ref_images, default_params)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [presetId, n, v.name, v.video_template, v.keyframe_template, v.negative, v.reps,
      JSON.stringify(v.ref_images), JSON.stringify(v.default_params)],
  );
}

// Save = new version (only if something changed). Old jobs keep pointing to their version.
route('PUT', '/presets/:id', async ({ params, body }) => {
  const id = toInt(params.id);
  const current = await getPresetVersion(id);
  const { version, warnings } = validateVersion(await body());
  if (sameVersion(current, version)) return { id, version: current.version, unchanged: true, warnings };
  const next = current.current_version + 1;
  await transaction([
    [`INSERT INTO style_preset_versions (preset_id, version, name, video_template, keyframe_template, negative, reps, ref_images, default_params)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [id, next, version.name, version.video_template, version.keyframe_template, version.negative, version.reps,
      JSON.stringify(version.ref_images), JSON.stringify(version.default_params)]],
    ['UPDATE style_presets SET current_version = $2, name = $3, updated_at = now() WHERE id = $1', [id, next, version.name]],
  ]);
  return { id, version: next, warnings };
});

route('POST', '/presets/:id/default', async ({ params }) => {
  const id = toInt(params.id);
  if (!(await one('SELECT id FROM style_presets WHERE id = $1 AND NOT archived', [id]))) throw new HttpError(404, 'Пресет не найден');
  await one(
    `INSERT INTO settings (key, value) VALUES ('default_preset_id', $1::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now() RETURNING key`, [JSON.stringify(id)]);
  return { ok: true };
});

route('POST', '/presets/:id/archive', async ({ params, body }) => {
  const id = toInt(params.id);
  const { archived = true } = await body();
  if (archived && id === (await defaultPresetId())) throw new HttpError(400, 'Нельзя архивировать пресет по умолчанию');
  await one('UPDATE style_presets SET archived = $2, updated_at = now() WHERE id = $1 RETURNING id', [id, Boolean(archived)]);
  return { ok: true };
});

/**
 * Final prompt preview for any exercise.
 * Body: { exercise_id, preset_id?, version?, angle?, duration?, refinement?, draft? } — draft = unsaved preset fields.
 */
route('POST', '/prompt/preview', async ({ body }) => {
  const input = await body();
  const exercise = await one('SELECT * FROM exercises WHERE id = $1', [toInt(input.exercise_id, 'exercise_id')]);
  if (!exercise) throw new HttpError(404, 'Упражнение не найдено');
  let version = await getPresetVersion(input.preset_id ? toInt(input.preset_id) : null, input.version ? toInt(input.version) : null);
  if (input.draft) version = { ...version, ...input.draft, default_params: { ...version.default_params, ...(input.draft.default_params || {}) } };
  const prompts = buildPrompts({
    version, exercise, angle: input.angle || 'front', duration: input.duration, refinement: input.refinement || '',
  });
  return { preset_id: version.preset_id, version: version.version, ...prompts };
});
