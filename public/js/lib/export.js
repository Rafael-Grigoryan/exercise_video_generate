// ZIP export of approved videos, built in the browser: {slug}_{angle}.mp4 + manifest.json.
import { api, getConfig } from '../api.js';
import { html, toast } from '../ui.js';
import { strToU8, zipSync } from '../../vendor/fflate.js';

// Browsers hold the whole archive in memory: past this size the export is split into several ZIPs.
export const PART_LIMIT_BYTES = 1024 ** 3;

export const exportFileName = (v) => `${v.slug}_${v.angle}.mp4`;

/** manifest.json entries (pure, for tests). */
export function manifestEntries(videos, models = []) {
  return videos.map((v) => ({
    slug: v.slug,
    name: v.name,
    angle: v.angle,
    file: exportFileName(v),
    model: v.model_id,
    model_label: models.find((m) => m.id === v.model_id)?.label || v.model_id,
    date: v.finished_at || v.created_at,
    duration: Number(v.params?.duration) || null,
    resolution: v.params?.resolution || null,
    aspect_ratio: v.params?.aspectRatio || null,
    has_audio: Boolean(v.has_audio),
    rating: v.rating ?? null,
  }));
}

/** Splits downloaded files into parts that stay under the size limit (a single bigger file gets its own part). */
export function splitParts(files, limit = PART_LIMIT_BYTES) {
  const parts = [];
  let cur = [];
  let size = 0;
  for (const f of files) {
    if (cur.length && size + f.data.length > limit) { parts.push(cur); cur = []; size = 0; }
    cur.push(f);
    size += f.data.length;
  }
  if (cur.length) parts.push(cur);
  return parts;
}

function saveBlob(bytes, name) {
  const href = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
  const a = Object.assign(document.createElement('a'), { href, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 60_000);
}

const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;

/** Opens the export dialog: lists approved videos, downloads them and saves the ZIP. */
export async function openExportDialog() {
  const [{ videos }, config] = await Promise.all([api('/export/approved'), getConfig()]);
  const dlg = document.createElement('dialog');
  document.body.append(dlg);
  const exercises = new Set(videos.map((v) => v.exercise_id)).size;
  dlg.innerHTML = String(html`
    <div class="row" style="margin-bottom:10px"><strong>Экспорт одобренных видео</strong><span class="spacer"></span><button data-close>✕</button></div>
    ${videos.length ? html`
      <p>Одобрено видео: <strong>${videos.length}</strong> (упражнений: ${exercises}).</p>
      <p class="small muted">В архиве: файлы <code>{slug}_{ракурс}.mp4</code> и <code>manifest.json</code> (slug, название, файл, модель, дата, длительность, разрешение, соотношение сторон, звук).
        Архив собирается в браузере; если видео больше ${mb(PART_LIMIT_BYTES)}, получится несколько ZIP-файлов.</p>
      <div class="progress hidden" id="ex-progress"><div class="progress-bar" id="ex-bar"></div></div>
      <div class="small muted" id="ex-status"></div>
      <div class="row" style="justify-content:flex-end;margin-top:12px">
        <button data-close>Отмена</button>
        <button class="btn-primary" id="ex-go">Скачать ZIP</button>
      </div>`
    : html`<p class="muted">Одобренных видео пока нет. Одобрите видео на странице «Проверка» (клавиша A).</p>
      <div class="row" style="justify-content:flex-end"><button data-close>Закрыть</button></div>`}`);

  let aborted = false;
  const ctrl = new AbortController();
  const close = () => { aborted = true; ctrl.abort(); dlg.close(); dlg.remove(); };
  dlg.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) close(); });
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  dlg.showModal();

  dlg.querySelector('#ex-go')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    const status = dlg.querySelector('#ex-status');
    const bar = dlg.querySelector('#ex-bar');
    dlg.querySelector('#ex-progress').classList.remove('hidden');
    const files = [];
    const failed = [];
    let bytes = 0;
    let next = 0;
    const worker = async () => {
      while (next < videos.length && !aborted) {
        const v = videos[next++];
        try {
          const res = await fetch(v.video_url, { signal: ctrl.signal });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const data = new Uint8Array(await res.arrayBuffer());
          files.push({ v, data });
          bytes += data.length;
        } catch (err) {
          if (aborted) return;
          failed.push(`${exportFileName(v)}: ${err.message}`);
        }
        const n = files.length + failed.length;
        bar.style.width = `${(n / videos.length) * 100}%`;
        status.textContent = `Скачано ${n} из ${videos.length} · ${mb(bytes)}`;
      }
    };
    await Promise.all(Array.from({ length: 3 }, worker));
    if (aborted) return;
    if (!files.length) {
      status.textContent = `Не удалось скачать ни одного видео. ${failed[0] || ''}`;
      btn.disabled = false;
      return;
    }
    status.textContent = 'Собираю архив…';
    await new Promise((r) => setTimeout(r, 30)); // let the status paint before the synchronous zip
    const order = new Map(videos.map((v, i) => [v.id, i]));
    files.sort((a, b) => order.get(a.v.id) - order.get(b.v.id));
    const parts = splitParts(files);
    const stamp = new Date().toISOString().slice(0, 10);
    parts.forEach((part, i) => {
      const entries = manifestEntries(part.map((f) => f.v), config.videoModels);
      const manifest = { exported_at: new Date().toISOString(), part: i + 1, parts: parts.length, count: entries.length, videos: entries };
      const zipInput = { 'manifest.json': [strToU8(JSON.stringify(manifest, null, 2)), { level: 6 }] };
      for (const f of part) zipInput[exportFileName(f.v)] = [f.data, { level: 0, mtime: new Date(f.v.finished_at || Date.now()) }];
      const name = parts.length > 1 ? `exercise-videos-${stamp}-part${i + 1}.zip` : `exercise-videos-${stamp}.zip`;
      saveBlob(zipSync(zipInput), name);
    });
    if (failed.length) {
      status.innerHTML = '';
      status.append(`Готово, но ${failed.length} видео не скачалось (их нет в архиве):`);
      for (const f of failed) { const d = document.createElement('div'); d.className = 'err-text'; d.textContent = f; status.append(d); }
      btn.disabled = false;
      toast(`Архив сохранён без ${failed.length} видео`, 'err');
    } else {
      toast(`Сохранено: ${files.length} видео${parts.length > 1 ? `, архивов: ${parts.length}` : ''}`, 'ok');
      close();
    }
  });
}
