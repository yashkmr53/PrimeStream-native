import { nativeFetch } from '../native/httpClient';
import { idbGet, idbSet } from '../native/storage';
import { getCachedProvidersMetaSync, listProviders } from './providerManager';
import {
  fetchOpenSubtitlesData,
  getTmdbDetails,
  getTmdbHomeFeed,
  getTmdbSeasonEpisodes,
  searchTmdbItems,
  translateCueTexts,
} from './tmdbService';

let scraperModPromise = null;
function loadScraperEngine() {
  if (!scraperModPromise) {
    scraperModPromise = import('./scraperEngine').catch((err) => {
      scraperModPromise = null;
      throw err;
    });
  }
  return scraperModPromise;
}

const HOME_CACHE_KEY = 'primestream:home-feed:v1';
const detailsCache = new Map();
const seasonCache = new Map();
const subtitlesCache = new Map();
const prefetchCache = new Map();
const prefetchInflight = new Map();
const PREFETCH_TTL_MS = 180_000;

export function fetchHealth() {
  return Promise.resolve({
    ok: true,
    time: new Date().toISOString(),
    mode: 'standalone',
  });
}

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
  return getCachedProvidersMetaSync();
}

export async function fetchProviders(options = {}) {
  const providers = await listProviders({ refresh: Boolean(options?.refresh) });
  return { providers };
}

export async function fetchHomeFeed() {
  const data = await getTmdbHomeFeed();
  try {
    if (Array.isArray(data?.featured) || Array.isArray(data?.shelves)) {
      localStorage.setItem(HOME_CACHE_KEY, JSON.stringify(data));
    }
  } catch {
    // Ignore quota errors
  }
  return data;
}

const searchCache = new Map();
const SEARCH_CACHE_TTL_MS = 5 * 60 * 1000;

export async function searchTmdb(query, apiKey = '') {
  const clean = String(query || '').trim();
  if (!clean) return { results: [] };
  const key = `${clean.toLowerCase()}:${apiKey}`;
  const cached = searchCache.get(key);
  if (cached && Date.now() - cached.ts < SEARCH_CACHE_TTL_MS) {
    return cached.data;
  }
  const results = await searchTmdbItems(clean, 'multi', apiKey);
  const payload = { results };
  if (searchCache.size >= 40) {
    const oldest = searchCache.keys().next().value;
    if (oldest) searchCache.delete(oldest);
  }
  searchCache.set(key, { ts: Date.now(), data: payload });
  return payload;
}

const TMDB_IDB_TTL_MS = 24 * 60 * 60 * 1000;
const TMDB_IDB_STALE_MS = 12 * 60 * 60 * 1000;

export function getCachedTmdbDetails(id, type = 'movie', apiKey = '') {
  return detailsCache.get(`${type}:${id}:${apiKey}`) || null;
}

export async function fetchTmdbDetails(id, type = 'movie', apiKey = '') {
  const key = `${type}:${id}:${apiKey}`;
  if (detailsCache.has(key)) return detailsCache.get(key);

  const idbKey = `tmdb_details:${key}`;
  const persisted = await idbGet(idbKey).catch(() => null);
  const age = persisted?.ts ? Date.now() - persisted.ts : Infinity;
  if (persisted?.data && age < TMDB_IDB_TTL_MS) {
    detailsCache.set(key, persisted.data);
    if (age > TMDB_IDB_STALE_MS) {
      getTmdbDetails(String(id), type, apiKey)
        .then((fresh) => {
          detailsCache.set(key, fresh);
          idbSet(idbKey, { ts: Date.now(), data: fresh }).catch(() => {});
        })
        .catch(() => {});
    }
    return persisted.data;
  }

  const data = await getTmdbDetails(String(id), type, apiKey);
  detailsCache.set(key, data);
  idbSet(idbKey, { ts: Date.now(), data }).catch(() => {});
  return data;
}

export function getCachedTmdbSeason(id, season = 1, apiKey = '') {
  return seasonCache.get(`${id}:${season}:${apiKey}`) || null;
}

