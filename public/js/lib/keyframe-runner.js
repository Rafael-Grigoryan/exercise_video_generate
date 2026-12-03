// Enqueues keyframe generation; resumes unfinished keyframes after a page reload.
import { api } from '../api.js';
import { queue } from '../queue.js';

export const KF_GROUP = 'keyframes';
const STALE_MS = 6 * 60 * 1000;
const ANGLE = { front: 'спереди', side: 'сбоку' };

/** Fires 'keyframe' events on window with the updated keyframe row. */
export function publish(keyframe) {
  window.dispatchEvent(new CustomEvent('keyframe', { detail: keyframe }));
}

export function enqueueKeyframes(keyframes) {
  const fronts = new Map();
  for (const kf of keyframes) if (kf.angle === 'front') fronts.set(`${kf.exercise_id}:${kf.aspect_ratio}`, `kf:${kf.id}`);
  for (const kf of keyframes) {
    queue.add({
      key: `kf:${kf.id}`,
      group: KF_GROUP,
      provider: 'gemini-image',
      label: `Кадр: ${kf.exercise_name} · ${ANGLE[kf.angle]} · ${kf.aspect_ratio}`,
      // side frame waits for the front frame of the same exercise (used as a consistency reference)
      after: kf.angle === 'side' ? fronts.get(`${kf.exercise_id}:${kf.aspect_ratio}`) : undefined,
      run: async () => {
        try {
          const { keyframe } = await api(`/keyframes/${kf.id}/generate`, { method: 'POST', body: {} });
          publish(keyframe);
          return keyframe;
        } catch (e) {
          // keep the grid in sync with the failed status stored on the server
          api(`/keyframes?status=failed,pending,generating`).then(({ keyframes: list }) => {
            const row = list.find((x) => x.id === kf.id);
            if (row) publish(row);
          }).catch(() => {});
          throw e;
        }
      },
    });
  }
}

/** Called once after login: re-enqueue pending (and stale "generating") keyframes. */
export async function resumeKeyframes() {
  try {
    const { keyframes } = await api('/keyframes?status=pending,generating');
    const now = Date.now();
    enqueueKeyframes(keyframes.filter((k) => k.status === 'pending' || now - new Date(k.started_at).getTime() > STALE_MS));
  } catch (e) {
    console.warn('resume keyframes failed', e);
  }
}
