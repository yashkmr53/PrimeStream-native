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
