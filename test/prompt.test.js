import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPrompt, buildPrompts, renderTemplate, unknownVariables } from '../api/_lib/prompt-builder.js';
import { validateVersion, sameVersion } from '../api/_lib/presets.js';

const exercise = {
  name: 'Back Hyperextension',
  description: 'Spinal extension on a bench.',
  instructions: 'Lower and raise the torso.',
  muscle_groups: ['erector_spinae', 'glutes'],
  back_issue_restrictions: [{ recommendation: 'Keep spine neutral.' }, { recommendation: 'Move slowly.' }],
  refinement: 'Show the hip pad.',
};

test('renderTemplate substitutes known variables and keeps unknown ones', () => {
  assert.equal(renderTemplate('{{name}} / {{ angle }} / {{foo}}', { name: 'A', angle: 'B' }), 'A / B / {{foo}}');
  assert.deepEqual(unknownVariables('{{name}} {{foo}} {{foo}} {{reps}}'), ['foo']);
});

test('buildPrompt: safety notes, muscles, refinements, negative', () => {
  const r = buildPrompt({
    template: '{{name}} | {{muscle_groups}} | {{angle}} | {{duration}}s x{{reps}}\n{{safety_notes}}',
    negative: 'text, logos', exercise, angle: 'side', duration: 6, reps: '2', refinements: [exercise.refinement, '', 'Batch note'],
  });
  assert.match(r.prompt, /^Back Hyperextension \| erector spinae, glutes \| side view/);
  assert.match(r.prompt, /6s x2/);
  assert.match(r.prompt, /- Keep spine neutral\.\n- Move slowly\./);
  assert.match(r.prompt, /Additional requirements:\n- Show the hip pad\.\n- Batch note$/);
  assert.equal(r.negative, 'text, logos');
  assert.ok(r.full.endsWith('Avoid: text, logos.'));
});

test('buildPrompt without restrictions uses a neutral safety line', () => {
  const r = buildPrompt({ template: '{{safety_notes}}', exercise: { ...exercise, back_issue_restrictions: [] } });
  assert.match(r.prompt, /No special restrictions/);
});

test('buildPrompts uses preset defaults', () => {
  const version = { video_template: '{{duration}}', keyframe_template: 'kf {{name}}', negative: '', reps: '1-2', default_params: { duration: 5 } };
  const p = buildPrompts({ version, exercise: { ...exercise, refinement: '' } });
  assert.equal(p.video.prompt, '5');
  assert.equal(p.keyframe.full, 'kf Back Hyperextension');
});

test('validateVersion normalizes params and rejects non-Blob refs', () => {
  const base = { name: 'P', video_template: 'v', keyframe_template: 'k', default_params: { aspectRatio: '2:1', duration: 99, angles: ['side', 'top'] } };
  const { version } = validateVersion(base);
  assert.equal(version.default_params.aspectRatio, '9:16');
  assert.equal(version.default_params.duration, 30);
  assert.deepEqual(version.default_params.angles, ['side']);
  assert.throws(() => validateVersion({ ...base, ref_images: [{ url: 'https://evil.com/a.png' }] }), /Blob/);
  assert.ok(sameVersion(version, validateVersion(base).version));
});
