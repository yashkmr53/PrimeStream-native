import { nativeFetch } from '../native/httpClient';
import { getCachedProvidersMetaSync, listProviders } from './providerManager';
import { probeStreamUrl, runProvidersBatch } from './scraperEngine';
import {
  fetchOpenSubtitlesData,
  getTmdbDetails,
  getTmdbHomeFeed,
  getTmdbSeasonEpisodes,
  searchTmdbItems,
  translateCueTexts,
} from './tmdbService';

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

export async function searchTmdb(query, apiKey = '') {
  const results = await searchTmdbItems(String(query || '').trim(), 'multi', apiKey);
  return { results };
}

export function getCachedTmdbDetails(id, type = 'movie', apiKey = '') {
  return detailsCache.get(`${type}:${id}:${apiKey}`) || null;
}

export async function fetchTmdbDetails(id, type = 'movie', apiKey = '') {
  const key = `${type}:${id}:${apiKey}`;
  if (detailsCache.has(key)) return detailsCache.get(key);
  const data = await getTmdbDetails(String(id), type, apiKey);
  detailsCache.set(key, data);
  return data;
}

export function getCachedTmdbSeason(id, season = 1, apiKey = '') {
  return seasonCache.get(`${id}:${season}:${apiKey}`) || null;
}

export async function fetchTmdbSeason(id, season = 1, apiKey = '') {
  const key = `${id}:${season}:${apiKey}`;
  if (seasonCache.has(key)) return seasonCache.get(key);
  const episodes = await getTmdbSeasonEpisodes(String(id), Number(season), apiKey);
  const data = { episodes };
  seasonCache.set(key, data);
  return data;
}

export function runScraperTest(payload) {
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

  const p = runProvidersBatch({
    providerIds,
    tmdbId,
    mediaType,
    season,
    episode,
    timeoutMs: 6000,
    probeStreams: false,
  })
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

export function probeStream(url, headers = {}) {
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

export async function fetchSubtitleVtt(url, headers = {}) {
  if (!url) return '';
  const res = await nativeFetch(url, { headers, timeoutMs: 12000 });
  if (!res.ok) return '';
  const raw = (await res.text())
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
  if (raw.trimStart().startsWith('WEBVTT')) {
    return raw;
  }
  const converted = raw.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
  return `WEBVTT\n\n${converted}`;
}

export async function translateTexts({ texts, sourceLang = 'en', targetLang }) {
  const translations = await translateCueTexts({ texts, sourceLang, targetLang });
  return { translations };
}
