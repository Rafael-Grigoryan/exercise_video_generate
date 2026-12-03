// Final prompt = style preset template + exercise data + optional refinements.
import { humanizeMuscle, safetyNotes } from './importer.js';

export const VARIABLES = ['name', 'description', 'instructions', 'muscle_groups', 'safety_notes', 'angle', 'duration', 'reps'];

const ANGLE_TEXT = {
  front: 'front view, camera facing the athlete directly',
  side: 'side view, camera at 90 degrees to the athlete (profile)',
};

export function exerciseVariables(exercise, { angle = 'front', duration = 5, reps = '1-2' } = {}) {
  const notes = safetyNotes(exercise.back_issue_restrictions);
  return {
    name: exercise.name,
    description: exercise.description,
    instructions: exercise.instructions,
    muscle_groups: (exercise.muscle_groups || []).map(humanizeMuscle).join(', ') || 'not specified',
    safety_notes: notes.length
      ? notes.map((n) => `- ${n}`).join('\n')
      : '- No special restrictions; keep standard safe, controlled technique.',
    angle: ANGLE_TEXT[angle] || angle,
    duration: String(duration),
    reps: String(reps || '1-2'),
  };
}

export function renderTemplate(template, vars) {
  return String(template).replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (m, k) => (k in vars ? vars[k] : m));
}

export function unknownVariables(template) {
  const found = [...String(template).matchAll(/\{\{\s*([a-z_]+)\s*\}\}/gi)].map((m) => m[1]);
  return [...new Set(found.filter((v) => !VARIABLES.includes(v)))];
}

/**
 * @returns {{ prompt: string, negative: string, full: string }}
 *   prompt — without negative constraints (for models with a native negative-prompt field);
 *   full — prompt + "Avoid: …" (for models without one).
 */
export function buildPrompt({ template, negative = '', exercise, angle, duration, reps, refinements = [], corrections = [] }) {
  let prompt = renderTemplate(template, exerciseVariables(exercise, { angle, duration, reps })).trim();
  const extra = refinements.map((s) => String(s || '').trim()).filter(Boolean);
  if (extra.length) prompt += `\n\nAdditional requirements:\n${extra.map((e) => `- ${e}`).join('\n')}`;
  const fixes = corrections.map((s) => String(s || '').trim()).filter(Boolean);
  if (fixes.length) prompt += `\n\n${CORRECTIONS_HEADER}\n${fixes.map((e) => `- ${e}`).join('\n')}`;
  const neg = String(negative || '').trim();
  return { prompt, negative: neg, full: neg ? `${prompt}\n\nAvoid: ${neg}.` : prompt };
}

/** Builds both prompts for an exercise from a preset version row. */
export const CORRECTIONS_HEADER = 'Corrections to the previous version (these take priority; keep everything else the same):';

export function buildPrompts({ version, exercise, angle = 'front', duration, refinement = '', corrections = [] }) {
  const d = duration ?? version.default_params?.duration ?? 5;
  const common = { negative: version.negative, exercise, angle, duration: d, reps: version.reps, refinements: [exercise.refinement, refinement], corrections };
  return {
    keyframe: buildPrompt({ ...common, template: version.keyframe_template }),
    video: buildPrompt({ ...common, template: version.video_template }),
  };
}
