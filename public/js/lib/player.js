// Video player: loop playsinline autoplay muted; sound toggle; "Download MP4" with a proper filename.
import { html, toast } from '../ui.js';

export function videoFileName(job, models) {
  const m = models.find((x) => x.id === job.model_id);
  return `${job.exercise_slug}_${job.angle}_${m?.fileSlug || job.model_id}.mp4`;
}

export function playerHtml(job, { models, compact = false } = {}) {
  if (!job.video_url) return html`<div class="player empty small">Видео ещё нет</div>`;
  return html`
    <div class="player ${compact ? 'compact' : ''}" data-player>
      <video src="${job.video_url}" loop playsinline autoplay muted preload="metadata"></video>
      <div class="player-bar">
        <button class="btn-sm" data-sound title="${job.has_audio ? 'Включить звук' : 'Звука нет'}">🔇</button>
        <span class="spacer"></span>
        <button class="btn-sm" data-download="${videoFileName(job, models)}" data-url="${job.video_url}">⬇ MP4</button>
      </div>
    </div>`;
}

async function download(url, name) {
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(res.status);
    const href = URL.createObjectURL(await res.blob());
    const a = Object.assign(document.createElement('a'), { href, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 10_000);
  } catch {
    toast('Не удалось скачать напрямую — открываю видео в новой вкладке', 'err');
    window.open(url, '_blank', 'noopener');
  }
}

/** Event delegation for all players inside root. Call once per view. */
export function bindPlayers(root) {
  root.addEventListener('click', (e) => {
    const s = e.target.closest('[data-sound]');
    if (s) {
      const v = s.closest('[data-player]').querySelector('video');
      v.muted = !v.muted;
      if (!v.muted) v.play().catch(() => {});
      s.textContent = v.muted ? '🔇' : '🔊';
      return;
    }
    const d = e.target.closest('[data-download]');
    if (d) download(d.dataset.url, d.dataset.download);
  });
}
