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

export function fetchProviders() {
  return requestJson('/api/providers/');
}

export function fetchHomeFeed() {
  return requestJson('/api/tmdb/home/');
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

export function translateTexts({ texts, sourceLang = 'en', targetLang }) {
  return requestJson('/api/translate/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ texts, sourceLang, targetLang }),
  });
}
