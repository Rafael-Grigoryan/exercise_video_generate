// Edits: "Поправить" on a finished video creates a new job with parent_job_id (mode 'edit').
// - native: models with conversational editing (Gemini Omni: previous_interaction_id) change only what was asked;
// - regenerate: everyone else — a new generation from the same keyframe with the original prompt plus all
//   corrections so far ("Corrections to the previous version").
import { route } from '../router.js';
import { HttpError, toInt } from '../http.js';
import { one } from '../db.js';
import { assertBudget } from '../spend.js';
import { getPresetVersion } from '../presets.js';
import { CORRECTIONS_HEADER, buildPrompts } from '../prompt-builder.js';
import { getJob } from '../jobs.js';
import { estimateVideoCost, resolveParams } from '../../../public/js/shared/params.js';
import { getVideoModel } from '../../../models.config.js';

const NATIVE_RETENTION_DAYS = 55; // Interactions API, paid tier (free tier: 1 day)

export const baseModeOf = (job) => (job.mode === 'edit' ? job.provider_meta?.edit?.baseMode || 'i2v' : job.mode);

/** Why a native edit is impossible for this source video, or null if it is possible. */
export function nativeEditBlocker(parent, model) {
  const c = model.capabilities;
  if (!c.supportsNativeEdit) return `${model.label} не умеет править готовое видео`;
  if (!parent.provider_meta?.interactionId) return 'у исходного видео нет сохранённого interaction';
  if (parent.params.duration > (c.maxEditDurationS ?? 15)) return `нативная правка только для видео до ${c.maxEditDurationS} с`;
  const ageDays = (Date.now() - new Date(parent.finished_at || parent.created_at).getTime()) / 86_400_000;
  if (ageDays > NATIVE_RETENTION_DAYS) return `interaction хранится ${NATIVE_RETENTION_DAYS} дней — исходное видео старше`;
  return null;
}

async function regeneratePrompt(parent, model, { duration, corrections }) {
  const caps = model.capabilities;
  const exercise = await one('SELECT * FROM exercises WHERE id = $1', [parent.exercise_id]);
  const version = parent.preset_id ? await getPresetVersion(parent.preset_id, parent.preset_version).catch(() => null) : null;
  if (version && exercise) {
    const p = buildPrompts({ version, exercise, angle: parent.angle, duration, refinement: parent.refinement || '', corrections }).video;
    return caps.supportsNegativePrompt ? { prompt: p.prompt, negative: p.negative } : { prompt: p.full, negative: '' };
  }
  // preset version gone: previous prompt without its corrections block + all corrections
  const base = String(parent.provider_meta?.edit?.basePrompt || parent.final_prompt).split(`\n\n${CORRECTIONS_HEADER}`)[0];
  return { prompt: `${base}\n\n${CORRECTIONS_HEADER}\n${corrections.map((c) => `- ${c}`).join('\n')}`, negative: '' };
}

const nativePrompt = (instruction) => {
  const t = instruction.trim().replace(/[.\s]+$/, '');
  return /keep everything else/i.test(t) ? `${t}.` : `${t}. Keep everything else the same.`;
};

/**
 * Plans an edit of `parent`.
 * body: { instruction, strategy?: 'auto'|'native'|'regenerate', params?: {resolution, duration, audio, loop} }
 */
