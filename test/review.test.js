import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exportFileName, manifestEntries, splitParts } from '../public/js/lib/export.js';
import { nextRating } from '../public/js/lib/review-ui.js';
import { matchesParams } from '../public/js/views/compare.js';
import { bestRows } from '../public/js/views/stats.js';

process.env.DATABASE_URL ||= 'postgres://test@localhost/test'; // module import only, no queries
const { parseReview, statsFilter, withRates } = await import('../api/_lib/routes/review.js');

test('review input: status, rating 1–5 (0/null clears), notes', () => {
  assert.deepEqual(parseReview({ review_status: 'approved', rating: 4 }), { review_status: 'approved', rating: 4 });
  assert.deepEqual(parseReview({ rating: 0 }), { rating: null });
  assert.deepEqual(parseReview({ rating: null, review_notes: 'ok' }), { rating: null, review_notes: 'ok' });
  assert.throws(() => parseReview({ review_status: 'maybe' }), /статус/);
  assert.throws(() => parseReview({ rating: 6 }), /от 1 до 5/);
  assert.throws(() => parseReview({ rating: 2.5 }), /от 1 до 5/);
  assert.deepEqual(parseReview({}), {});
});

test('rating click: same star again clears', () => {
  assert.equal(nextRating(null, 3), 3);
  assert.equal(nextRating(3, 3), null);
  assert.equal(nextRating(3, 5), 5);
});

test('export: {slug}_{angle}.mp4 and manifest fields', () => {
  const v = { id: 1, slug: 'squat-jump', name: 'Squat jump', angle: 'side', model_id: 'kling/v4/flash', finished_at: '2026-12-01T10:00:00Z', params: { duration: 5, resolution: '720p', aspectRatio: '9:16' }, has_audio: false, rating: 5 };
  assert.equal(exportFileName(v), 'squat-jump_side.mp4');
  const [m] = manifestEntries([v], [{ id: 'kling/v4/flash', label: 'Kling' }]);
  assert.deepEqual(m, {
    slug: 'squat-jump', name: 'Squat jump', angle: 'side', file: 'squat-jump_side.mp4', model: 'kling/v4/flash', model_label: 'Kling',
    date: '2026-12-01T10:00:00Z', duration: 5, resolution: '720p', aspect_ratio: '9:16', has_audio: false, rating: 5,
  });
});

test('export: big archives are split into parts', () => {
  const f = (n) => ({ data: { length: n } });
  assert.deepEqual(splitParts([f(4), f(4), f(4)], 10).map((p) => p.length), [2, 1]);
  assert.deepEqual(splitParts([f(20), f(1)], 10).map((p) => p.length), [1, 1]);
  assert.deepEqual(splitParts([], 10), []);
});

test('compare filters: duration, resolution, aspect, audio', () => {
  const j = { params: { duration: 5, resolution: '720p', aspectRatio: '9:16' }, has_audio: true };
  assert.ok(matchesParams(j, {}));
  assert.ok(matchesParams(j, { duration: '5', resolution: '720p', aspect: '9:16', audio: '1' }));
  assert.ok(!matchesParams(j, { audio: '0' }));
  assert.ok(!matchesParams(j, { duration: '8' }));
  assert.ok(!matchesParams(j, { aspect: '16:9' }));
});

test('stats: filters become parameterized SQL', () => {
  const q = new URLSearchParams({ from: '2026-11-01T00:00:00Z', preset_id: '2', resolution: '720p', aspect: '9:16', duration: '5', audio: '0', mode: 'edit' });
  const f = statsFilter(q);
  assert.equal(f.values.length, 7);
  assert.match(f.sql, /^WHERE j\.created_at >= \$1 AND j\.preset_id = \$2/);
  assert.ok(f.sql.includes(`(j.params->>'duration')::numeric = $5`));
  assert.ok(f.sql.includes('j.has_audio = $6'));
  assert.deepEqual(statsFilter(new URLSearchParams()), { sql: '', values: [] });
  assert.throws(() => statsFilter(new URLSearchParams({ from: 'yesterday' })), /дата/);
  assert.throws(() => statsFilter(new URLSearchParams({ mode: 'x' })), /режим/);
});

test('stats: rates and best model per metric', () => {
  const a = withRates({ model_id: 'a', done: 8, failed: 2, approved: 2, avg_gen_time_ms: 60000, avg_cost_usd: 0.5, avg_rating: 4 });
  const b = withRates({ model_id: 'b', done: 0, failed: 0, approved: 0, avg_gen_time_ms: null, avg_cost_usd: null, avg_rating: null });
  const c = withRates({ model_id: 'c', done: 4, failed: 0, approved: 2, avg_gen_time_ms: 90000, avg_cost_usd: 0.4, avg_rating: 3.5 });
  assert.equal(a.error_rate, 0.2);
  assert.equal(a.approved_rate, 0.25);
  assert.equal(b.error_rate, null);
  const best = bestRows([a, b, c]);
  assert.deepEqual(best, { error_rate: 2, avg_gen_time_ms: 0, avg_cost_usd: 2, approved_rate: 2, avg_rating: 0 });
  assert.equal(bestRows([a]).avg_rating, -1);
});
