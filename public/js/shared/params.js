// Shared (browser + server): maps requested video params onto a model's capabilities.
// Unsupported values are replaced by the nearest supported one, with a human-readable note.

const RES_PX = { '360p': 360, '480p': 480, '540p': 540, '720p': 720, '768p': 768, '1080p': 1080, '1440p': 1440, '2k': 1440, '4k': 2160 };
export const ALL_ASPECTS = ['9:16', '1:1', '4:5', '16:9', '3:4'];
const resPx = (r) => RES_PX[String(r).toLowerCase()] ?? parseInt(r, 10) ?? 720;
const arValue = (ar) => { const [w, h] = String(ar).split(':').map(Number); return w / h; };

function nearest(list, target, distance) {
  let best = list[0];
  let bestD = Infinity;
  for (const v of list) {
    const d = distance(v, target);
    if (d < bestD - 1e-9) { best = v; bestD = d; } // ties keep the earlier (preferred) entry
  }
  return best;
}

export const ASPECT_LABEL = { '9:16': '9:16', '1:1': '1:1', '4:5': '4:5', '16:9': '16:9', '3:4': '3:4' };

/**
 * @param {{aspectRatio:string, resolution:string, duration:number, audio:boolean, loop?:boolean}} req
 * @param {object} caps — model.capabilities
 * @param {{ withKeyframe?: boolean }} opts
 * @returns {{ params: {aspectRatio, resolution, duration, audio}, useLastFrame: boolean, hasAudio: boolean,
 *             adjustments: {field: string, requested: any, used: any, note: string}[] }}
 */
export function resolveParams(req, caps, { withKeyframe = true } = {}) {
  const adjustments = [];
  const adj = (field, requested, used, note) => adjustments.push({ field, requested, used, note });

  let aspectRatio = req.aspectRatio;
  // Image-to-video models that follow the keyframe's shape accept any keyframe aspect ratio.
  const aspects = withKeyframe && caps.aspectFromKeyframe ? ALL_ASPECTS : caps.aspectRatios;
  if (!aspects.includes(aspectRatio)) {
    aspectRatio = nearest(aspects, arValue(req.aspectRatio), (v, t) => Math.abs(Math.log(arValue(v) / t)));
    adj('aspectRatio', req.aspectRatio, aspectRatio, `нет ${req.aspectRatio} → будет ${aspectRatio}`);
  }

  let resolution = req.resolution;
  if (!caps.resolutions.includes(resolution)) {
    resolution = nearest([...caps.resolutions].sort((a, b) => resPx(b) - resPx(a)), resPx(req.resolution), (v, t) => Math.abs(resPx(v) - t));
    adj('resolution', req.resolution, resolution, `нет ${req.resolution} → будет ${resolution}`);
  }

  const d = caps.durations;
  let duration = Math.round(Number(req.duration) || 5);
  if (Array.isArray(d.values)) {
    const v = nearest(d.values, duration, (a, b) => Math.abs(a - b));
    if (v !== duration) adj('duration', duration, v, `длительность ${duration} с недоступна → будет ${v} с`);
    duration = v;
  } else if (duration < d.min || duration > d.max) {
    const v = Math.min(Math.max(duration, d.min), d.max);
    adj('duration', duration, v, `длительность ${d.min}–${d.max} с → будет ${v} с`);
    duration = v;
  }

  // Seamless loop: pass the keyframe as the last frame too, if the model can at this duration.
  let useLastFrame = false;
  if (withKeyframe && req.loop !== false) {
    if (!caps.supportsLastFrame) {
      adj('loop', true, false, 'не принимает последний кадр — бесшовный цикл не гарантирован');
    } else if (d.maxWithLastFrame && duration > d.maxWithLastFrame) {
      adj('loop', true, false, `последний кадр только до ${d.maxWithLastFrame} с — цикл не гарантирован`);
    } else useLastFrame = true;
  }

  let hasAudio = Boolean(req.audio);
  if (!req.audio && !caps.supportsNoAudio) {
    hasAudio = true;
    adj('audio', false, true, 'всегда генерирует звук — в приложении видео будет без звука (muted)');
  }
  if (req.audio && caps.supportsAudio === false) {
    hasAudio = false;
    adj('audio', true, false, 'не генерирует звук');
  }

  return { params: { aspectRatio, resolution, duration, audio: hasAudio }, useLastFrame, hasAudio, adjustments };
}

/** Estimated USD cost of one video with resolved params. */
export function estimateVideoCost(caps, params) {
  const p = caps.pricePerSecondUsd;
  const perSec = typeof p === 'number' ? p : (p[params.resolution] ?? Object.values(p)[0]);
  const audio = params.audio && caps.audioPricePerSecondUsd ? caps.audioPricePerSecondUsd : 0;
  return (perSec + audio) * params.duration + (caps.fixedPriceUsd || 0);
}

/** Union of values the selected models support — used to build the params panel. */
export function unionCaps(models, { withKeyframe = true } = {}) {
  const caps = models.map((m) => m.capabilities);
  const uniq = (arr) => [...new Set(arr)];
  return {
    aspectRatios: uniq(caps.flatMap((c) => (withKeyframe && c.aspectFromKeyframe ? ALL_ASPECTS : c.aspectRatios))),
    resolutions: uniq(caps.flatMap((c) => c.resolutions)).sort((a, b) => resPx(a) - resPx(b)),
    minDuration: Math.min(...caps.map((c) => (c.durations.values ? Math.min(...c.durations.values) : c.durations.min))),
    maxDuration: Math.max(...caps.map((c) => (c.durations.values ? Math.max(...c.durations.values) : c.durations.max))),
  };
}
