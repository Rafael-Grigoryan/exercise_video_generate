// Matches an image filename to an exercise slug: "back-hyperextension.jpg",
// "back-hyperextension-2.png", "Back_Hyperextension 3.webp" → "back-hyperextension".
// The longest matching slug wins ("squat-jump-1.jpg" → "squat-jump", not "squat").

export function normalizeFilename(filename) {
  return String(filename)
    .replace(/\.[^.]+$/, '')
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function matchSlug(filename, slugs) {
  const base = normalizeFilename(filename);
  let best = null;
  for (const slug of slugs) {
    if (!slug || !base.startsWith(slug)) continue;
    const rest = base.slice(slug.length);
    if ((rest === '' || rest.startsWith('-')) && (!best || slug.length > best.length)) best = slug;
  }
  return best;
}

export const isImageFile = (f) => /^image\/(jpeg|png|webp)$/.test(f.type) || /\.(jpe?g|png|webp)$/i.test(f.name);
export const isJsonFile = (f) => f.type === 'application/json' || /\.json$/i.test(f.name);