export async function fetchTmdbSeason(id, season = 1, apiKey = '') {
  const key = `${id}:${season}:${apiKey}`;
  if (seasonCache.has(key)) return seasonCache.get(key);

  const idbKey = `tmdb_season:${key}`;
  const persisted = await idbGet(idbKey).catch(() => null);
  const age = persisted?.ts ? Date.now() - persisted.ts : Infinity;
  if (persisted?.data && age < TMDB_IDB_TTL_MS) {
    seasonCache.set(key, persisted.data);
    if (age > TMDB_IDB_STALE_MS) {
      getTmdbSeasonEpisodes(String(id), Number(season), apiKey)
        .then((episodes) => {
          const fresh = { episodes };
          seasonCache.set(key, fresh);
          idbSet(idbKey, { ts: Date.now(), data: fresh }).catch(() => {});
        })
        .catch(() => {});
    }
    return persisted.data;
  }

  const episodes = await getTmdbSeasonEpisodes(String(id), Number(season), apiKey);
  const data = { episodes };
  seasonCache.set(key, data);
  idbSet(idbKey, { ts: Date.now(), data }).catch(() => {});
  return data;
}

export async function runScraperTest(payload) {
  const { runProvidersBatch } = await loadScraperEngine();
  return runProvidersBatch(payload);
}

function prefetchKey({ tmdbId, mediaType = 'movie', season, episode }) {
  return `${mediaType}:${tmdbId}:${mediaType === 'tv' ? season || 1 : ''}:${mediaType === 'tv' ? episode || 1 : ''}`;
}

export function getPrefetchedStreams(target) {
  const key = prefetchKey(target);
  const entry = prefetchCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.ts > PREFETCH_TTL_MS) {
    prefetchCache.delete(key);
    return null;
  }
  return entry.data;
}

export function prefetchStreams({ providerIds, tmdbId, mediaType = 'movie', season, episode }) {
  if (!tmdbId || !Array.isArray(providerIds) || !providerIds.length) return Promise.resolve(null);
  const key = prefetchKey({ tmdbId, mediaType, season, episode });
  const existing = getPrefetchedStreams({ tmdbId, mediaType, season, episode });
  if (existing) return Promise.resolve(existing);
  if (prefetchInflight.has(key)) return prefetchInflight.get(key);

  const p = loadScraperEngine()
    .then(({ runProvidersBatch }) =>
      runProvidersBatch({
        providerIds,
        tmdbId,
        mediaType,
        season,
        episode,
        timeoutMs: 6000,
        probeStreams: false,
      })
    )
    .then((data) => {
      const hasStreams = (data?.results || []).some((r) => r.streams?.length);
      if (hasStreams) {
        prefetchCache.set(key, { ts: Date.now(), data });
      }
      return data;
    })
    .catch(() => null)
    .finally(() => {
      prefetchInflight.delete(key);
    });

  prefetchInflight.set(key, p);
  return p;
}

export async function probeStream(url, headers = {}) {
  const { probeStreamUrl } = await loadScraperEngine();
  return probeStreamUrl(url, headers);
}

export async function fetchOpenSubtitles({ tmdbId, mediaType = 'movie', season, episode }) {
  if (!tmdbId) return { subtitles: [] };
  const key = `v2:${mediaType}:${tmdbId}:${season || ''}:${episode || ''}`;
  if (subtitlesCache.has(key)) return subtitlesCache.get(key);
  try {
    const data = await fetchOpenSubtitlesData({ tmdbId, mediaType, season, episode });
    subtitlesCache.set(key, data);
    return data;
  } catch (err) {
    return { imdbId: '', subtitles: [], error: err?.message || String(err) };
  }
}

const vttCache = new Map();

export async function fetchSubtitleVtt(url, headers = {}) {
  if (!url) return '';
  if (vttCache.has(url)) return vttCache.get(url);
  const res = await nativeFetch(url, { headers, timeoutMs: 12000 });
  if (!res.ok) return '';
  const raw = (await res.text())
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
  const vtt = raw.trimStart().startsWith('WEBVTT')
    ? raw
    : `WEBVTT\n\n${raw.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2')}`;
  if (vttCache.size >= 24) {
    const oldestKey = vttCache.keys().next().value;
    if (oldestKey) vttCache.delete(oldestKey);
  }
  vttCache.set(url, vtt);
  return vtt;
}

export async function translateTexts({ texts, sourceLang = 'en', targetLang }) {
  const translations = await translateCueTexts({ texts, sourceLang, targetLang });
  return { translations };
}
