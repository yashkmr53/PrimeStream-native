const RECENT_SEARCHES_KEY = 'primestream_recent_searches_v1';
const MAX_RECENT_SEARCHES = 6;

export function normalizeSearchText(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  if (Math.abs(m - n) > 3) return 4;

  let prev = new Array(n + 1);
  let curr = new Array(n + 1);
  for (let j = 0; j <= n; j += 1) prev[j] = j;

  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j += 1) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n];
}

function subsequenceScore(query, target) {
  let qi = 0;
  let consecutive = 0;
  let bestRun = 0;
  for (let ti = 0; ti < target.length && qi < query.length; ti += 1) {
    if (query.charCodeAt(qi) === target.charCodeAt(ti)) {
      qi += 1;
      consecutive += 1;
      if (consecutive > bestRun) bestRun = consecutive;
    } else {
      consecutive = 0;
    }
  }
  if (qi < query.length) return 0;
  const density = query.length / Math.max(1, target.length);
  return 12 + bestRun * 4 + density * 20;
}

/**
 * Returns a positive relevance score if `title` fuzzily matches `rawQuery`, or 0 if not.
 */
export function scoreFuzzyMatch(rawQuery, title, year = '') {
  const q = normalizeSearchText(rawQuery);
  if (!q) return 0;
  const t = normalizeSearchText(title);
  if (!t) return 0;

  let score = 0;
  if (t === q) {
    score = 200;
  } else if (t.startsWith(q)) {
    score = 150 + Math.min(20, (q.length / t.length) * 20);
  } else if (t.includes(q)) {
    const pos = t.indexOf(q);
    score = 110 + (pos === 0 ? 15 : t[pos - 1] === ' ' ? 10 : 0);
  }

  const qTokens = q.split(' ').filter(Boolean);
  const tTokens = t.split(' ').filter(Boolean);
  const tFull = `${t} ${String(year || '').slice(0, 4)}`.trim();

  if (qTokens.length > 0 && score < 150) {
    let matchedWeight = 0;
    let totalWeight = 0;
    for (const qt of qTokens) {
      totalWeight += 1;
      if (qt.length === 4 && /^\d{4}$/.test(qt) && String(year || '').startsWith(qt)) {
        matchedWeight += 1;
        continue;
      }
      let best = 0;
      for (const tt of tTokens) {
        if (tt === qt) {
          best = 1;
          break;
        }
        if (tt.startsWith(qt)) {
          best = Math.max(best, 0.9);
          continue;
        }
        if (qt.length >= 3 && tt.includes(qt)) {
          best = Math.max(best, 0.72);
          continue;
        }
        const maxDist = qt.length >= 7 ? 2 : qt.length >= 4 ? 1 : 0;
        if (maxDist > 0) {
          const d = levenshtein(qt, tt);
          if (d <= maxDist) {
            best = Math.max(best, d === 1 ? 0.8 : 0.62);
          }
        }
      }
      matchedWeight += best;
    }

    const ratio = matchedWeight / totalWeight;
    if (ratio >= 0.6) {
      score = Math.max(score, 40 + ratio * 75);
    }
  }

  if (score === 0 && q.length >= 4) {
    const wholeDist = levenshtein(q.replace(/\s+/g, ''), t.replace(/\s+/g, '').slice(0, q.length + 2));
    const maxWhole = q.length >= 8 ? 2 : 1;
    if (wholeDist <= maxWhole) {
      score = 48 - wholeDist * 10;
    } else {
      const sub = subsequenceScore(q.replace(/\s+/g, ''), tFull.replace(/\s+/g, ''));
      if (sub >= 26) {
        score = sub;
      }
    }
  }

  return Math.round(score * 100) / 100;
}

export function rankAndDedupeItems(rawQuery, primaryItems = [], fallbackItems = [], limit = 15) {
  const seen = new Map();
  const addItem = (item, isPrimary) => {
    if (!item?.id || !item?.title) return;
    const mediaType = item.mediaType === 'tv' ? 'tv' : 'movie';
    const key = `${mediaType}:${item.id}`;
    const fuzzy = scoreFuzzyMatch(rawQuery, item.title, item.year);
    const base = isPrimary ? 35 : 0;
    const ratingBoost = typeof item.rating === 'number' ? Math.min(12, item.rating) : 0;
    const total = fuzzy + base + ratingBoost;

    if (!isPrimary && fuzzy < 32) return;

    const existing = seen.get(key);
    if (!existing || total > existing.score) {
      seen.set(key, {
        item: { ...item, mediaType },
        score: total,
      });
    }
  };

  for (const it of primaryItems) addItem(it, true);
  for (const it of fallbackItems) addItem(it, false);

  return Array.from(seen.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((entry) => entry.item);
}

export function loadRecentSearches() {
  try {
    const raw = localStorage.getItem(RECENT_SEARCHES_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((s) => typeof s === 'string' && s.trim()).slice(0, MAX_RECENT_SEARCHES)
      : [];
  } catch {
    return [];
  }
}

export function saveRecentSearch(rawQuery) {
  const clean = String(rawQuery || '').trim();
  if (!clean) return loadRecentSearches();
  const lower = clean.toLowerCase();
  const next = [
    clean,
    ...loadRecentSearches().filter((s) => s.toLowerCase() !== lower),
  ].slice(0, MAX_RECENT_SEARCHES);
  try {
    localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors
  }
  return next;
}

export function removeRecentSearch(rawQuery) {
  const lower = String(rawQuery || '').trim().toLowerCase();
  const next = loadRecentSearches().filter((s) => s.toLowerCase() !== lower);
  try {
    localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors
  }
  return next;
}

export function clearRecentSearches() {
  try {
    localStorage.removeItem(RECENT_SEARCHES_KEY);
  } catch {
    // Ignore storage errors
  }
  return [];
}
