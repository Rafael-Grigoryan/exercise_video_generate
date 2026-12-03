import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTrees, treeSize } from '../public/js/lib/version-tree.js';
import { buildPrompt, CORRECTIONS_HEADER } from '../api/_lib/prompt-builder.js';
import { getVideoModel } from '../models.config.js';

process.env.DATABASE_URL ||= 'postgres://test@localhost/test'; // module import only, no queries
const { baseModeOf, nativeEditBlocker } = await import('../api/_lib/routes/edits.js');

const omni = getVideoModel('gemini-omni-1.2-flash');
const kling = getVideoModel('kling/v4/flash');
const done = (over = {}) => ({
  id: 1, mode: 'i2v', status: 'done', params: { duration: 5 }, finished_at: new Date().toISOString(),
  provider_meta: { interactionId: 'v1_abc' }, ...over,
});

test('native edit: only for models with conversational editing and a stored interaction', () => {
  assert.equal(nativeEditBlocker(done(), omni), null);
  assert.match(nativeEditBlocker(done(), kling), /не умеет править/);
  assert.match(nativeEditBlocker(done({ provider_meta: {} }), omni), /interaction/);
  assert.match(nativeEditBlocker(done({ params: { duration: 16 } }), omni), /до 15 с/);
  const old = new Date(Date.now() - 60 * 86_400_000).toISOString();
  assert.match(nativeEditBlocker(done({ finished_at: old }), omni), /55 дней/);
});

test('edit of an edit keeps the original generation mode', () => {
  assert.equal(baseModeOf({ mode: 'i2v' }), 'i2v');
  assert.equal(baseModeOf({ mode: 'edit', provider_meta: { edit: { baseMode: 't2v' } } }), 't2v');
});

test('corrections go into their own block, before the negatives', () => {
  const p = buildPrompt({ template: 'Do {{name}}', negative: 'blur', exercise: { name: 'Squat', muscle_groups: [] }, corrections: ['slower', 'knees behind toes'] });
  assert.ok(p.full.includes(`${CORRECTIONS_HEADER}\n- slower\n- knees behind toes`));
  assert.ok(p.full.indexOf(CORRECTIONS_HEADER) < p.full.indexOf('Avoid: blur'));
});

test('version tree: original → edits, branches, depth', () => {
  const jobs = [
    { id: 10, parent_job_id: null }, { id: 11, parent_job_id: 10 }, { id: 12, parent_job_id: 11 },
    { id: 13, parent_job_id: 10 }, { id: 20, parent_job_id: null }, { id: 30, parent_job_id: 999 }, // parent not loaded → root
  ];
  const roots = buildTrees(jobs);
  assert.deepEqual(roots.map((r) => r.id), [30, 20, 10]);
  const t = roots.find((r) => r.id === 10);
  assert.deepEqual(t.children.map((c) => c.id), [11, 13]);
  assert.equal(t.children[0].children[0].depth, 2);
  assert.equal(treeSize(t), 4);
});
