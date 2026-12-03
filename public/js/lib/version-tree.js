// Version tree of a video: original → edit 1 → edit 2 (edits can branch: two edits of the same version).
import { html } from '../ui.js';
import { playerHtml } from './player.js';
import { reviewBadge, starsHtml } from './review-ui.js';

const STATUS = {
  queued: ['badge-muted', 'в очереди'], keyframe: ['badge-info', 'ждёт кадр'], keyframe_review: ['badge-warn', 'проверка кадра'],
  submitted: ['badge-info', 'отправлено'], processing: ['badge-info', 'генерация'], done: ['badge-ok', 'готово'],
  failed: ['badge-err', 'ошибка'], canceled: ['badge-muted', 'отменено'],
};

/** Groups jobs into trees. Returns roots ({...job, children, depth}) newest first. */
export function buildTrees(jobs) {
  const byId = new Map(jobs.map((j) => [j.id, { ...j, children: [] }]));
  const roots = [];
  for (const n of byId.values()) {
    const parent = n.parent_job_id && byId.get(n.parent_job_id);
    if (parent) parent.children.push(n);
    else roots.push(n);
  }
  const setDepth = (n, d) => {
    n.depth = d;
    n.children.sort((a, b) => a.id - b.id).forEach((c) => setDepth(c, d + 1));
  };
  roots.forEach((r) => setDepth(r, 0));
  return roots.sort((a, b) => b.id - a.id);
}

const flatten = (n) => [n, ...n.children.flatMap(flatten)];
export const treeSize = (root) => flatten(root).length;

function nodeHtml(n, { models, actions }) {
  const [cls, label] = STATUS[n.status] || ['badge-muted', n.status];
  const edit = n.provider_meta?.edit;
  const title = n.depth === 0 ? 'Оригинал' : `Правка ${n.depth}`;
  return html`
    <div class="vt-node ${n.depth ? 'vt-child' : ''}" style="--depth:${n.depth}" data-job="${n.id}">
      <div class="vt-video">${n.video_url
        ? playerHtml(n, { models, compact: true, autoplay: false })
        : html`<div class="player empty small"><span class="badge ${cls}">${label}</span></div>`}</div>
      <div class="vt-info small">
        <div><strong>${title}</strong> <span class="badge ${cls}">${label}</span>
          ${edit ? html` <span class="chip" title="${edit.fallbackReason || ''}">${edit.strategy === 'native' ? 'нативная правка' : 'новая генерация'}${edit.fallbackReason ? ' (запасной вариант)' : ''}</span>` : ''}</div>
        ${edit ? html`<div class="vt-instr">«${edit.instruction}»</div>` : ''}
        <div class="muted">${n.params.resolution} · ${n.params.aspectRatio} · ${n.params.duration} с · ≈ $${Number(n.est_cost_usd).toFixed(3)}${n.gen_time_ms ? ` · ${Math.round(n.gen_time_ms / 1000)} с` : ''}${n.batch_id ? ` · пачка #${n.batch_id}` : ''}</div>
        ${n.error ? html`<div class="err-text">${n.error}</div>` : ''}
        ${n.status === 'done' && n.video_url ? html`<div class="row" style="gap:6px;margin-top:2px">${reviewBadge(n)}${actions ? starsHtml(n.rating) : starsHtml(n.rating, { interactive: false })}</div>` : ''}
        ${actions ? html`<div class="row" style="gap:6px;margin-top:4px">
          ${n.status === 'done' && n.review_status !== 'approved' ? html`<button class="btn-sm" data-act="approve" title="Одобрить: это видео пойдёт в экспорт">✓ Одобрить</button>` : ''}
          ${n.status === 'done' && n.review_status === 'approved' ? html`<button class="btn-sm btn-ghost" data-act="unapprove">Снять одобрение</button>` : ''}
          ${n.status === 'done' ? html`<button class="btn-sm" data-act="edit">✎ Поправить</button>` : ''}
          ${['failed', 'canceled'].includes(n.status) ? html`<button class="btn-sm" data-act="retry">Повторить</button>` : ''}
          ${['queued', 'submitted', 'processing'].includes(n.status) ? html`<button class="btn-sm btn-ghost" data-act="cancel">Отменить</button>` : ''}
        </div>` : ''}
      </div>
    </div>`;
}

/** One tree as a column of versions, indented by depth. */
export function treeHtml(root, { models, actions = true } = {}) {
  return html`<div class="vt">${flatten(root).map((n) => nodeHtml(n, { models, actions }))}</div>`;
}
