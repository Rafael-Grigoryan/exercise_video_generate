// Small review widgets shared by the review screen, compare grid and the exercise card.
import { api } from '../api.js';
import { html, toast } from '../ui.js';

export const REVIEW = {
  pending: ['badge-muted', 'не проверено'],
  approved: ['badge-ok', '✓ одобрено'],
  rejected: ['badge-err', '✕ отклонено'],
};

export const reviewBadge = (job) => {
  const [cls, label] = REVIEW[job.review_status] || REVIEW.pending;
  return html`<span class="badge ${cls}">${label}</span>`;
};

/** Five clickable stars (data-rate="1..5"); clicking the current rating clears it. */
export const starsHtml = (rating, { interactive = true } = {}) => html`<span class="stars ${interactive ? 'interactive' : ''}" title="Оценка 1–5">${[1, 2, 3, 4, 5].map((n) => (interactive
  ? html`<button type="button" class="star ${n <= (rating || 0) ? 'on' : ''}" data-rate="${n}" aria-label="Оценка ${n}">★</button>`
  : html`<span class="star ${n <= (rating || 0) ? 'on' : ''}">★</span>`))}</span>`;

/** Saves review fields. Returns the updated job (also published to other open views). */
export async function saveReview(job, patch) {
  const { job: updated, demoted_job_id: demoted } = await api(`/jobs/${job.id}/review`, { method: 'POST', body: patch });
  window.dispatchEvent(new CustomEvent('job', { detail: updated })); // same event as job-runner's publishJob
  if (demoted) toast(`Одобрение снято с прежнего видео #${demoted} (одно одобренное на упражнение и ракурс)`, 'info', 5000);
  return { job: updated, demoted };
}

/** Rating click from a [data-rate] button: same value again → clear. */
export const nextRating = (current, clicked) => (Number(current) === clicked ? null : clicked);
