// Exercise card: manual editing, back-issue restrictions, prompt refinement, images.
import { api } from '../api.js';
import { $, $$, confirmDialog, html, humanizeMuscle, store, toast } from '../ui.js';
import { isImageFile } from '../lib/match.js';
import { runPool, uploadExerciseImage, uploadImage } from '../lib/upload.js';
import { mountPromptPreview } from '../lib/prompt-preview.js';
import { bindPlayers } from '../lib/player.js';
import { buildTrees, treeHtml } from '../lib/version-tree.js';
import { openEditDialog } from '../lib/edit-dialog.js';
import { nextRating, saveReview } from '../lib/review-ui.js';
import { enqueueJobs, publishJob } from '../lib/job-runner.js';
import { queue } from '../queue.js';

const LEVELS = ['low', 'medium', 'high'];

export async function render(root, { id }) {
  let [{ exercise: ex, images }, { presets }, { keyframes }, config] = await Promise.all([
    api(`/exercises/${id}`), api('/presets'), api(`/keyframes?exercise_id=${id}`), api('/config'),
  ]);
  let { jobs } = await api(`/jobs?exercise_id=${id}&limit=100`);
  let restrictions = structuredClone(ex.back_issue_restrictions || []);

  root.innerHTML = String(html`
    <div class="page-head">
      <div>
        <div class="small"><a href="#/exercises">← Упражнения</a></div>
        <h1 id="title">${ex.name}</h1>
      </div>
      <div class="actions">
        <button class="btn-danger" id="delete">Удалить</button>
        <button class="btn-primary" id="save" disabled>Сохранить</button>
      </div>
    </div>
    <div class="grid-2">
      <div>
        <form class="card stack" id="form" autocomplete="off">
          <div class="row">
            <label class="field" style="flex:2;min-width:200px"><span>Название (name)</span><input type="text" name="name" value="${ex.name}" required></label>
            <label class="field" style="flex:1;min-width:160px"><span>Slug</span><input type="text" name="slug" value="${ex.slug}" pattern="[a-z0-9]+(-[a-z0-9]+)*" required></label>
          </div>
          <label class="field"><span>Описание (description)</span><textarea name="description" rows="3">${ex.description}</textarea></label>
          <label class="field"><span>Инструкция (instructions) — движение в видео строго по ней</span><textarea name="instructions" rows="5">${ex.instructions}</textarea></label>
          <label class="field"><span>Группы мышц (muscle_groups, через запятую, snake_case)</span>
            <input type="text" name="muscle_groups" value="${ex.muscle_groups.join(', ')}">
            <div class="hint" id="muscle-preview"></div>
          </label>
          <label class="field"><span>Уточнение для промпта (только для этого упражнения)</span>
            <textarea name="refinement" rows="2" placeholder="например: show the bench from a slight angle so the hip pad is visible">${ex.refinement}</textarea>
          </label>
        </form>

        <div class="card">
          <div class="row" style="margin-bottom:10px">
            <h2 style="margin:0">Превью промпта</h2><span class="spacer"></span>
            <select id="pv-preset">${presets.filter((p) => !p.archived).map((p) => html`<option value="${p.id}" ${p.is_default ? 'selected' : ''}>${p.name} v${p.current_version}</option>`)}</select>
            <select id="pv-angle"><option value="front">спереди</option><option value="side">сбоку</option></select>
          </div>
          <div class="small muted" style="margin-bottom:8px">По сохранённым данным упражнения. Уточнение пачки добавится при запуске.</div>
          <div id="preview"></div>
        </div>

        <div class="card">
          <div class="row" style="margin-bottom:10px">
            <h2 style="margin:0">Ограничения для спины</h2><span class="spacer"></span>
            <button class="btn-sm" id="add-restriction">+ Добавить</button>
          </div>
          <div id="restrictions"></div>
        </div>
      </div>

      <div>
        <div class="card">
          <h2>Требования к технике</h2>
          <div class="muted small" style="margin-bottom:8px">Попадают в промпт как {{safety_notes}} и в чек-лист проверки видео.</div>
          <ul class="checklist" id="safety"></ul>
        </div>

        <div class="card">
          <div class="row" style="margin-bottom:10px"><h2 style="margin:0">Картинки</h2><span class="spacer"></span><span class="muted small" id="img-count"></span></div>
          <div class="dropzone" id="drop" style="padding:18px;margin-bottom:12px">
            <strong>Перетащите картинки</strong> или нажмите, чтобы выбрать<div class="small">JPG, PNG, WebP до 15 MB</div>
            <input type="file" id="file" accept="image/jpeg,image/png,image/webp" multiple hidden>
          </div>
          <div id="upload-status" class="small muted"></div>
          <div class="img-grid" id="images"></div>
        </div>

        <div class="card">
          <div class="row" style="margin-bottom:10px"><h2 style="margin:0">Ключевые кадры</h2><span class="spacer"></span><a class="small" href="#/keyframes">Все кадры →</a></div>
          <div id="kf"></div>
          <div class="row small" style="margin-top:10px">
            <span class="muted">Свой кадр:</span>
            <select id="own-angle"><option value="front">спереди</option><option value="side">сбоку</option></select>
            <select id="own-ar">${config.aspectRatios.map((a) => html`<option>${a}</option>`)}</select>
            <button class="btn-sm" id="own-btn">⤒ Загрузить</button>
            <input type="file" id="own-file" accept="image/jpeg,image/png,image/webp" hidden>
          </div>
        </div>

        <div class="card">
          <div class="row" style="margin-bottom:10px"><h2 style="margin:0">Видео</h2><span class="spacer"></span><a class="btn btn-sm" href="#/compare/${ex.id}">Сравнить</a><a class="btn btn-sm btn-primary" href="#/generate" id="gen-btn">Сгенерировать видео</a></div>
          <div id="videos"></div>
        </div>

        <div class="card">
          <details>
            <summary class="muted" style="cursor:pointer">Исходный JSON (raw_json)</summary>
            <pre id="raw" style="margin-top:10px"></pre>
          </details>
          <div class="muted small" style="margin-top:8px">Создано: ${new Date(ex.created_at).toLocaleString('ru-RU')} · Изменено: <span id="updated">${new Date(ex.updated_at).toLocaleString('ru-RU')}</span></div>
        </div>
      </div>
    </div>`);

  const form = $('#form', root);
  const saveBtn = $('#save', root);
  let dirty = false;
  const markDirty = () => { dirty = true; saveBtn.disabled = false; };

  const parseMuscles = () => form.muscle_groups.value.split(',').map((s) => s.trim()).filter(Boolean);
  const drawMuscles = () => {
    $('#muscle-preview', root).innerHTML = String(html`${parseMuscles().map((m) => html`<span class="chip">${humanizeMuscle(m)}</span>`)}`);
  };

  const drawSafety = () => {
    const notes = restrictions.map((r) => r.recommendation?.trim()).filter(Boolean);
    $('#safety', root).innerHTML = notes.length
      ? String(html`${notes.map((n) => html`<li>${n}</li>`)}`)
      : '<li class="muted" style="list-style:none">Ограничений нет</li>';
  };

  const drawRestrictions = () => {
    const box = $('#restrictions', root);
    box.innerHTML = restrictions.length ? String(html`${restrictions.map((r, i) => html`
      <div class="restriction stack" data-i="${i}">
        <div class="row">
          <label class="field"><span>issue_type</span><input type="text" data-k="issue_type" value="${r.issue_type ?? ''}" placeholder="l5_s1"></label>
          <label class="field"><span>restriction_level</span>
            <select data-k="restriction_level" style="width:100%">
              <option value="" ${r.restriction_level ? '' : 'selected'}>—</option>
              ${[...new Set([...LEVELS, r.restriction_level].filter(Boolean))].map((l) => html`<option ${l === r.restriction_level ? 'selected' : ''}>${l}</option>`)}
            </select>
          </label>
          <button class="btn-ghost btn-sm btn-danger" data-remove style="align-self:flex-end">Удалить</button>
        </div>
        <label class="field"><span>recommendation — требования к технике</span><textarea rows="2" data-k="recommendation">${r.recommendation ?? ''}</textarea></label>
      </div>`)}`) : '<div class="muted small">Нет ограничений</div>';
    drawSafety();
  };

  const drawImages = () => {
    $('#img-count', root).textContent = `${images.length}`;
    $('#images', root).innerHTML = images.length ? String(html`${images.map((img) => html`
      <div class="img-tile" data-id="${img.id}">
        <a href="${img.url}" target="_blank" rel="noopener"><img src="${img.url}" alt="" loading="lazy"></a>
        <button class="btn-sm del" data-del title="Удалить">✕</button>
        <div class="meta" title="${img.filename}">${img.filename}</div>
      </div>`)}`) : '<div class="muted small">Картинок нет — они нужны как референс для ключевого кадра.</div>';
  };

  const drawRaw = (e) => { $('#raw', root).textContent = JSON.stringify(e.raw_json, null, 2); };

  form.addEventListener('input', (e) => { markDirty(); if (e.target.name === 'muscle_groups') drawMuscles(); });
  $('#restrictions', root).addEventListener('input', (e) => {
    const k = e.target.dataset.k;
    if (!k) return;
    restrictions[Number(e.target.closest('[data-i]').dataset.i)][k] = e.target.value;
    markDirty();
    if (k === 'recommendation') drawSafety();
  });
  $('#restrictions', root).addEventListener('change', (e) => {
    const k = e.target.dataset.k;
    if (k) { restrictions[Number(e.target.closest('[data-i]').dataset.i)][k] = e.target.value; markDirty(); }
  });
  $('#restrictions', root).addEventListener('click', (e) => {
    if (!e.target.closest('[data-remove]')) return;
    restrictions.splice(Number(e.target.closest('[data-i]').dataset.i), 1);
    markDirty();
    drawRestrictions();
  });
  $('#add-restriction', root).addEventListener('click', () => {
    restrictions.push({ issue_type: '', restriction_level: 'medium', recommendation: '' });
    markDirty();
    drawRestrictions();
    $$('#restrictions textarea', root).at(-1)?.focus();
  });

  async function save() {
    if (!form.reportValidity()) return;
    const body = {
      name: form.name.value,
      slug: form.slug.value.trim(),
      description: form.description.value,
      instructions: form.instructions.value,
      muscle_groups: parseMuscles(),
      back_issue_restrictions: restrictions.map((r) => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== ''))),
      refinement: form.refinement.value,
    };
    saveBtn.disabled = true;
    try {
      const res = await api(`/exercises/${id}`, { method: 'PATCH', body });
      ex = res.exercise;
      restrictions = structuredClone(ex.back_issue_restrictions);
      dirty = false;
      $('#title', root).textContent = ex.name;
      $('#updated', root).textContent = new Date(ex.updated_at).toLocaleString('ru-RU');
      drawRaw(ex);
      drawRestrictions();
      preview.refresh();
      toast('Сохранено', 'ok');
    } catch (e) {
      saveBtn.disabled = false;
      toast(e.message, 'err');
    }
  }
  saveBtn.addEventListener('click', save);

  $('#delete', root).addEventListener('click', async () => {
    if (!(await confirmDialog(`Удалить «${ex.name}» вместе с картинками, кадрами и видео?`, { okText: 'Удалить', danger: true }))) return;
    try {
      await api(`/exercises/${id}`, { method: 'DELETE' });
      dirty = false;
      toast('Удалено', 'ok');
      location.hash = '#/exercises';
    } catch (e) {
      toast(e.message, 'err');
    }
  });

  // Images
  const drop = $('#drop', root);
  const fileInput = $('#file', root);
  async function addFiles(files) {
    const list = [...files].filter(isImageFile);
    if (!list.length) return toast('Нет подходящих картинок (JPG, PNG, WebP)', 'err');
    const status = $('#upload-status', root);
    let done = 0;
    status.textContent = `Загрузка 0 / ${list.length}…`;
    const results = await runPool(list, 3, async (f) => {
      const img = await uploadExerciseImage(f, { exerciseId: ex.id, slug: ex.slug });
      status.textContent = `Загрузка ${++done} / ${list.length}…`;
      images.push(img);
      drawImages();
      return img;
    });
    const failed = results.filter((r) => !r.ok);
    status.textContent = '';
    if (failed.length) toast(failed.map((r) => r.error.message).join('\n'), 'err');
    else toast(`Загружено: ${list.length}`, 'ok');
  }
  drop.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => { addFiles(fileInput.files); fileInput.value = ''; });
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); addFiles(e.dataTransfer.files); });
  $('#images', root).addEventListener('click', async (e) => {
    if (!e.target.closest('[data-del]')) return;
    const tile = e.target.closest('[data-id]');
    if (!(await confirmDialog('Удалить картинку?', { okText: 'Удалить', danger: true }))) return;
    try {
      await api(`/images/${tile.dataset.id}`, { method: 'DELETE' });
      images = images.filter((i) => i.id !== Number(tile.dataset.id));
      drawImages();
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  const onKey = (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); if (dirty) save(); } };
  const onUnload = (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } };
  window.addEventListener('keydown', onKey);
  window.addEventListener('beforeunload', onUnload);

  // Prompt preview
  const preview = mountPromptPreview($('#preview', root), () => ({
    exercise_id: ex.id, preset_id: Number($('#pv-preset', root).value) || undefined, angle: $('#pv-angle', root).value,
  }));
  $('#pv-preset', root).addEventListener('change', () => preview.refresh());
  $('#pv-angle', root).addEventListener('change', () => preview.refresh());
  preview.refresh();

  // Keyframes: latest per angle × aspect ratio
  const KF_STATUS = { pending: 'в очереди', generating: 'генерация', review: 'на проверке', approved: 'одобрен', rejected: 'отклонён', failed: 'ошибка' };
  const drawKeyframes = () => {
    const seen = new Map();
    for (const k of [...keyframes].sort((a, b) => (b.status === 'approved') - (a.status === 'approved') || b.id - a.id)) {
      const key = `${k.angle}:${k.aspect_ratio}`;
      if (!seen.has(key)) seen.set(key, k);
    }
    const list = [...seen.values()];
    $('#kf', root).innerHTML = list.length ? String(html`<div class="img-grid">${list.map((k) => html`
      <div class="img-tile">
        ${k.image_url ? html`<a href="${k.image_url}" target="_blank" rel="noopener"><img src="${k.image_url}" alt="" style="aspect-ratio:${k.aspect_ratio.replace(':', ' / ')}"></a>` : html`<div class="empty small">${KF_STATUS[k.status]}</div>`}
        <div class="meta">${k.angle === 'front' ? 'спереди' : 'сбоку'} · ${k.aspect_ratio} · <span class="${k.status === 'approved' ? 'badge badge-ok' : ''}">${KF_STATUS[k.status]}</span></div>
      </div>`)}</div>`) : '<div class="muted small">Кадров нет. Сгенерируйте на странице «Кадры» или загрузите свой.</div>';
  };
  $('#own-btn', root).addEventListener('click', () => $('#own-file', root).click());
  $('#own-file', root).addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
      const meta = await uploadImage(f, `keyframes/${ex.slug}`);
      const { keyframe } = await api('/keyframes/upload', { method: 'POST', body: { exercise_id: ex.id, angle: $('#own-angle', root).value, aspect_ratio: $('#own-ar', root).value, image_url: meta.url } });
      keyframes = keyframes.map((k) => (k.status === 'approved' && k.angle === keyframe.angle && k.aspect_ratio === keyframe.aspect_ratio ? { ...k, status: 'review' } : k));
      keyframes.unshift(keyframe);
      drawKeyframes();
      toast('Кадр загружен и одобрен', 'ok');
    } catch (err) {
      toast(err.message, 'err');
    }
  });

  drawMuscles();
  drawRestrictions();
  drawImages();
  drawRaw(ex);
  drawKeyframes();

  // Videos generated for this exercise
  // Grouped by angle × model; each generation is a version tree: original → edit 1 → edit 2.
  const modelLabel = (mid) => config.videoModels.find((m) => m.id === mid)?.label || mid;
  const drawVideos = () => {
    const trees = buildTrees(jobs).filter((t) => t.status !== 'canceled' || t.children.length);
    const groups = new Map();
    for (const t of trees) {
      const key = `${t.angle}|${t.model_id}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(t);
    }
    const order = [...groups.keys()].sort((a, b) => (a.startsWith('front') ? 0 : 1) - (b.startsWith('front') ? 0 : 1));
    $('#videos', root).innerHTML = trees.length ? String(html`${order.map((key) => {
      const list = groups.get(key);
      return html`
        <div class="vt-group">
          <div class="vt-group-title"><strong>${list[0].angle === 'front' ? 'Спереди' : 'Сбоку'} · ${modelLabel(list[0].model_id)}</strong>
            <span class="muted small">${list.length > 1 ? ` · генераций: ${list.length}` : ''}</span></div>
          <div class="stack">${list.map((t) => treeHtml(t, { models: config.videoModels }))}</div>
        </div>`;
    })}`) : '<div class="muted small">Видео пока нет.</div>';
  };
  $('#videos', root).addEventListener('click', async (e) => {
    const rate = e.target.closest('[data-rate]')?.dataset.rate;
    const act = e.target.closest('[data-act]')?.dataset.act;
    const node = e.target.closest('[data-job]');
    if ((!act && !rate) || !node) return;
    const job = jobs.find((j) => j.id === Number(node.dataset.job));
    try {
      if (rate || act === 'approve' || act === 'unapprove') {
        // the 'job' event from saveReview reloads the list (one approved video per angle)
        await saveReview(job, rate ? { rating: nextRating(job.rating, Number(rate)) } : { review_status: act === 'approve' ? 'approved' : 'pending' });
      } else if (act === 'edit') {
        const created = await openEditDialog(job);
        if (created) { jobs.unshift(created); drawVideos(); }
      } else if (act === 'retry') {
        const { job: j } = await api(`/jobs/${job.id}/retry`, { method: 'POST' });
        publishJob(j);
        await enqueueJobs([j]);
      } else if (act === 'cancel') {
        const { job: j } = await api(`/jobs/${job.id}/cancel`, { method: 'POST' });
        queue.cancel(`job:${job.id}`);
        publishJob(j);
      }
    } catch (err) { toast(err.message, 'err'); }
  });
  drawVideos();
  bindPlayers($('#videos', root));
  $('#gen-btn', root).addEventListener('click', () => store.set('gen.exercise', ex.id));
  const onJob = async (e) => {
    if (e.detail.exercise_id !== ex.id) return;
    ({ jobs } = await api(`/jobs?exercise_id=${id}&limit=100`));
    drawVideos();
  };
  window.addEventListener('job', onJob);

  return () => {
    window.removeEventListener('job', onJob);
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('beforeunload', onUnload);
  };
}
