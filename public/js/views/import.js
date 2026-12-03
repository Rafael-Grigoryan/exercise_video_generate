// Bulk import: JSON (one object or array) + images matched to exercises by filename prefix (slug).
import { api } from '../api.js';
import { $, esc, html, humanizeMuscle, toast } from '../ui.js';
import { isImageFile, isJsonFile, matchSlug } from '../lib/match.js';
import { runPool, uploadExerciseImage } from '../lib/upload.js';

const STATUS = {
  new: ['badge-ok', 'новое'],
  updated: ['badge-info', 'обновится'],
  unchanged: ['badge-muted', 'без изменений'],
  error: ['badge-err', 'ошибка'],
};
const STATUS_DONE = { new: 'добавлено', updated: 'обновлено' };

function fmtValue(v) {
  if (v == null || v === '') return '∅';
  if (Array.isArray(v) && v.every((x) => typeof x === 'string')) return v.map(humanizeMuscle).join(', ') || '∅';
  if (typeof v === 'string') return v.length > 400 ? `${v.slice(0, 400)}…` : v;
  return JSON.stringify(v);
}

export async function render(root) {
  const state = { payload: null, sources: [], parseErrors: [], images: [], report: null, known: [], busy: false };

  root.innerHTML = String(html`
    <div class="page-head">
      <div>
        <div class="small"><a href="#/exercises">← Упражнения</a></div>
        <h1>Импорт упражнений</h1>
      </div>
    </div>
    <div class="card stack">
      <div class="dropzone" id="drop">
        <div style="font-size:28px">📥</div>
        <strong>Перетащите JSON-файл и картинки</strong> или нажмите, чтобы выбрать
        <div class="small" style="margin-top:6px">Картинка привязывается к упражнению, если имя файла начинается со slug:
          <code>back-hyperextension.jpg</code>, <code>back-hyperextension-2.png</code></div>
        <input type="file" id="file" multiple accept=".json,application/json,image/jpeg,image/png,image/webp" hidden>
      </div>
      <details>
        <summary class="muted" style="cursor:pointer">…или вставить JSON текстом</summary>
        <textarea id="paste" rows="6" placeholder='{"name": "...", "description": "...", "instructions": "..."}' style="margin-top:8px"></textarea>
        <button class="btn-sm" id="paste-apply" style="margin-top:8px">Проверить</button>
      </details>
    </div>
    <div id="analysis"></div>
    <div class="card" id="unassigned-card">
      <div class="row" style="margin-bottom:10px">
        <h2 style="margin:0">Непривязанные картинки</h2><span class="spacer"></span>
        <span class="muted small" id="unassigned-count"></span>
      </div>
      <div id="unassigned"></div>
    </div>`);

  // ---------- input ----------
  async function addFiles(fileList) {
    const files = [...fileList];
    const jsons = files.filter(isJsonFile);
    const imgs = files.filter((f) => !isJsonFile(f));
    const rejected = imgs.filter((f) => !isImageFile(f));
    if (rejected.length) toast(`Пропущены файлы неподдерживаемого типа: ${rejected.map((f) => f.name).join(', ')}`, 'err');

    if (jsons.length) {
      state.payload = null;
      state.sources = [];
      state.parseErrors = [];
      const all = [];
      for (const f of jsons) {
        try {
          const data = JSON.parse(await f.text());
          all.push(...(Array.isArray(data) ? data : [data]));
          state.sources.push(f.name);
        } catch (e) {
          state.parseErrors.push(`${f.name}: некорректный JSON — ${e.message}`);
        }
      }
      if (all.length) state.payload = all;
    }
    for (const f of imgs.filter(isImageFile)) {
      if (!state.images.some((x) => x.file.name === f.name && x.file.size === f.size)) state.images.push({ file: f, slug: null, auto: null, url: URL.createObjectURL(f) });
    }
    await analyze();
  }

  async function analyze() {
    const box = $('#analysis', root);
    box.innerHTML = '<div class="card"><span class="spinner"></span> Проверка…</div>';
    state.report = null;
    try {
      if (state.payload) {
        state.report = await api('/exercises/import', { method: 'POST', body: { payload: state.payload, dryRun: true } });
        state.known = state.report.known;
      } else {
        state.known = (await api('/exercises')).exercises.map(({ id, slug, name }) => ({ id, slug, name }));
      }
    } catch (e) {
      box.innerHTML = `<div class="card err-text">${esc(e.message)}</div>`;
      return;
    }
    const slugs = targetSlugs();
    for (const img of state.images) {
      img.auto = matchSlug(img.file.name, slugs.map((s) => s.slug));
      if (img.slug === null || !slugs.some((s) => s.slug === img.slug)) img.slug = img.auto || '';
    }
    drawAnalysis();
  }

  /** Exercises an image can be assigned to: existing + valid new ones from this import. */
  function targetSlugs() {
    const map = new Map(state.known.map((k) => [k.slug, { slug: k.slug, name: k.name }]));
    for (const it of state.report?.items || []) {
      if (it.status !== 'error' && !map.has(it.slug)) map.set(it.slug, { slug: it.slug, name: it.label.replace(/^#\d+\s*/, '').replace(/[«»]/g, ''), isNew: true });
    }
    return [...map.values()].sort((a, b) => a.slug.localeCompare(b.slug));
  }

  // ---------- render analysis ----------
  function drawAnalysis() {
    const box = $('#analysis', root);
    const r = state.report;
    const slugs = targetSlugs();
    const writable = r ? r.summary.new + r.summary.updated : 0;
    const imgCount = state.images.length;
    const assigned = state.images.filter((i) => i.slug).length;
    if (!r && !imgCount && !state.parseErrors.length) { box.innerHTML = ''; return; }

    box.innerHTML = String(html`
      ${state.parseErrors.length ? html`<div class="card err-text">${state.parseErrors.map((e) => html`<div>${e}</div>`)}</div>` : ''}
      ${r ? html`
        <div class="card">
          <div class="row" style="margin-bottom:10px">
            <h2 style="margin:0">Упражнения</h2>
            ${state.sources.length ? html`<span class="muted small">${state.sources.join(', ')}</span>` : ''}
          </div>
          <div class="summary">
            <span class="badge badge-ok">новых: ${r.summary.new}</span>
            <span class="badge badge-info">обновится: ${r.summary.updated}</span>
            <span class="badge badge-muted">без изменений: ${r.summary.unchanged}</span>
            ${r.summary.error ? html`<span class="badge badge-err">с ошибками: ${r.summary.error}</span>` : ''}
          </div>
          ${r.items.map((it) => html`
            <div class="report-item">
              <div class="row">
                <span class="badge ${STATUS[it.status][0]}">${r.dryRun ? STATUS[it.status][1] : (STATUS_DONE[it.status] || STATUS[it.status][1])}</span>
                <strong>${it.label}</strong>
                ${it.slug ? html`<code class="muted">${it.slug}</code>` : ''}
                ${it.id && !r.dryRun ? html`<a class="small" href="#/exercise/${it.id}">открыть →</a>` : ''}
              </div>
              ${it.errors.length ? html`<ul class="err-text small">${it.errors.map((e) => html`<li>${e}</li>`)}</ul>` : ''}
              ${it.warnings.length ? html`<ul class="warn-text small">${it.warnings.map((e) => html`<li>${e}</li>`)}</ul>` : ''}
              ${it.changes?.length ? html`<div class="diff">${it.changes.map((c) => html`
                <div class="muted">${c.field}</div>
                <div><div class="before">${fmtValue(c.before)}</div><div class="after">${fmtValue(c.after)}</div></div>`)}</div>` : ''}
            </div>`)}
        </div>` : ''}
      ${imgCount ? html`
        <div class="card">
          <div class="row" style="margin-bottom:10px">
            <h2 style="margin:0">Картинки</h2>
            <span class="muted small">привязано ${assigned} из ${imgCount}</span>
            <span class="spacer"></span>
            <button class="btn-ghost btn-sm" id="clear-images">Убрать все</button>
          </div>
          ${imgCount - assigned ? html`<div class="warn-text small" style="margin-bottom:10px">Непривязанные картинки можно назначить вручную ниже; иначе они сохранятся в списке «Непривязанные».</div>` : ''}
          <div class="img-grid">
            ${state.images.map((img, i) => html`
              <div class="img-tile" data-i="${i}">
                <img src="${img.url}" alt="">
                <button class="btn-sm del" data-remove title="Убрать">✕</button>
                <div class="meta" title="${img.file.name}">${img.file.name}</div>
                <div class="tile-actions">
                  <select data-assign>
                    <option value="">— не привязана —</option>
                    ${slugs.map((s) => html`<option value="${s.slug}" ${s.slug === img.slug ? 'selected' : ''}>${s.slug}${s.isNew ? ' (новое)' : ''}</option>`)}
                  </select>
                  ${img.slug ? (img.slug === img.auto ? html`<span class="badge badge-ok">авто</span>` : html`<span class="badge badge-info">вручную</span>`) : html`<span class="badge badge-warn">нет</span>`}
                </div>
              </div>`)}
          </div>
        </div>` : ''}
      ${(r?.dryRun && writable) || imgCount ? html`
        <div class="card row">
          <button class="btn-primary" id="commit">${commitLabel(writable, imgCount)}</button>
          <span class="muted small">${r?.summary.error ? 'Упражнения с ошибками будут пропущены.' : ''}</span>
          <div class="spacer"></div>
          <div id="progress" style="flex-basis:100%" class="hidden"><div class="progress"><div style="width:0"></div></div><div class="small muted" id="progress-text"></div></div>
        </div>` : ''}`);
  }

  function commitLabel(writable, imgCount) {
    const parts = [];
    if (writable && state.report?.dryRun) parts.push(`${writable} упражн.`);
    if (imgCount) parts.push(`${imgCount} картинок`);
    return `Импортировать: ${parts.join(' + ')}`;
  }

  async function commit() {
    if (state.busy) return;
    state.busy = true;
    const btn = $('#commit', root);
    btn.disabled = true;
    try {
      if (state.payload && state.report?.dryRun && state.report.summary.new + state.report.summary.updated > 0) {
        state.report = await api('/exercises/import', { method: 'POST', body: { payload: state.payload, dryRun: false } });
        state.known = state.report.known;
      }
      const idBySlug = new Map(state.known.map((k) => [k.slug, k.id]));
      const imgs = state.images;
      let failed = [];
      if (imgs.length) {
        const prog = $('#progress', root);
        prog.classList.remove('hidden');
        let done = 0;
        const results = await runPool(imgs, 3, async (img) => {
          const exerciseId = img.slug ? idBySlug.get(img.slug) ?? null : null;
          await uploadExerciseImage(img.file, { exerciseId, slug: exerciseId ? img.slug : null });
          done++;
          prog.querySelector('.progress > div').style.width = `${(done / imgs.length) * 100}%`;
          $('#progress-text', root).textContent = `Картинки: ${done} / ${imgs.length}`;
        });
        failed = imgs.filter((_, i) => !results[i].ok);
        const errors = results.filter((x) => !x.ok).map((x) => x.error.message);
        if (errors.length) toast(`Не загрузились:\n${errors.join('\n')}`, 'err');
      }
      imgs.filter((i) => !failed.includes(i)).forEach((i) => URL.revokeObjectURL(i.url));
      state.images = failed;
      state.payload = null;
      toast('Импорт завершён', 'ok');
      drawAnalysis();
      loadUnassigned();
    } catch (e) {
      toast(e.message, 'err');
      btn.disabled = false;
    } finally {
      state.busy = false;
    }
  }

  // ---------- events ----------
  const drop = $('#drop', root);
  const fileInput = $('#file', root);
  drop.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => { addFiles(fileInput.files); fileInput.value = ''; });
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); addFiles(e.dataTransfer.files); });
  $('#paste-apply', root).addEventListener('click', () => {
    const text = $('#paste', root).value.trim();
    if (!text) return;
    state.parseErrors = [];
    try {
      state.payload = JSON.parse(text);
      state.sources = ['вставленный текст'];
    } catch (e) {
      state.payload = null;
      state.parseErrors = [`Некорректный JSON — ${e.message}`];
    }
    analyze();
  });
  $('#analysis', root).addEventListener('change', (e) => {
    if (!e.target.matches('[data-assign]')) return;
    state.images[Number(e.target.closest('[data-i]').dataset.i)].slug = e.target.value;
    drawAnalysis();
  });
  $('#analysis', root).addEventListener('click', (e) => {
    if (e.target.closest('#commit')) return commit();
    if (e.target.closest('#clear-images')) {
      state.images.forEach((i) => URL.revokeObjectURL(i.url));
      state.images = [];
      return drawAnalysis();
    }
    if (e.target.closest('[data-remove]')) {
      const i = Number(e.target.closest('[data-i]').dataset.i);
      URL.revokeObjectURL(state.images[i].url);
      state.images.splice(i, 1);
      drawAnalysis();
    }
  });

  // ---------- persisted unassigned images ----------
  async function loadUnassigned() {
    const box = $('#unassigned', root);
    try {
      const [{ images }, { exercises }] = await Promise.all([api('/images?unassigned=1'), api('/exercises')]);
      $('#unassigned-count', root).textContent = images.length ? `${images.length}` : '';
      box.innerHTML = images.length ? String(html`<div class="img-grid">${images.map((img) => html`
        <div class="img-tile" data-id="${img.id}">
          <a href="${img.url}" target="_blank" rel="noopener"><img src="${img.url}" alt="" loading="lazy"></a>
          <button class="btn-sm del" data-del title="Удалить">✕</button>
          <div class="meta" title="${img.filename}">${img.filename}</div>
          <div class="tile-actions">
            <select data-assign-saved>
              <option value="">Назначить упражнению…</option>
              ${exercises.map((ex) => html`<option value="${ex.id}">${ex.name}</option>`)}
            </select>
          </div>
        </div>`)}</div>`) : '<div class="muted small">Все картинки привязаны.</div>';
    } catch (e) {
      box.innerHTML = `<div class="err-text">${esc(e.message)}</div>`;
    }
  }
  $('#unassigned', root).addEventListener('change', async (e) => {
    if (!e.target.matches('[data-assign-saved]') || !e.target.value) return;
    const id = e.target.closest('[data-id]').dataset.id;
    try {
      await api(`/images/${id}`, { method: 'PATCH', body: { exercise_id: Number(e.target.value) } });
      toast('Картинка назначена', 'ok');
      loadUnassigned();
    } catch (err) {
      toast(err.message, 'err');
    }
  });
  $('#unassigned', root).addEventListener('click', async (e) => {
    if (!e.target.closest('[data-del]')) return;
    try {
      await api(`/images/${e.target.closest('[data-id]').dataset.id}`, { method: 'DELETE' });
      loadUnassigned();
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  loadUnassigned();
  return () => state.images.forEach((i) => URL.revokeObjectURL(i.url));
}
