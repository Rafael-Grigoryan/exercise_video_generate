import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateVideoCost, resolveParams } from '../public/js/shared/params.js';
import { videoModels } from '../models.config.js';

const omni = videoModels.find((m) => m.id === 'gemini-omni-1.2-flash').capabilities;

test('supported params pass through unchanged', () => {
  const r = resolveParams({ aspectRatio: '9:16', resolution: '720p', duration: 5, audio: true }, omni, { withKeyframe: true });
  assert.deepEqual(r.params, { aspectRatio: '9:16', resolution: '720p', duration: 5, audio: true });
  assert.equal(r.adjustments.length, 0);
});

test('unsupported values map to nearest and are reported', () => {
  const r = resolveParams({ aspectRatio: '1:1', resolution: '480p', duration: 20, audio: false }, omni, { withKeyframe: true });
  assert.equal(r.params.aspectRatio, '9:16');
  assert.equal(r.params.resolution, '360p');
  assert.equal(r.params.duration, 15);
  assert.equal(r.params.audio, true);
  assert.deepEqual(r.adjustments.map((a) => a.field).sort(), ['aspectRatio', 'audio', 'duration', 'loop', 'resolution']);
});

test('landscape maps to 16:9', () => {
  assert.equal(resolveParams({ aspectRatio: '4:3', resolution: '720p', duration: 5 }, omni).params.aspectRatio, '16:9');
});

test('loop (last frame) disabled above maxWithLastFrame', () => {
  assert.equal(resolveParams({ aspectRatio: '9:16', resolution: '720p', duration: 8, loop: true }, omni, { withKeyframe: true }).useLastFrame, true);
  const r = resolveParams({ aspectRatio: '9:16', resolution: '720p', duration: 12, loop: true }, omni, { withKeyframe: true });
  assert.equal(r.useLastFrame, false);
  assert.ok(r.adjustments.some((a) => a.field === 'loop'));
});

test('cost estimate per resolution', () => {
  const c = estimateVideoCost(omni, { resolution: '720p', duration: 5 });
  assert.ok(Math.abs(c - (0.07 * 5 + 0.003)) < 1e-9);
});