export async function planEdit(parent, body) {
  const instruction = String(body.instruction || '').trim();
  if (!instruction) throw new HttpError(400, 'Опишите, что поправить');
  if (instruction.length > 2000) throw new HttpError(400, 'Слишком длинная правка (до 2000 символов)');
  if (parent.status !== 'done' || !parent.video_url) throw new HttpError(409, 'Править можно только готовое видео');
  const model = getVideoModel(parent.model_id);
  if (!model) throw new HttpError(400, `Модель ${parent.model_id} больше не в реестре`);
  const caps = model.capabilities;
  const baseMode = baseModeOf(parent);
  const history = [...(parent.provider_meta?.edit?.history || []), instruction];

  const blocker = nativeEditBlocker(parent, model);
  const want = body.strategy || 'auto';
  if (want === 'native' && blocker) throw new HttpError(400, `Нативная правка недоступна: ${blocker}`);
  const strategy = want === 'regenerate' || blocker ? 'regenerate' : 'native';

  // Fallback prompt is prepared for native edits too: used if the source interaction has expired.
  const reqParams = {
    aspectRatio: parent.params.aspectRatio,
    resolution: body.params?.resolution ?? parent.params.resolution,
    duration: body.params?.duration ?? parent.params.duration,
    audio: body.params?.audio ?? parent.params.audio,
    loop: body.params?.loop ?? Boolean(parent.params.lastFrame),
  };
  let params;
  let adjustments = [];
  let cost;
  if (strategy === 'native') {
    params = { ...parent.params, lastFrame: false };
    const inPrice = caps.editInputPricePerSecondUsd?.[params.resolution] ?? 0;
    cost = estimateVideoCost(caps, params) + inPrice * params.duration;
  } else {
    const r = resolveParams(reqParams, caps, { withKeyframe: baseMode === 'i2v' });
    // image-to-video keeps the keyframe, so the aspect ratio stays the source's
    params = { ...r.params, aspectRatio: baseMode === 'i2v' ? parent.params.aspectRatio : r.params.aspectRatio, lastFrame: r.useLastFrame, seed: null };
    adjustments = r.adjustments.filter((a) => a.field !== 'aspectRatio');
    cost = estimateVideoCost(caps, params);
  }
  const regen = await regeneratePrompt(parent, model, { duration: strategy === 'native' ? parent.params.duration : params.duration, corrections: history });
  if (baseMode === 'i2v' && !parent.keyframe_url) throw new HttpError(409, 'У исходного видео нет ключевого кадра');

  return {
    model, strategy, baseMode, instruction, history, params, adjustments,
    nativeAvailable: !blocker, nativeBlocker: blocker,
    prompt: strategy === 'native' ? nativePrompt(instruction) : regen.prompt,
    regeneratePrompt: regen.prompt,
    negative: regen.negative,
    est_cost_usd: cost,
    hasAudio: strategy === 'native' ? Boolean(parent.has_audio) : params.audio,
  };
}

route('POST', '/jobs/:id/edit', async ({ params: p, body: readBody }) => {
  const parent = await getJob(toInt(p.id));
  const body = (await readBody()) || {};
  const plan = await planEdit(parent, body);
  const summary = {
    strategy: plan.strategy, native_available: plan.nativeAvailable, native_blocker: plan.nativeBlocker,
    params: plan.params, adjustments: plan.adjustments, est_cost_usd: plan.est_cost_usd, prompt: plan.prompt,
  };
  if (body.dry_run) return summary;
  await assertBudget(plan.est_cost_usd);
  const meta = {
    ...(plan.negative ? { negative: plan.negative } : {}),
    edit: {
      strategy: plan.strategy, instruction: plan.instruction, history: plan.history, baseMode: plan.baseMode,
      regeneratePrompt: plan.regeneratePrompt,
      ...(plan.strategy === 'native' ? { parentInteractionId: parent.provider_meta.interactionId } : {}),
    },
  };
  const row = await one(
    `INSERT INTO jobs (exercise_id, angle, keyframe_id, model_id, provider, mode, parent_job_id, preset_id, preset_version,
                       final_prompt, refinement, keyframe_url, params, has_audio, status, est_cost_usd, provider_meta)
     VALUES ($1, $2, $3, $4, $5, 'edit', $6, $7, $8, $9, $10, $11, $12, $13, 'queued', $14, $15) RETURNING id`,
    [parent.exercise_id, parent.angle, parent.keyframe_id, parent.model_id, plan.model.adapter, parent.id, parent.preset_id,
      parent.preset_version, plan.prompt, parent.refinement, parent.keyframe_url, JSON.stringify(plan.params), plan.hasAudio,
      plan.est_cost_usd, JSON.stringify(meta)]);
  return { ...summary, job: await getJob(row.id) };
});
