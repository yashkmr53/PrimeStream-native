import { hydrateNativeKeyToLocal, syncLocalKeyToNative } from './native/storage';

const RECENT_KEY = 'primestream_recent_v1';
const WATCHLIST_KEY = 'primestream_watchlist_v1';
const MAX_RECENT = 20;
const MAX_WATCHLIST = 60;

export async function hydrateNativeStorage() {
  await Promise.all([
    hydrateNativeKeyToLocal(RECENT_KEY),
    hydrateNativeKeyToLocal(WATCHLIST_KEY),
    hydrateNativeKeyToLocal('primestream_settings_v1'),
    hydrateNativeKeyToLocal('primestream_provider_settings_v1'),
    hydrateNativeKeyToLocal('primestream_disabled_providers_v1'),
  ]);
}

function normalizeType(mediaType) {
  return mediaType === 'tv' ? 'tv' : 'movie';
}

function readList(key) {
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeList(key, items) {
  try {
    localStorage.setItem(key, JSON.stringify(items));
    syncLocalKeyToNative(key);
  } catch {
    // Ignore storage quota or private-mode failures
  }
}

export function loadRecentWatched() {
  return readList(RECENT_KEY).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

export function upsertRecentWatched(entry) {
  if (!entry || !entry.id) return loadRecentWatched();
  const id = String(entry.id);
  const mediaType = normalizeType(entry.mediaType);
  const list = readList(RECENT_KEY);
  const existing = list.find(
    (item) => String(item.id) === id && normalizeType(item.mediaType) === mediaType
  );

  const nextTime = Math.max(0, Math.floor(entry.currentTime ?? existing?.currentTime ?? 0));
  const nextDuration = Math.max(0, Math.floor(entry.duration ?? existing?.duration ?? 0));

  const merged = {
    id,
    mediaType,
    title: entry.title || existing?.title || 'Untitled',
    year: entry.year || existing?.year || '',
    rating: entry.rating ?? existing?.rating ?? null,
    overview: entry.overview || existing?.overview || '',
    posterUrl: entry.posterUrl || existing?.posterUrl || null,
    backdropUrl: entry.backdropUrl || existing?.backdropUrl || null,
    logoUrl: entry.logoUrl || existing?.logoUrl || null,
    trailerKey: entry.trailerKey || existing?.trailerKey || null,
    season: mediaType === 'tv' ? (entry.season ?? existing?.season ?? 1) : null,
    episode: mediaType === 'tv' ? (entry.episode ?? existing?.episode ?? 1) : null,
    subtitle: entry.subtitle ?? existing?.subtitle ?? '',
    currentTime: nextTime,
    duration: nextDuration,
    progressPct:
      nextDuration > 0 ? Math.min(100, Math.round((nextTime / nextDuration) * 100)) : existing?.progressPct || 0,
    updatedAt: Date.now(),
  };

  const filtered = list.filter(
    (item) => !(String(item.id) === id && normalizeType(item.mediaType) === mediaType)
  );
  const next = [merged, ...filtered].slice(0, MAX_RECENT);
  writeList(RECENT_KEY, next);
  return next;
}

export function removeRecentWatched(id, mediaType) {
  const normId = String(id);
  const normType = normalizeType(mediaType);
  const next = readList(RECENT_KEY).filter(
    (item) => !(String(item.id) === normId && normalizeType(item.mediaType) === normType)
  );
  writeList(RECENT_KEY, next);
  return next;
}

export function getResumeTimeForItem(recentList, id, mediaType, season = null, episode = null) {
  const normId = String(id);
  const normType = normalizeType(mediaType);
  const match = (recentList || []).find(
    (item) => String(item.id) === normId && normalizeType(item.mediaType) === normType
  );
  if (!match) return 0;
  if (normType === 'tv') {
    if (season != null && Number(match.season) !== Number(season)) return 0;
    if (episode != null && Number(match.episode) !== Number(episode)) return 0;
  }
  const time = Number(match.currentTime) || 0;
  const dur = Number(match.duration) || 0;
  if (time < 15) return 0;
  if (dur > 0 && time >= dur * 0.92) return 0;
  return time;
}

export function loadWatchLater() {
  return readList(WATCHLIST_KEY).sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
}

export function isInWatchLater(watchlist, id, mediaType) {
  if (!id) return false;
  const normId = String(id);
  const normType = normalizeType(mediaType);
  return (watchlist || []).some(
    (item) => String(item.id) === normId && normalizeType(item.mediaType) === normType
  );
}

export function toggleWatchLaterItem(item) {
  if (!item || !item.id) {
    return { list: loadWatchLater(), saved: false };
  }
  const normId = String(item.id);
  const normType = normalizeType(item.mediaType);
  const current = readList(WATCHLIST_KEY);
  const exists = current.some(
    (x) => String(x.id) === normId && normalizeType(x.mediaType) === normType
  );

  let next;
  if (exists) {
    next = current.filter(
      (x) => !(String(x.id) === normId && normalizeType(x.mediaType) === normType)
    );
  } else {
    const cleanItem = {
      id: normId,
      mediaType: normType,
      title: item.title || 'Untitled',
      year: item.year || '',
      rating: item.rating ?? null,
      overview: item.overview || '',
      posterUrl: item.posterUrl || null,
      backdropUrl: item.backdropUrl || null,
      logoUrl: item.logoUrl || null,
      trailerKey: item.trailerKey || null,
      savedAt: Date.now(),
    };
    next = [cleanItem, ...current].slice(0, MAX_WATCHLIST);
  }
  writeList(WATCHLIST_KEY, next);
  return { list: next, saved: !exists };
}

export function removeWatchLaterItem(id, mediaType) {
  const normId = String(id);
  const normType = normalizeType(mediaType);
  const next = readList(WATCHLIST_KEY).filter(
    (item) => !(String(item.id) === normId && normalizeType(item.mediaType) === normType)
  );
  writeList(WATCHLIST_KEY, next);
  return next;
}
