import { apiUrl } from './apiConfig';

async function requestJson(url, options = {}) {
  const res = await fetch(apiUrl(url), options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || data.detail || `Request failed (${res.status})`);
  }
  return data;
}

export function fetchHealth() {
  return requestJson('/api/health/');
}

const HOME_CACHE_KEY = 'primestream:home-feed:v1';
const PROVIDERS_CACHE_KEY = 'primestream:providers:v1';

export function getCachedHomeFeed() {
  try {
    const raw = localStorage.getItem(HOME_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.featured) && Array.isArray(parsed.shelves)) {
      return parsed;
    }
  } catch {
    // Ignore storage read errors
  }
  return null;
}

export function getCachedProviders() {
  try {
    const raw = localStorage.getItem(PROVIDERS_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length) return parsed;
  } catch {
    // Ignore storage read errors
  }
  return null;
}

export async function fetchProviders() {
  const data = await requestJson('/api/providers/');
  try {
    if (Array.isArray(data?.providers) && data.providers.length) {
      localStorage.setItem(PROVIDERS_CACHE_KEY, JSON.stringify(data.providers));
    }
  } catch {
    // Ignore quota errors
  }
  return data;
}

export async function fetchHomeFeed() {
  const data = await requestJson('/api/tmdb/home/');
  try {
    if (Array.isArray(data?.featured) || Array.isArray(data?.shelves)) {
      localStorage.setItem(HOME_CACHE_KEY, JSON.stringify(data));
    }
  } catch {
    // Ignore quota errors
  }
  return data;
}

export function searchTmdb(query, apiKey = '') {
  const params = new URLSearchParams({ query, type: 'multi', apiKey });
  return requestJson(`/api/tmdb/search/?${params.toString()}`);
}

const detailsCache = new Map();
const seasonCache = new Map();
const subtitlesCache = new Map();

export function getCachedTmdbDetails(id, type = 'movie', apiKey = '') {
  return detailsCache.get(`${type}:${id}:${apiKey}`) || null;
}

export async function fetchTmdbDetails(id, type = 'movie', apiKey = '') {
  const key = `${type}:${id}:${apiKey}`;
  if (detailsCache.has(key)) return detailsCache.get(key);
  const params = new URLSearchParams({ id, type, apiKey });
  const data = await requestJson(`/api/tmdb/details/?${params.toString()}`);
  detailsCache.set(key, data);
  return data;
}

export function getCachedTmdbSeason(id, season = 1, apiKey = '') {
  return seasonCache.get(`${id}:${season}:${apiKey}`) || null;
}

export async function fetchTmdbSeason(id, season = 1, apiKey = '') {
  const key = `${id}:${season}:${apiKey}`;
  if (seasonCache.has(key)) return seasonCache.get(key);
  const params = new URLSearchParams({ id, season: String(season), apiKey });
  const data = await requestJson(`/api/tmdb/season/?${params.toString()}`);
  seasonCache.set(key, data);
  return data;
}

