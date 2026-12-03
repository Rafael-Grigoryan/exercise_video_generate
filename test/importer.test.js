import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffExercise, humanizeMuscle, parseImport, safetyNotes, slugify } from '../api/_lib/importer.js';
import { matchSlug } from '../public/js/lib/match.js';

const sample = {
  name: 'Back Hyperextension',
  description: 'A controlled spinal extension exercise.',
  instructions: 'Position your hips on the pad.',
  muscle_groups: ['erector_spinae', 'glutes', 'hamstrings'],
  back_issue_restrictions: [{ issue_type: 'l5_s1', restriction_level: 'medium', recommendation: 'Keep spine neutral.' }],
};

test('slugify', () => {
  assert.equal(slugify('Back Hyperextension'), 'back-hyperextension');
  assert.equal(slugify('  Push-Up (Wide) '), 'push-up-wide');
  assert.equal(slugify('Café Squat & Press'), 'cafe-squat-and-press');
  assert.equal(slugify('Приседания'), '');
});

test('humanizeMuscle', () => assert.equal(humanizeMuscle('erector_spinae'), 'erector spinae'));

test('parseImport: single object and array, required fields, duplicates', () => {
  const [one] = parseImport(sample);
  assert.equal(one.slug, 'back-hyperextension');
  assert.deepEqual(one.errors, []);
  assert.equal(one.data.muscle_groups.length, 3);

  const items = parseImport([
    { name: 'A', description: 'd', instructions: 'i' },
    { name: 'B', description: '', instructions: 'i', back_issue_restrictions: [{ issue_type: 'x' }] },
    { name: 'a', description: 'd', instructions: 'i' },
    'nope',
  ]);
  assert.deepEqual(items[0].errors, []);
  assert.deepEqual(items[0].data.back_issue_restrictions, []);
  assert.match(items[1].errors.join(), /description/);
  assert.match(items[1].errors.join(), /recommendation/);
  assert.match(items[2].errors.join(), /дублирует упражнение #1/);
  assert.match(items[3].errors.join(), /объект/);
});

test('diffExercise reports changed known and extra fields', () => {
  const existing = { ...sample, raw_json: { ...sample, equipment: 'bench' } };
  const incoming = { ...sample, equipment: 'roman chair', description: 'New text.' };
  const [item] = parseImport(incoming);
  const changes = diffExercise(existing, item.data, incoming);
  assert.deepEqual(changes.map((c) => c.field).sort(), ['description', 'equipment']);
  assert.deepEqual(diffExercise(existing, parseImport(existing.raw_json)[0].data, existing.raw_json), []);
});

test('safetyNotes', () => assert.deepEqual(safetyNotes(sample.back_issue_restrictions), ['Keep spine neutral.']));

test('matchSlug picks the longest slug prefix', () => {
  const slugs = ['squat', 'squat-jump', 'back-hyperextension'];
  assert.equal(matchSlug('back-hyperextension.jpg', slugs), 'back-hyperextension');
  assert.equal(matchSlug('back-hyperextension-2.png', slugs), 'back-hyperextension');
  assert.equal(matchSlug('Back_Hyperextension 3.webp', slugs), 'back-hyperextension');
  assert.equal(matchSlug('squat-jump-1.jpg', slugs), 'squat-jump');
  assert.equal(matchSlug('squat-2.jpg', slugs), 'squat');
  assert.equal(matchSlug('squats.jpg', slugs), null);
  assert.equal(matchSlug('lunge.jpg', slugs), null);
});
