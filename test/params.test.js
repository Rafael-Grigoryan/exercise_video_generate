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

const minimax = videoModels.find((m) => m.id === 'minimax/minimax-h3').capabilities;
const kling = videoModels.find((m) => m.id === 'kling/v4/flash').capabilities;

test('image-to-video models follow the keyframe aspect ratio', () => {
  const r = resolveParams({ aspectRatio: '4:5', resolution: '720p', duration: 5, loop: false }, kling, { withKeyframe: true });
  assert.equal(r.params.aspectRatio, '4:5');
  assert.equal(resolveParams({ aspectRatio: '4:5', resolution: '720p', duration: 5 }, kling, { withKeyframe: false }).params.aspectRatio, '3:4');
});

test('kling: 720p only, no last frame, 3–20 s', () => {
  const r = resolveParams({ aspectRatio: '9:16', resolution: '1080p', duration: 25, loop: true }, kling, { withKeyframe: true });
  assert.equal(r.params.resolution, '720p');
  assert.equal(r.params.duration, 20);
  assert.equal(r.useLastFrame, false);
});

test('minimax: 2k only, 4–15 s, loop supported, never audio', () => {
  const r = resolveParams({ aspectRatio: '9:16', resolution: '720p', duration: 3, audio: true, loop: true }, minimax, { withKeyframe: true });
  assert.equal(r.params.resolution, '2k');
  assert.equal(r.params.duration, 4);
  assert.equal(r.useLastFrame, true);
  assert.equal(r.params.audio, false);
  assert.ok(Math.abs(estimateVideoCost(minimax, r.params) - 0.32) < 1e-9);
});
