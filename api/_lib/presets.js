// Style presets with versioning: every save creates a new immutable version row.
import { HttpError } from './http.js';
import { one, query } from './db.js';
import { ASPECT_RATIOS, RESOLUTIONS, ANGLES } from '../../models.config.js';
import { stableStringify } from './importer.js';
import { unknownVariables } from './prompt-builder.js';

export const VERSION_FIELDS = ['name', 'video_template', 'keyframe_template', 'negative', 'reps', 'ref_images', 'default_params'];
const ROLES = ['trainer', 'gym', 'other'];

export async function defaultPresetId() {
  const row = await one(`SELECT value FROM settings WHERE key = 'default_preset_id'`);
  const id = row ? Number(row.value) : null;
  if (id && (await one('SELECT id FROM style_presets WHERE id = $1 AND NOT archived', [id]))) return id;
  return (await one('SELECT id FROM style_presets WHERE NOT archived ORDER BY id LIMIT 1'))?.id ?? null;
}

/** Loads a preset version (current if version omitted). */
export async function getPresetVersion(presetId, version) {
  const id = presetId ?? (await defaultPresetId());
  if (!id) throw new HttpError(400, 'Нет ни одного стилевого пресета');
  const row = await one(
    `SELECT v.*, p.current_version, p.archived FROM style_preset_versions v
       JOIN style_presets p ON p.id = v.preset_id
      WHERE v.preset_id = $1 AND v.version = COALESCE($2, p.current_version)`,
    [id, version ?? null],
  );
  if (!row) throw new HttpError(404, 'Пресет или его версия не найдены');
  return row;
}

export function validateVersion(input) {
  const errors = [];
  const v = {};
  v.name = String(input.name ?? '').trim();
  if (!v.name) errors.push('нужно название');
  for (const f of ['video_template', 'keyframe_template']) {
    v[f] = String(input[f] ?? '').trim();
    if (!v[f]) errors.push(`шаблон "${f}" пуст`);
  }
  v.negative = String(input.negative ?? '').trim();
  v.reps = String(input.reps ?? '1-2').trim() || '1-2';

  const refs = Array.isArray(input.ref_images) ? input.ref_images : [];
  v.ref_images = refs.map((r) => ({
    url: String(r?.url || ''),
    role: ROLES.includes(r?.role) ? r.role : 'other',
    label: String(r?.label || '').trim(),
  }));
  if (v.ref_images.some((r) => !/^https:\/\/[^/]+\.public\.blob\.vercel-storage\.com\//.test(r.url))) {
    errors.push('референсы должны быть загружены в Blob');
  }

  const p = input.default_params || {};
  v.default_params = {
    aspectRatio: ASPECT_RATIOS.includes(p.aspectRatio) ? p.aspectRatio : '9:16',
    resolution: RESOLUTIONS.includes(p.resolution) ? p.resolution : '720p',
    duration: Math.min(Math.max(Number(p.duration) || 5, 1), 30),
    audio: Boolean(p.audio),
    angles: (Array.isArray(p.angles) ? p.angles : ['front']).filter((a) => ANGLES.includes(a)),
  };
  if (!v.default_params.angles.length) v.default_params.angles = ['front'];
  if (errors.length) throw new HttpError(400, `Пресет: ${errors.join('; ')}`, errors);

  const warnings = [...unknownVariables(v.video_template), ...unknownVariables(v.keyframe_template)]
    .map((x) => `неизвестная переменная {{${x}}} останется как есть`);
  return { version: v, warnings: [...new Set(warnings)] };
}

export const sameVersion = (a, b) =>
  VERSION_FIELDS.every((f) => stableStringify(a[f]) === stableStringify(b[f]));

export async function listPresets() {
  const def = await defaultPresetId();
  const rows = await query(
    `SELECT p.id, p.archived, p.current_version, p.updated_at, v.name, v.default_params, v.ref_images, v.reps
       FROM style_presets p JOIN style_preset_versions v ON v.preset_id = p.id AND v.version = p.current_version
      ORDER BY p.archived, p.id`,
  );
  return rows.map((r) => ({ ...r, is_default: r.id === def }));
}
