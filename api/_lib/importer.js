// Exercise JSON import: validation, slug generation, change diff.

export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const KNOWN_FIELDS = ['name', 'description', 'instructions', 'muscle_groups', 'back_issue_restrictions'];

export function slugify(name) {
  return String(name ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** 'erector_spinae' -> 'erector spinae' */
export function humanizeMuscle(m) {
  return String(m).replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Deterministic JSON (sorted keys) for change comparison. */
export function stableStringify(v) {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}

const isNonEmptyString = (v) => typeof v === 'string' && v.trim().length > 0;

/**
 * Validates and normalizes one exercise object.
 * Returns { data, errors, warnings } — data is null when there are errors.
 */
export function validateExercise(obj, { requireAll = true } = {}) {
  const errors = [];
  const warnings = [];
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { data: null, errors: ['ожидается объект упражнения'], warnings };
  }
  const data = {};
  for (const f of ['name', 'description', 'instructions']) {
    if (!(f in obj) && !requireAll) continue;
    if (!isNonEmptyString(obj[f])) errors.push(`поле "${f}" обязательно и должно быть непустой строкой`);
    else data[f] = obj[f].trim();
  }

  if (obj.muscle_groups != null) {
    if (!Array.isArray(obj.muscle_groups)) errors.push('"muscle_groups" должно быть массивом строк');
    else {
      const bad = obj.muscle_groups.filter((m) => !isNonEmptyString(m));
      if (bad.length) errors.push('"muscle_groups" содержит пустые или нестроковые значения');
      else data.muscle_groups = [...new Set(obj.muscle_groups.map((m) => m.trim()))];
    }
  } else if (requireAll) data.muscle_groups = [];

  if (obj.back_issue_restrictions != null) {
    if (!Array.isArray(obj.back_issue_restrictions)) errors.push('"back_issue_restrictions" должно быть массивом');
    else {
      const list = [];
      obj.back_issue_restrictions.forEach((r, i) => {
        const where = `back_issue_restrictions[${i}]`;
        if (!r || typeof r !== 'object' || Array.isArray(r)) return errors.push(`${where}: ожидается объект`);
        if (!isNonEmptyString(r.recommendation)) errors.push(`${where}: нет "recommendation" (текст требований к технике)`);
        for (const k of ['issue_type', 'restriction_level']) {
          if (r[k] != null && typeof r[k] !== 'string') errors.push(`${where}: "${k}" должно быть строкой`);
          else if (!isNonEmptyString(r[k])) warnings.push(`${where}: не указано "${k}"`);
        }
        list.push({ ...r, recommendation: typeof r.recommendation === 'string' ? r.recommendation.trim() : r.recommendation });
      });
      data.back_issue_restrictions = list;
    }
  } else if (requireAll) data.back_issue_restrictions = [];

  return { data: errors.length ? null : data, errors, warnings };
}

/**
 * Parses an import payload (one object or array) into per-item reports.
 * Each item: { index, label, slug, data, raw, errors, warnings }.
 */
export function parseImport(payload) {
  const list = Array.isArray(payload) ? payload : [payload];
  const seen = new Map();
  return list.map((raw, i) => {
    const index = i + 1;
    const name = raw && typeof raw === 'object' && typeof raw.name === 'string' ? raw.name.trim() : '';
    const { data, errors, warnings } = validateExercise(raw);
    let slug = name ? slugify(name) : '';
    if (name && !slug) errors.push('из "name" не получается slug (нужны латинские буквы или цифры)');
    if (slug && seen.has(slug)) {
      errors.push(`дублирует упражнение #${seen.get(slug)} (одинаковый slug "${slug}")`);
    } else if (slug) seen.set(slug, index);
    return {
      index,
      label: `#${index}${name ? ` «${name}»` : ''}`,
      slug,
      data: errors.length ? null : data,
      raw,
      errors,
      warnings,
    };
  });
}

function extraFields(raw) {
  const out = {};
  for (const [k, v] of Object.entries(raw || {})) if (!KNOWN_FIELDS.includes(k)) out[k] = v;
  return out;
}

/** Lists field-level changes between an existing DB row and incoming normalized data. */
export function diffExercise(existing, incoming, incomingRaw) {
  const changes = [];
  for (const f of KNOWN_FIELDS) {
    const before = existing[f] ?? (f === 'muscle_groups' || f === 'back_issue_restrictions' ? [] : '');
    const after = incoming[f];
    if (stableStringify(before) !== stableStringify(after)) changes.push({ field: f, before, after });
  }
  const beforeExtra = extraFields(existing.raw_json);
  const afterExtra = extraFields(incomingRaw);
  for (const k of new Set([...Object.keys(beforeExtra), ...Object.keys(afterExtra)])) {
    if (stableStringify(beforeExtra[k]) !== stableStringify(afterExtra[k])) {
      changes.push({ field: k, before: beforeExtra[k] ?? null, after: afterExtra[k] ?? null });
    }
  }
  return changes;
}

/** Text of {{safety_notes}}: one requirement per restriction recommendation. */
export function safetyNotes(restrictions) {
  return (restrictions || []).map((r) => r?.recommendation).filter(isNonEmptyString);
}