export function runScraperTest(payload) {
  return requestJson('/api/test/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export async function fetchOpenSubtitles({ tmdbId, mediaType = 'movie', season, episode }) {
  if (!tmdbId) return { subtitles: [] };
  const key = `v2:${mediaType}:${tmdbId}:${season || ''}:${episode || ''}`;
  if (subtitlesCache.has(key)) return subtitlesCache.get(key);
  const params = new URLSearchParams({ tmdbId: String(tmdbId), mediaType, v: '2' });
  if (mediaType === 'tv' && season) params.set('season', String(season));
  if (mediaType === 'tv' && episode) params.set('episode', String(episode));
  const data = await requestJson(`/api/subtitles/?${params.toString()}`);
  subtitlesCache.set(key, data);
  return data;
}

function isUsableTranslation(text) {
  const s = String(text || '').trim();
  if (!s) return false;
  const upper = s.toUpperCase();
  return !upper.includes('MYMEMORY WARNING') && !upper.includes('QUERY LENGTH LIMIT');
}

async function tryChromeBuiltinTranslate(texts, sourceLang, targetLang) {
  if (typeof self === 'undefined' || !self.Translator?.create || !self.Translator?.availability) {
    return null;
  }
  try {
    const avail = await self.Translator.availability({
      sourceLanguage: sourceLang,
      targetLanguage: targetLang,
    });
    if (avail !== 'available') return null;
    const translator = await self.Translator.create({
      sourceLanguage: sourceLang,
      targetLanguage: targetLang,
    });
    const out = [];
    for (const txt of texts) {
      const clean = String(txt || '').replace(/\n/g, ' ').trim();
      out.push(clean ? (await translator.translate(clean)).trim() : '');
    }
    return out;
  } catch {
    return null;
  }
}

async function translateViaClientMyMemory(texts, indices, sourceLang, targetLang) {
  const out = new Array(texts.length).fill('');
  let pos = 0;
  while (pos < indices.length) {
    const batchIndices = [];
    const batchLines = [];
    let chars = 0;
    while (pos < indices.length) {
      const idx = indices[pos];
      const line = String(texts[idx] || '').replace(/\n/g, ' ').trim();
      if (!line) {
        pos += 1;
        continue;
      }
      if (batchLines.length && (chars + line.length + 5 > 380 || batchLines.length >= 6)) {
        break;
      }
      batchIndices.push(idx);
      batchLines.push(line);
      chars += line.length + 5;
      pos += 1;
    }
    if (!batchLines.length) break;

    let resolved = false;
    try {
      const q = batchLines.join(' ||| ');
      const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(
        q
      )}&langpair=${encodeURIComponent(`${sourceLang}|${targetLang}`)}`;
      const res = await fetch(url);
      if (res.ok) {
        const json = await res.json();
        const blob = json?.responseData?.translatedText || '';
        const parts = blob.split('|||').map((p) => p.trim());
        if (parts.length === batchIndices.length && parts.every(isUsableTranslation)) {
          batchIndices.forEach((origIdx, i) => {
            out[origIdx] = parts[i];
          });
          resolved = true;
        }
      }
    } catch {
      // Fallback per line below
    }

    if (!resolved) {
      await Promise.all(
        batchIndices.map(async (origIdx, i) => {
          try {
            const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(
              batchLines[i]
            )}&langpair=${encodeURIComponent(`${sourceLang}|${targetLang}`)}`;
            const res = await fetch(url);
            if (!res.ok) return;
            const json = await res.json();
            const tr = json?.responseData?.translatedText || '';
            if (isUsableTranslation(tr)) {
              out[origIdx] = tr.trim();
            }
          } catch {
            // Ignore failed cue
          }
        })
      );
    }
  }
  return out;
}

export async function translateTexts({ texts, sourceLang = 'en', targetLang }) {
  const src = String(sourceLang || 'en').slice(0, 2).toLowerCase();
  const tgt = String(targetLang || 'hi').slice(0, 2).toLowerCase();
  if (!Array.isArray(texts) || !texts.length || src === tgt) {
    return { translations: Array.isArray(texts) ? texts : [] };
  }

  const onDevice = await tryChromeBuiltinTranslate(texts, src, tgt);
  if (onDevice && onDevice.some(Boolean)) {
    return { translations: onDevice };
  }

  let results = new Array(texts.length).fill('');
  try {
    const serverRes = await requestJson('/api/translate/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ texts, sourceLang: src, targetLang: tgt }),
    });
    if (Array.isArray(serverRes?.translations)) {
      results = serverRes.translations.map((t) => (isUsableTranslation(t) ? String(t).trim() : ''));
    }
  } catch {
    // Fallback to client CORS translator below
  }

  const missingIndices = [];
  texts.forEach((txt, idx) => {
    if (String(txt || '').trim() && !results[idx]) {
      missingIndices.push(idx);
    }
  });

  if (missingIndices.length) {
    const clientOut = await translateViaClientMyMemory(texts, missingIndices, src, tgt);
    missingIndices.forEach((idx) => {
      if (clientOut[idx]) results[idx] = clientOut[idx];
    });
  }

  return { translations: results };
}
