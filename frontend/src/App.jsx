import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  clearRecentSearches,
  loadRecentSearches,
  rankAndDedupeItems,
  removeRecentSearch,
  saveRecentSearch,
} from './utils/fuzzySearch';
import {
  fetchHomeFeed,
  fetchProviders,
  fetchTmdbDetails,
  fetchTmdbSeason,
  getCachedHomeFeed,
  getCachedProviders,
  getPrefetchedStreams,
  runScraperTest,
  searchTmdb,
} from './api';
import Navbar from './components/Navbar';
import HeroCarousel from './components/HeroCarousel';
import MediaShelf from './components/MediaShelf';
import SearchResults from './components/SearchResults';
import TitleDetail from './components/TitleDetail';
import MobileBottomNav from './components/MobileBottomNav';
import UpdateBanner from './components/UpdateBanner';

const StreamPlayer = lazy(() => import('./components/StreamPlayer'));
const SettingsModal = lazy(() => import('./components/SettingsModal'));
import { getPlatform } from './native/platform';
import { getDisabledProvidersSync } from './native/storage';
import { checkForAppUpdate, notifyNativeAppReady } from './updater';
import {
  getResumeTimeForItem,
  hydrateNativeStorage,
  loadRecentWatched,
  loadWatchLater,
  removeRecentWatched,
  removeWatchLaterItem,
  toggleWatchLaterItem,
  upsertRecentWatched,
} from './storage';

const PRIORITY_PROVIDERS = [
  'fastrion',
  'fendrix',
  'karnis',
  'vidrock',
  'hdhub4u',
  'moviebox',
  'moviesdrive',
  'movies4u',
  '4khdhub',
  'kisskh',
  'dramafull',
  'tamilmv',
  'tamilblasters',
  'tyvrel',
  'maelith',
  'nyxora',
  'esvyl',
  'zevran',
  'mavonyx',
  'vornix',
  'jyniq',
  'evyrith',
  'haylox',
  'brellor',
];

const PROVIDER_PERF_KEY = 'primestream_provider_perf_v1';

function readProviderPerf() {
  try {
    const raw = localStorage.getItem(PROVIDER_PERF_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function updateProviderPerf(results) {
  try {
    const perf = readProviderPerf();
    for (const res of results || []) {
      const id = res.providerId;
      if (!id) continue;
      const allStreams = res.streams || [];
      const healthyStreams = allStreams.filter((s) => s.probeOk === true);
      const hasUnprobedStreams =
        allStreams.length > 0 && allStreams.every((s) => s.probeOk === undefined);
      const bestLatency = healthyStreams.length
        ? Math.min(...healthyStreams.map((s) => Number(s.latencyMs) || 3000))
        : hasUnprobedStreams
          ? Math.min(4000, Math.max(200, Number(res.durationMs || 1800)))
          : null;
      const prev = perf[id] || { hits: 0, misses: 0, ewmaMs: 1800 };
      if (bestLatency !== null) {
        const sample = bestLatency + Math.min(4000, Number(res.durationMs || 0) * 0.25);
        perf[id] = {
          hits: prev.hits + 1,
          misses: prev.misses,
          ewmaMs: Math.round(prev.ewmaMs * 0.55 + sample * 0.45),
        };
      } else {
        perf[id] = {
          hits: prev.hits,
          misses: prev.misses + 1,
          ewmaMs: Math.min(15000, Math.round(prev.ewmaMs * 1.25 + 600)),
        };
      }
    }
    localStorage.setItem(PROVIDER_PERF_KEY, JSON.stringify(perf));
  } catch {
    // Ignore storage errors
  }
}

function getClientConnectionProfile() {
  const conn =
    typeof navigator !== 'undefined'
      ? navigator.connection || navigator.mozConnection || navigator.webkitConnection
      : null;
  if (!conn) return { tier: 'fast', downlinkMbps: 10 };
  const eff = String(conn.effectiveType || '').toLowerCase();
  const downlink = Number(conn.downlink) || 0;
  if (conn.saveData || eff === '2g' || eff === 'slow-2g' || eff === '3g' || (downlink > 0 && downlink < 4)) {
    return { tier: 'slow', downlinkMbps: downlink || 1.5 };
  }
  if (downlink > 0 && downlink < 10) {
    return { tier: 'moderate', downlinkMbps: downlink };
  }
  return { tier: 'fast', downlinkMbps: downlink || 10 };
}

const STREAM_NOISE_TOKENS = new Set([
  '1080p', '720p', '480p', '360p', '2160p', '4k', 'uhd', 'fhd', 'hd', 'sd',
  'hdr', 'hdr10', 'dv', 'dolby', 'atmos', 'vision', 'web', 'webrip', 'webdl',
  'bluray', 'bdrip', 'brrip', 'hdrip', 'dvdrip', 'cam', 'hdcam', 'ts', 'hdts',
  'x264', 'x265', 'h264', 'h265', 'hevc', 'av1', 'aac', 'ac3', 'eac3', 'dts',
  'mp4', 'mkv', 'm3u8', 'hls', 'sub', 'subs', 'subbed', 'dub', 'dubbed',
  'multi', 'dual', 'audio', 'english', 'eng', 'hindi', 'hin', 'spanish', 'spa',
  'latino', 'french', 'fre', 'german', 'ger', 'server', 'auto', 'stream',
  'direct', 'cdn', 'vip', 'fast', 'proxy', 'embed', 'source', 'backup', 'main',
  'original', 'extended', 'uncut', 'unrated', 'repack', 'proper', 'nf', 'amzn',
]);

const TITLE_STOP_WORDS = new Set(['the', 'a', 'an', 'of', 'and', 'in', 'on', 'to', 'for']);

const ROMAN_SEQUEL_MAP = {
  ii: '2',
  iii: '3',
  iv: '4',
  vi: '6',
  vii: '7',
  viii: '8',
  ix: '9',
};

function tokenizeTitle(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => ROMAN_SEQUEL_MAP[t] || t);
}

function extractReadableUrlLabel(rawUrl) {
  try {
    const pathname = new URL(String(rawUrl || '')).pathname || '';
    const segments = pathname.split('/').filter(Boolean).slice(-2);
    const cleaned = segments
      .map((seg) => decodeURIComponent(seg).replace(/\.[a-z0-9]{2,4}$/i, ''))
      .join(' ');
    const tokens = tokenizeTitle(cleaned);
    const words = tokens.filter(
      (w) =>
        /^[a-z]{3,}$/.test(w) &&
        !['master', 'index', 'playlist', 'video', 'stream', 'chunk', 'media', 'hls', 'vod', 'cdn'].includes(w)
    );
    if (words.length < 2) return '';
    // Keep sequel numbers alongside readable title words
    return tokens
      .filter((w) => words.includes(w) || /^([2-9]|1[0-9]|19\d{2}|20\d{2})$/.test(w))
      .join(' ');
  } catch {
    return '';
  }
}

function scoreStreamTitleMatch(stream, target) {
  const targetTitle = String(target?.title || '').trim();
  if (!targetTitle) return 0;

  const urlSlugLabel = extractReadableUrlLabel(stream?.url);
  const rawLabel = [
    stream?.title,
    stream?.name,
    stream?.description,
    stream?.behaviorHints?.filename,
    urlSlugLabel,
  ]
    .filter(Boolean)
    .join(' ');
  if (!rawLabel.trim()) return 0;

  // TV Season / Episode verification when episode markers appear in stream metadata
  let tvEpisodeBonus = 0;
  if (target?.mediaType === 'tv' && target?.season && target?.episode) {
    const targetS = Number(target.season);
    const targetE = Number(target.episode);
    const seMatch =
      rawLabel.match(/\bs(\d{1,2})[\s._-]*e(\d{1,3})\b/i) ||
      rawLabel.match(/\b(\d{1,2})x(\d{1,3})\b/i) ||
      rawLabel.match(/\bseason[\s._-]*(\d{1,2})[\s._-]*episode[\s._-]*(\d{1,3})\b/i);
    if (seMatch) {
      const streamS = Number(seMatch[1]);
      const streamE = Number(seMatch[2]);
      if (streamS !== targetS || streamE !== targetE) {
        return -25000;
      }
      tvEpisodeBonus = 2000;
    }
  }

  const targetYear = Number(String(target?.year || '').slice(0, 4)) || 0;
  const yearMatches = rawLabel.match(/\b(19\d{2}|20\d{2})\b/g) || [];
  const streamYears = yearMatches.map(Number);

  if (targetYear && streamYears.length && !streamYears.some((y) => Math.abs(y - targetYear) <= 1)) {
    return -25000;
  }

  const providerTokens = new Set([
    ...tokenizeTitle(stream?.providerName),
    ...tokenizeTitle(stream?.providerId),
  ]);

  const rawTokens = tokenizeTitle(rawLabel).filter(
    (t) =>
      !STREAM_NOISE_TOKENS.has(t) &&
      !providerTokens.has(t) &&
      !/^(19\d{2}|20\d{2})$/.test(t) &&
      !/^\d+(mb|gb|kbps|mbps|bit)$/.test(t) &&
      !/^s\d{1,2}e\d{1,3}$/i.test(t)
  );

  // Generic labels like "1080p Auto" or "Server 1" carry no alphabetical title words; treat as neutral.
  const alphaStreamWords = rawTokens.filter((t) => !TITLE_STOP_WORDS.has(t) && /[a-z]/.test(t));
  if (!alphaStreamWords.length) return tvEpisodeBonus;

  const meaningfulStreamTokens = rawTokens.filter((t) => !TITLE_STOP_WORDS.has(t));
  const targetAllTokens = tokenizeTitle(targetTitle).filter((t) => !TITLE_STOP_WORDS.has(t));
  const targetTokens = targetAllTokens.length ? targetAllTokens : tokenizeTitle(targetTitle);
  if (!targetTokens.length) return tvEpisodeBonus;

  // Guard sequel numbers (e.g. "2" / "II" in "Bad Boys 2" vs "Bad Boys" or "Bad Boys 3")
  const isSequelNum = (t) => /^([2-9]|1[0-9])$/.test(t);
  const targetSequelNums = targetTokens.filter(isSequelNum);
  const streamSequelNums = meaningfulStreamTokens.filter(isSequelNum);
  if (targetSequelNums.length && !targetSequelNums.every((n) => streamSequelNums.includes(n))) {
    return -25000;
  }
  if (!targetSequelNums.length && streamSequelNums.length) {
    return -25000;
  }

  const targetSet = new Set(targetTokens);
  const streamSet = new Set(meaningfulStreamTokens);
  let matched = 0;
  for (const t of targetSet) {
    if (streamSet.has(t)) matched += 1;
  }

  const targetCoverage = matched / targetSet.size;
  const streamCoverage = matched / streamSet.size;

  if (matched === 0 || targetCoverage < 0.5) {
    return -25000;
  }
  if (targetCoverage >= 0.99 && streamCoverage >= 0.5) {
    return 5000 + tvEpisodeBonus;
  }
  return 1500 + tvEpisodeBonus;
}

function scoreStreamForBrowser(stream, target = null) {
  const url = (stream.url || '').toLowerCase();
  const quality = String(stream.quality || '').toLowerCase();
  const isHls = /\.m3u8(\?|$)/.test(url);
  const { tier } = getClientConnectionProfile();

  let score = typeof stream.rankScore === 'number' ? stream.rankScore : 0;
  score += scoreStreamTitleMatch(stream, target);
  if (typeof stream.rankScore !== 'number') {
    if (stream.probeOk === true) {
      score += 20000 + Math.max(0, 6000 - Math.min(6000, Number(stream.latencyMs) || 3000));
    } else if (stream.probeOk === false) {
      score -= 10000;
    }
    if (isHls) score += 320;
    else if (/\.mp4(\?|$)/.test(url)) score += 300;
    else if (/\.mkv(\?|$)/.test(url)) score -= 400;
  }

  if (tier === 'slow') {
    if (isHls) score += 450;
    if (quality.includes('720') || quality.includes('480')) score += 240;
    else if (quality.includes('1080')) score += 110;
    else if (!isHls && (quality.includes('2160') || quality.includes('4k'))) score -= 500;
  } else if (tier === 'moderate') {
    if (isHls) score += 260;
    if (quality.includes('1080')) score += 170;
    else if (quality.includes('720')) score += 140;
    else if (!isHls && (quality.includes('2160') || quality.includes('4k'))) score -= 160;
  } else {
    if (isHls) score += 120;
    if (quality.includes('1080')) score += 80;
    else if (quality.includes('2160') || quality.includes('4k')) score += 65;
    else if (quality.includes('720')) score += 55;
  }
  return score;
}

function readUrlState() {
  const params = new URLSearchParams(window.location.search);
  return {
    q: params.get('q') || '',
    type: params.get('type') === 'tv' ? 'tv' : params.get('type') === 'movie' ? 'movie' : '',
    id: params.get('id') || '',
    watch: params.get('watch') === '1',
    s: Math.max(1, Number(params.get('s')) || 1),
    e: Math.max(1, Number(params.get('e')) || 1),
  };
}

function writeUrlState(next, replace = false) {
  const params = new URLSearchParams();
  if (next.q) params.set('q', next.q);
  if (next.type && next.id) {
    params.set('type', next.type);
    params.set('id', String(next.id));
  }
  if (next.watch && next.type && next.id) {
    params.set('watch', '1');
    if (next.type === 'tv') {
      params.set('s', String(next.s || 1));
      params.set('e', String(next.e || 1));
    }
  }
  const qs = params.toString();
  const targetUrl = qs ? `/?${qs}` : '/';
  const currentUrl = window.location.pathname + window.location.search;
  if (currentUrl === targetUrl) return;
  if (replace) {
    window.history.replaceState(null, '', targetUrl);
  } else {
    window.history.pushState(null, '', targetUrl);
  }
}

export default function App() {
  const [providers, setProviders] = useState(() => getCachedProviders() || []);
  const [selectedProvider, setSelectedProvider] = useState('auto');

  const [homeFeed, setHomeFeed] = useState(
    () => getCachedHomeFeed() || { featured: [], shelves: [] }
  );
  const [homeLoading, setHomeLoading] = useState(() => !getCachedHomeFeed());
  const [homeError, setHomeError] = useState('');

  const [query, setQuery] = useState(() => readUrlState().q);
  const [submittedQuery, setSubmittedQuery] = useState(() => readUrlState().q);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [hasSearched, setHasSearched] = useState(() => Boolean(readUrlState().q));
  const [recentSearches, setRecentSearches] = useState(() => loadRecentSearches());
  const [suggestions, setSuggestions] = useState([]);
  const [suggesting, setSuggesting] = useState(false);
  const suggestSeqRef = useRef(0);

  const [selectedTitle, setSelectedTitle] = useState(null);
  const [installPromptEvent, setInstallPromptEvent] = useState(null);
  const [updateInfo, setUpdateInfo] = useState(null);
  const [updateStatusMsg, setUpdateStatusMsg] = useState('');
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [applyingUpdate, setApplyingUpdate] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [homeCategory, setHomeCategory] = useState('home'); // 'home' | 'movies' | 'series'
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const searchInputRef = useRef(null);

  const [playerTarget, setPlayerTarget] = useState(null);
  const [pipMode, setPipMode] = useState(null); // null | 'native' | 'mini'
  const [playerEpisodes, setPlayerEpisodes] = useState([]);
  const [recentWatched, setRecentWatched] = useState(() => loadRecentWatched());
  const [watchlist, setWatchlist] = useState(() => loadWatchLater());
  const [streams, setStreams] = useState([]);
  const [activeStreamIndex, setActiveStreamIndex] = useState(0);
  const [loadingStreams, setLoadingStreams] = useState(false);
  const [streamError, setStreamError] = useState('');
  const [remainingBatchProviders, setRemainingBatchProviders] = useState([]);

  const playbackSessionRef = useRef(0);
  const providersRef = useRef([]);
  const selectedProviderRef = useRef('auto');
  const selectedTitleRef = useRef(null);
  const pipModeRef = useRef(null);
  const recentWatchedRef = useRef(recentWatched);
  const playerTargetRef = useRef(playerTarget);
  const hasSearchedRef = useRef(hasSearched);
  const mobileSearchOpenRef = useRef(mobileSearchOpen);
  providersRef.current = providers;
  selectedProviderRef.current = selectedProvider;
  selectedTitleRef.current = selectedTitle;
  pipModeRef.current = pipMode;
  recentWatchedRef.current = recentWatched;
  playerTargetRef.current = playerTarget;
  hasSearchedRef.current = hasSearched;
  mobileSearchOpenRef.current = mobileSearchOpen;

  const buildProviderQueue = useCallback((mediaType) => {
    const sel = selectedProviderRef.current;
    if (sel !== 'auto') return [sel];
    const list = providersRef.current;
    const disabled = new Set(getDisabledProvidersSync());
    const eligibleProviders = list.filter(
      (p) => !disabled.has(p.id) && (!p.supportedTypes?.length || p.supportedTypes.includes(mediaType))
    );
    const directMap = new Map(eligibleProviders.map((p) => [p.id, p.directIdMatch !== false]));
    const eligible = eligibleProviders.map((p) => p.id);

    const perf = readProviderPerf();
    const priorityIdx = new Map(PRIORITY_PROVIDERS.map((id, i) => [id, i]));
    const ordered = [...eligible].sort((a, b) => {
      const pa = perf[a];
      const pb = perf[b];
      const da = directMap.get(a) ? 0 : 2500;
      const db = directMap.get(b) ? 0 : 2500;
      const sa = (pa && pa.hits > 0 ? pa.ewmaMs + pa.misses * 350 : 99999) + da;
      const sb = (pb && pb.hits > 0 ? pb.ewmaMs + pb.misses * 350 : 99999) + db;
      if (sa !== sb) return sa - sb;
      const ia = priorityIdx.has(a) ? priorityIdx.get(a) : 999;
      const ib = priorityIdx.has(b) ? priorityIdx.get(b) : 999;
      return ia - ib;
    });
    return ordered.length ? ordered : ['brellor'];
  }, []);

  const scanBatch = useCallback(async (batchIds, target, sessionId, replaceExisting, keepLoadingOnEmpty = false) => {
    setLoadingStreams(true);
    setStreamError('');
    let streamedEarly = false;
    const providerNames = new Map(providersRef.current.map((p) => [p.id, p.name]));

    try {
      const data = await runScraperTest({
        providerIds: batchIds,
        tmdbId: target.tmdbId,
        mediaType: target.mediaType,
        season: target.season,
        episode: target.episode,
        targetTitle: target.title,
        timeoutMs: 6500,
        probeStreams: false,
        onProviderResult: (res) => {
          if (playbackSessionRef.current !== sessionId) return;
          const quickStreams = (res.streams || []).map((s) => ({
            ...s,
            providerId: res.providerId,
            providerName: providerNames.get(res.providerId) || res.providerId,
          }));
          if (!quickStreams.length) return;
          quickStreams.sort((a, b) => scoreStreamForBrowser(b, target) - scoreStreamForBrowser(a, target));
          if (!replaceExisting) {
            setStreams((prev) => {
              const seen = new Set(prev.map((s) => s.url));
              const extras = quickStreams.filter((s) => !seen.has(s.url));
              return extras.length ? [...prev, ...extras] : prev;
            });
            return;
          }
          if (streamedEarly || scoreStreamTitleMatch(quickStreams[0], target) <= 0) return;
          streamedEarly = true;
          setStreams(quickStreams);
          setActiveStreamIndex(0);
          setLoadingStreams(false);
        },
      });

      if (playbackSessionRef.current !== sessionId) return [];

      updateProviderPerf(data.results || []);

      const rawStreams =
        Array.isArray(data.rankedStreams) && data.rankedStreams.length
          ? data.rankedStreams
          : (data.results || []).flatMap((res) =>
              (res.streams || []).map((s) => ({ ...s, providerId: res.providerId }))
            );

      const incoming = rawStreams.map((s) => ({
        ...s,
        providerName: providerNames.get(s.providerId) || s.providerId,
      }));

      incoming.sort((a, b) => scoreStreamForBrowser(b, target) - scoreStreamForBrowser(a, target));

      if (incoming.length) {
        if ((replaceExisting && streamedEarly) || !replaceExisting) {
          setStreams((prev) => {
            const seen = new Set(prev.map((s) => s.url));
            const extras = incoming.filter((s) => !seen.has(s.url));
            return extras.length ? [...prev, ...extras] : prev;
          });
        } else {
          setStreams(incoming);
          setActiveStreamIndex(0);
        }
      }
      return incoming;
    } catch (err) {
      if (playbackSessionRef.current === sessionId) {
        setStreamError(err.message);
      }
      return [];
    } finally {
      if (playbackSessionRef.current === sessionId && !(keepLoadingOnEmpty && !streamedEarly)) {
        setLoadingStreams(false);
      }
    }
  }, []);

  const startPlayback = useCallback(
    async (target, skipUrlPush = false) => {
      if (document.pictureInPictureElement) {
        document.exitPictureInPicture?.().catch(() => {});
      }
      setPipMode(null);
      const sessionId = ++playbackSessionRef.current;
      const resumeSec =
        typeof target.initialTime === 'number'
          ? target.initialTime
          : getResumeTimeForItem(
              recentWatchedRef.current,
              target.tmdbId,
              target.mediaType,
              target.season,
              target.episode
            );
      const nextTarget = { ...target, initialTime: resumeSec };
      setPlayerTarget(nextTarget);
      setStreams([]);
      setActiveStreamIndex(0);
      setStreamError('');

      setRecentWatched(
        upsertRecentWatched({
          id: target.tmdbId,
          mediaType: target.mediaType,
          title: target.title,
          posterUrl: target.posterUrl || null,
          backdropUrl: target.backdropUrl || null,
          logoUrl: target.logoUrl || null,
          year: target.year || '',
          rating: target.rating ?? null,
          overview: target.overview || '',
          season: target.season,
          episode: target.episode,
          subtitle: target.subtitle,
          currentTime: resumeSec,
        })
      );

      if (!skipUrlPush) {
        const cur = readUrlState();
        writeUrlState({
          q: cur.q,
          type: target.mediaType,
          id: target.tmdbId,
          watch: true,
          s: target.season || 1,
          e: target.episode || 1,
        });
      }

      if (!target.logoUrl || !target.posterUrl || (target.mediaType === 'movie' && !target.runtime)) {
        fetchTmdbDetails(target.tmdbId, target.mediaType)
          .then((details) => {
            if (playbackSessionRef.current === sessionId && details) {
              setPlayerTarget((prev) =>
                prev && prev.tmdbId === target.tmdbId
                  ? {
                      ...prev,
                      title: details.title || prev.title,
                      logoUrl: details.logoUrl || prev.logoUrl,
                      posterUrl: details.posterUrl || prev.posterUrl,
                      backdropUrl: details.backdropUrl || prev.backdropUrl,
                      year: details.year || prev.year,
                      runtime: details.runtime || prev.runtime || 0,
                      rating: details.rating ?? prev.rating,
                      overview: details.overview || prev.overview,
                    }
                  : prev
              );
              setRecentWatched(
                upsertRecentWatched({
                  id: target.tmdbId,
                  mediaType: target.mediaType,
                  title: details.title || target.title,
                  posterUrl: details.posterUrl || target.posterUrl || null,
                  backdropUrl: details.backdropUrl || target.backdropUrl || null,
                  logoUrl: details.logoUrl || target.logoUrl || null,
                  year: details.year || target.year || '',
                  rating: details.rating ?? target.rating ?? null,
                  overview: details.overview || target.overview || '',
                  trailerKey: details.trailerKey || null,
                  season: target.season,
                  episode: target.episode,
                  subtitle: target.subtitle,
                })
              );
            }
          })
          .catch(() => {});
      }

      if (target.mediaType === 'tv') {
        const seasonNum = target.season || 1;
        fetchTmdbSeason(target.tmdbId, seasonNum)
          .then((res) => {
            if (playbackSessionRef.current === sessionId) {
              setPlayerEpisodes(res.episodes || []);
            }
          })
          .catch(() => {
            if (playbackSessionRef.current === sessionId) setPlayerEpisodes([]);
          });
      } else {
        setPlayerEpisodes([]);
      }

      if (!providersRef.current.length) {
        try {
          const pData = await fetchProviders();
          if (playbackSessionRef.current !== sessionId) return;
          if (Array.isArray(pData?.providers) && pData.providers.length) {
            providersRef.current = pData.providers;
            setProviders(pData.providers);
          }
        } catch {
          // Continue with fallback queue
        }
      }

      const TARGET_MIN_STREAMS = 6;
      const seenStreamUrls = new Set();
      const recordStreams = (list) => {
        for (const s of list || []) {
          if (s?.url) seenStreamUrls.add(s.url);
        }
      };

      const queue = buildProviderQueue(target.mediaType);
      const firstBatch = queue.slice(0, 8);
      let pendingQueue = queue.slice(8);
      setRemainingBatchProviders(pendingQueue);

      const prefetched = selectedProviderRef.current === 'auto' ? getPrefetchedStreams(target) : null;
      if (prefetched?.results?.length) {
        const providerNames = new Map(providersRef.current.map((p) => [p.id, p.name]));
        const cachedIncoming = prefetched.results
          .flatMap((res) =>
            (res.streams || []).map((s) => ({
              ...s,
              providerId: res.providerId,
              providerName: providerNames.get(res.providerId) || res.providerId,
            }))
          )
          .sort((a, b) => scoreStreamForBrowser(b, target) - scoreStreamForBrowser(a, target));
        const goodCachedCount = cachedIncoming.filter((s) => scoreStreamTitleMatch(s, target) >= 0).length;
        if (cachedIncoming.length && goodCachedCount > 0) {
          recordStreams(cachedIncoming);
          setStreams(cachedIncoming);
          setActiveStreamIndex(0);
          setLoadingStreams(false);
          if (goodCachedCount >= TARGET_MIN_STREAMS) {
            return;
          }
          // Keep scanning remaining priority providers in background so user has multiple sources
          const prefetchedIds = new Set(prefetched.results.map((r) => r.providerId));
          const remainingFirst = firstBatch.filter((id) => !prefetchedIds.has(id));
          if (remainingFirst.length) {
            recordStreams(await scanBatch(remainingFirst, target, sessionId, false));
          }
          if (playbackSessionRef.current !== sessionId) return;
          while (
            selectedProviderRef.current === 'auto' &&
            seenStreamUrls.size < TARGET_MIN_STREAMS &&
            pendingQueue.length > 0
          ) {
            const nextBatch = pendingQueue.slice(0, 8);
            pendingQueue = pendingQueue.slice(8);
            setRemainingBatchProviders(pendingQueue);
            recordStreams(await scanBatch(nextBatch, target, sessionId, false));
            if (playbackSessionRef.current !== sessionId) return;
          }
          return;
        }
      }

      const willAutoContinue = selectedProviderRef.current === 'auto' && pendingQueue.length > 0;
      const firstFound = await scanBatch(firstBatch, target, sessionId, true, willAutoContinue);
      if (playbackSessionRef.current !== sessionId) return;
      recordStreams(firstFound);

      while (
        selectedProviderRef.current === 'auto' &&
        seenStreamUrls.size < TARGET_MIN_STREAMS &&
        pendingQueue.length > 0
      ) {
        const nextBatch = pendingQueue.slice(0, 8);
        pendingQueue = pendingQueue.slice(8);
        setRemainingBatchProviders(pendingQueue);
        const keepLoading = seenStreamUrls.size === 0 && pendingQueue.length > 0;
        const batchFound = await scanBatch(nextBatch, target, sessionId, seenStreamUrls.size === 0, keepLoading);
        if (playbackSessionRef.current !== sessionId) return;
        recordStreams(batchFound);
      }

      if (playbackSessionRef.current === sessionId) {
        setLoadingStreams(false);
      }
    },
    [buildProviderQueue, scanBatch]
  );

  const hydrateFromUrl = useCallback(async () => {
    const url = readUrlState();

    if (url.q) {
      setQuery(url.q);
      setSubmittedQuery(url.q);
      setHasSearched(true);
      setSearching(true);
      setSearchError('');
      searchTmdb(url.q)
        .then((data) => setSearchResults(data.results || []))
        .catch((err) => setSearchError(err.message))
        .finally(() => setSearching(false));
    } else {
      setHasSearched(false);
      setSearchResults([]);
      setSubmittedQuery('');
      setQuery('');
    }

    if (url.type && url.id) {
      if (!url.watch && !pipModeRef.current) {
        playbackSessionRef.current += 1;
        setPlayerTarget(null);
        setStreams([]);
        setLoadingStreams(false);
      }

      const existing = selectedTitleRef.current;
      const hasLoadedSame =
        existing &&
        String(existing.id) === String(url.id) &&
        existing.mediaType === url.type &&
        Boolean(existing.title);

      if (!hasLoadedSame) {
        setSelectedTitle({ id: url.id, mediaType: url.type, title: '' });
      }

      try {
        const details = await fetchTmdbDetails(url.id, url.type);
        if (!hasLoadedSame) {
          setSelectedTitle(details);
        }
        if (url.watch) {
          startPlayback(
            {
              title: details.title,
              logoUrl: details.logoUrl || null,
              mediaType: details.mediaType,
              tmdbId: String(details.id),
              season: details.mediaType === 'tv' ? url.s : null,
              episode: details.mediaType === 'tv' ? url.e : null,
              subtitle:
                details.mediaType === 'tv'
                  ? `Season ${url.s} • Episode ${url.e}`
                  : details.year || '',
            },
            true
          );
        }
      } catch {
        // Keep existing or stub safely
      }
    } else {
      setSelectedTitle(null);
      if (!pipModeRef.current) {
        playbackSessionRef.current += 1;
        setPlayerTarget(null);
        setStreams([]);
        setLoadingStreams(false);
      }
    }
  }, [startPlayback]);

  useEffect(() => {
    let active = true;

    const loadInitialData = () => {
      const providersDone = fetchProviders()
        .then((data) => {
          if (!active) return;
          const list = data.providers || [];
          providersRef.current = list;
          setProviders(list);
        })
        .catch(() => {})
        .finally(() => {
          if (active) hydrateFromUrl();
        });

      const homeDone = fetchHomeFeed()
        .then((data) => {
          if (!active) return;
          setHomeError('');
          setHomeFeed({ featured: data.featured || [], shelves: data.shelves || [] });
        })
        .catch((err) => {
          if (active) setHomeError(err.message);
        })
        .finally(() => {
          if (active) setHomeLoading(false);
        });

      return Promise.allSettled([providersDone, homeDone]);
    };

    Promise.race([
      hydrateNativeStorage(),
      new Promise((resolve) => setTimeout(resolve, 1000)),
    ]).then(() => {
      if (!active) return;
      setRecentWatched(loadRecentWatched());
      setWatchlist(loadWatchLater());
      loadInitialData();
    });

    const bootSafetyTimer = setTimeout(() => {
      if (active) setHomeLoading(false);
    }, 16000);
    notifyNativeAppReady();
    checkForAppUpdate()
      .then((res) => {
        if (active && res?.updateAvailable) {
          setUpdateInfo(res);
        }
      })
      .catch(() => {});

    let capBackHandle = null;
    if (getPlatform() === 'capacitor') {
      import('@capacitor/app')
        .then(({ App: CapApp }) => {
          if (!active) return;
          capBackHandle = CapApp.addListener('backButton', () => {
            const backEvt = new CustomEvent('primestream:back', { cancelable: true });
            window.dispatchEvent(backEvt);
            if (backEvt.defaultPrevented) return;

            if (playerTargetRef.current && !pipModeRef.current) {
              playbackSessionRef.current += 1;
              setPlayerTarget(null);
              setStreams([]);
              setLoadingStreams(false);
              if (selectedTitleRef.current) {
                writeUrlState(
                  {
                    type: selectedTitleRef.current.mediaType,
                    id: selectedTitleRef.current.id,
                  },
                  true
                );
              } else {
                writeUrlState({}, true);
              }
              return;
            }
            if (selectedTitleRef.current) {
              setSelectedTitle(null);
              writeUrlState({}, true);
              return;
            }
            if (mobileSearchOpenRef.current) {
              setMobileSearchOpen(false);
              return;
            }
            if (hasSearchedRef.current) {
              setHasSearched(false);
              setSearchResults([]);
              setSubmittedQuery('');
              setQuery('');
              writeUrlState({}, true);
              return;
            }
            CapApp.exitApp().catch(() => {});
          });
        })
        .catch(() => {});
    }

    function handlePopState() {
      hydrateFromUrl();
    }
    function handleBeforeInstall(e) {
      e.preventDefault();
      setInstallPromptEvent(e);
    }
    function handleAppInstalled() {
      setInstallPromptEvent(null);
    }
    window.addEventListener('popstate', handlePopState);
    window.addEventListener('beforeinstallprompt', handleBeforeInstall);
    window.addEventListener('appinstalled', handleAppInstalled);
    return () => {
      active = false;
      clearTimeout(bootSafetyTimer);
      if (capBackHandle && typeof capBackHandle.then === 'function') {
        capBackHandle.then((h) => h?.remove?.()).catch(() => {});
      }
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, [hydrateFromUrl]);

  async function handleCheckUpdates() {
    if (checkingUpdates) return;
    setCheckingUpdates(true);
    setUpdateStatusMsg('');
    try {
      const res = await checkForAppUpdate();
      if (res?.updateAvailable) {
        setUpdateInfo(res);
        setUpdateStatusMsg('');
      } else {
        setUpdateStatusMsg(res?.message || 'Already up to date.');
        setTimeout(() => setUpdateStatusMsg(''), 4000);
      }
    } finally {
      setCheckingUpdates(false);
    }
  }

  async function handleApplyUpdate() {
    if (!updateInfo?.applyUpdate || applyingUpdate) return;
    const isPlayingVideo = Array.from(document.querySelectorAll('video')).some(
      (v) => !v.paused && !v.ended && v.readyState > 2
    );
    if (isPlayingVideo || (playerTarget && !pipMode)) return;
    setApplyingUpdate(true);
    setUpdateStatusMsg('');
    try {
      await updateInfo.applyUpdate();
    } catch (err) {
      setApplyingUpdate(false);
      const detail = String(err?.message || err || '').trim();
      setUpdateStatusMsg(detail ? `Update failed: ${detail}` : 'Update installation failed.');
      setTimeout(() => setUpdateStatusMsg(''), 6000);
    }
  }

  function handleDismissUpdate() {
    setUpdateInfo(null);
    setUpdateStatusMsg('');
  }

  async function handleInstallApp() {
    if (!installPromptEvent) return;
    installPromptEvent.prompt();
    await installPromptEvent.userChoice.catch(() => {});
    setInstallPromptEvent(null);
  }

  const localSearchCatalog = useMemo(() => {
    const out = [];
    const seen = new Set();
    const push = (item) => {
      if (!item?.id || !item?.title) return;
      const mt = item.mediaType === 'tv' ? 'tv' : 'movie';
      const k = `${mt}:${item.id}`;
      if (seen.has(k)) return;
      seen.add(k);
      out.push({ ...item, mediaType: mt });
    };
    (homeFeed?.featured || []).forEach(push);
    (homeFeed?.shelves || []).forEach((s) => (s.items || []).forEach(push));
    (recentWatched || []).forEach(push);
    (watchlist || []).forEach(push);
    return out;
  }, [homeFeed, recentWatched, watchlist]);

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      suggestSeqRef.current += 1;
      setSuggestions([]);
      setSuggesting(false);
      return undefined;
    }

    const seq = ++suggestSeqRef.current;
    const instantLocal = rankAndDedupeItems(trimmed, [], localSearchCatalog, 6);
    setSuggestions(instantLocal);
    setSuggesting(true);

    const timer = setTimeout(async () => {
      try {
        const data = await searchTmdb(trimmed);
        if (suggestSeqRef.current !== seq) return;
        const merged = rankAndDedupeItems(
          trimmed,
          data?.results || [],
          localSearchCatalog,
          7
        );
        setSuggestions(merged);
      } catch {
        // Keep instant local fuzzy matches on transient failure
      } finally {
        if (suggestSeqRef.current === seq) {
          setSuggesting(false);
        }
      }
    }, 220);

    return () => clearTimeout(timer);
  }, [query, localSearchCatalog]);

  async function handleSearch(overrideQuery) {
    const trimmed = (typeof overrideQuery === 'string' ? overrideQuery : query).trim();
    if (!trimmed) return;

    setQuery(trimmed);
    setRecentSearches(saveRecentSearch(trimmed));
    setSuggestions([]);
    setSuggesting(false);

    if (!pipModeRef.current) {
      playbackSessionRef.current += 1;
      setPlayerTarget(null);
    }
    setSelectedTitle(null);
    setHasSearched(true);
    setSubmittedQuery(trimmed);
    setSearching(true);
    setSearchError('');
    writeUrlState({ q: trimmed });

    try {
      const data = await searchTmdb(trimmed);
      setSearchResults(
        rankAndDedupeItems(trimmed, data?.results || [], localSearchCatalog, 15)
      );
    } catch (err) {
      const fallback = rankAndDedupeItems(trimmed, [], localSearchCatalog, 15);
      if (fallback.length) {
        setSearchResults(fallback);
      } else {
        setSearchError(err.message);
        setSearchResults([]);
      }
    } finally {
      setSearching(false);
    }
  }

  function handleSelectTitle(item) {
    setSelectedTitle(item);
    writeUrlState({
      q: hasSearched ? submittedQuery : '',
      type: item.mediaType,
      id: item.id,
    });
    window.scrollTo(0, 0);
  }

  function handleToggleWatchLater(item) {
    const { list } = toggleWatchLaterItem(item);
    setWatchlist(list);
  }

  function handleRemoveRecent(item) {
    setRecentWatched(removeRecentWatched(item.id, item.mediaType));
  }

  function handleRemoveWatchLater(item) {
    setWatchlist(removeWatchLaterItem(item.id, item.mediaType));
  }

  const handlePlayerProgress = useCallback(({ currentTime, duration }) => {
    const cur = playerTargetRef.current;
    if (!cur) return;
    setRecentWatched(
      upsertRecentWatched({
        id: cur.tmdbId,
        mediaType: cur.mediaType,
        title: cur.title,
        posterUrl: cur.posterUrl || null,
        backdropUrl: cur.backdropUrl || null,
        logoUrl: cur.logoUrl || null,
        year: cur.year || '',
        rating: cur.rating ?? null,
        overview: cur.overview || '',
        season: cur.season,
        episode: cur.episode,
        subtitle: cur.subtitle,
        currentTime,
        duration,
      })
    );
  }, []);

  async function handleLoadMoreSources() {
    if (!playerTarget || !remainingBatchProviders.length) return;
    const sessionId = playbackSessionRef.current;
    const nextBatch = remainingBatchProviders.slice(0, 6);
    setRemainingBatchProviders((prev) => prev.slice(6));
    await scanBatch(nextBatch, playerTarget, sessionId, streams.length === 0);
  }

  function handleClosePlayer() {
    if (document.pictureInPictureElement) {
      document.exitPictureInPicture?.().catch(() => {});
    }
    playbackSessionRef.current += 1;
    const target = playerTarget;
    setPipMode(null);
    setPlayerTarget(null);
    setStreams([]);
    setLoadingStreams(false);
    if (selectedTitle) {
      writeUrlState(
        {
          q: hasSearched ? submittedQuery : '',
          type: selectedTitle.mediaType,
          id: selectedTitle.id,
        },
        true
      );
    } else if (target) {
      writeUrlState({ q: hasSearched ? submittedQuery : '' }, true);
    }
  }

  function handleEnterPip(kind = 'native') {
    setPipMode(kind);
    if (selectedTitle) {
      writeUrlState(
        {
          q: hasSearched ? submittedQuery : '',
          type: selectedTitle.mediaType,
          id: selectedTitle.id,
        },
        true
      );
    } else {
      writeUrlState({ q: hasSearched ? submittedQuery : '' }, true);
    }
  }

  function handleRestoreFromPip() {
    if (!playerTarget) return;
    setPipMode(null);
    writeUrlState({
      q: hasSearched ? submittedQuery : '',
      type: playerTarget.mediaType,
      id: playerTarget.tmdbId,
      watch: true,
      s: playerTarget.season || 1,
      e: playerTarget.episode || 1,
    });
  }

  function handleBackFromDetail() {
    setSelectedTitle(null);
    writeUrlState({ q: hasSearched ? submittedQuery : '' });
  }

  function handleGoHome() {
    if (!pipModeRef.current) {
      if (document.pictureInPictureElement) {
        document.exitPictureInPicture?.().catch(() => {});
      }
      playbackSessionRef.current += 1;
      setPipMode(null);
      setPlayerTarget(null);
      setStreams([]);
      setLoadingStreams(false);
    }
    setSelectedTitle(null);
    setHasSearched(false);
    setQuery('');
    setSubmittedQuery('');
    setSearchResults([]);
    setSearchError('');
    writeUrlState({});
  }

  function handleBottomNavSelect(tab) {
    if (tab === 'search') {
      setSelectedTitle(null);
      setMobileSearchOpen(true);
      window.scrollTo(0, 0);
      setTimeout(() => searchInputRef.current?.focus(), 70);
      return;
    }
    if (!pipModeRef.current) {
      playbackSessionRef.current += 1;
      setPlayerTarget(null);
    }
    setSelectedTitle(null);
    setHasSearched(false);
    setMobileSearchOpen(false);
    setHomeCategory(tab);
    writeUrlState({});
    window.scrollTo(0, 0);
  }

  const activeBottomTab = hasSearched
    ? 'search'
    : selectedTitle
    ? selectedTitle.mediaType === 'tv'
      ? 'series'
      : 'movies'
    : homeCategory;

  const visibleFeatured =
    homeCategory === 'movies'
      ? homeFeed.featured.filter((i) => i.mediaType === 'movie')
      : homeCategory === 'series'
      ? homeFeed.featured.filter((i) => i.mediaType === 'tv')
      : homeFeed.featured;

  const visibleShelves =
    homeCategory === 'movies'
      ? homeFeed.shelves.filter((s) => s.id === 'latestMovies' || s.id === 'popularMovies')
      : homeCategory === 'series'
      ? homeFeed.shelves.filter((s) => s.id === 'latestSeries' || s.id === 'popularSeries')
      : homeFeed.shelves;

  const visibleRecent =
    homeCategory === 'movies'
      ? recentWatched.filter((i) => i.mediaType === 'movie')
      : homeCategory === 'series'
      ? recentWatched.filter((i) => i.mediaType === 'tv')
      : recentWatched;

  const visibleWatchlist =
    homeCategory === 'movies'
      ? watchlist.filter((i) => i.mediaType === 'movie')
      : homeCategory === 'series'
      ? watchlist.filter((i) => i.mediaType === 'tv')
      : watchlist;

  const isNativeMobileApp = getPlatform() === 'capacitor';
  const hideDetailChrome = isNativeMobileApp && Boolean(selectedTitle);
  const isPlayerFullActive = Boolean(playerTarget && !pipMode);

  return (
    <div
      className={`pv-app ${isNativeMobileApp ? 'pv-native-shell' : ''} ${
        hideDetailChrome ? 'pv-native-detail' : ''
      } ${isPlayerFullActive ? 'pv-player-active' : ''}`}
    >
      {!hideDetailChrome && (
        <Navbar
          query={query}
          setQuery={setQuery}
          searching={searching}
          onSearch={handleSearch}
          onSelectSuggestion={(item) => {
            if (item?.title) {
              setRecentSearches(saveRecentSearch(query.trim() || item.title));
            }
            handleSelectTitle(item);
          }}
          suggestions={suggestions}
          suggesting={suggesting}
          recentSearches={recentSearches}
          onSelectRecentSearch={(term) => handleSearch(term)}
          onRemoveRecentSearch={(term) => setRecentSearches(removeRecentSearch(term))}
          onClearRecentSearches={() => setRecentSearches(clearRecentSearches())}
          onGoHome={() => {
            setHomeCategory('home');
            setMobileSearchOpen(false);
            handleGoHome();
          }}
          showHomePill={hasSearched || Boolean(selectedTitle)}
          canInstall={Boolean(installPromptEvent)}
          onInstallApp={handleInstallApp}
          onCheckUpdates={handleCheckUpdates}
          checkingUpdates={checkingUpdates}
          onOpenSettings={() => setSettingsOpen(true)}
          searchInputRef={searchInputRef}
          mobileSearchOpen={mobileSearchOpen}
          setMobileSearchOpen={setMobileSearchOpen}
        />
      )}

      {!hasSearched && !selectedTitle && (
        <main className="atv-home">
          {homeLoading ? (
            <div className="pv-home-empty">
              <div className="pv-spinner" />
              <p style={{ marginTop: 14 }}>Loading latest movies and series...</p>
            </div>
          ) : homeError && !homeFeed.shelves.length ? (
            <div className="pv-home-empty">
              <h2>Setup Required</h2>
              <p>{homeError}</p>
              <button
                type="button"
                className="pv-settings-primary-btn"
                style={{ marginTop: 14 }}
                onClick={() => setSettingsOpen(true)}
              >
                Open Settings
              </button>
            </div>
          ) : (
            <>
              <HeroCarousel
                items={visibleFeatured.length ? visibleFeatured : homeFeed.featured}
                pausedExternal={Boolean(playerTarget)}
                watchlist={watchlist}
                onToggleWatchLater={handleToggleWatchLater}
                onSelectTitle={handleSelectTitle}
                onWatch={startPlayback}
              />
              <div className="atv-shelves-wrap">
                {visibleRecent.length > 0 && (
                  <MediaShelf
                    title="Recently Watched"
                    items={visibleRecent}
                    showProgress
                    onSelectTitle={handleSelectTitle}
                    onRemoveItem={handleRemoveRecent}
                  />
                )}
                {visibleWatchlist.length > 0 && (
                  <MediaShelf
                    title="Watch Later"
                    items={visibleWatchlist}
                    onSelectTitle={handleSelectTitle}
                    onRemoveItem={handleRemoveWatchLater}
                  />
                )}
                {visibleShelves.map((shelf) => (
                  <MediaShelf
                    key={shelf.id}
                    title={shelf.title}
                    items={shelf.items}
                    onSelectTitle={handleSelectTitle}
                  />
                ))}
              </div>
            </>
          )}
        </main>
      )}

      {hasSearched && !selectedTitle && (
        <SearchResults
          query={submittedQuery}
          results={searchResults}
          searching={searching}
          error={searchError}
          onSelectTitle={handleSelectTitle}
        />
      )}

      {selectedTitle && (
        <TitleDetail
          item={selectedTitle}
          providers={providers}
          selectedProvider={selectedProvider}
          setSelectedProvider={setSelectedProvider}
          watchlist={watchlist}
          recentWatched={recentWatched}
          onToggleWatchLater={handleToggleWatchLater}
          onSelectTitle={handleSelectTitle}
          trailerSuspended={Boolean(playerTarget)}
          onBack={handleBackFromDetail}
          onWatch={startPlayback}
        />
      )}

      {playerTarget && (
        <Suspense fallback={null}>
          <StreamPlayer
            tmdbId={playerTarget.tmdbId}
            title={playerTarget.title}
            subtitle={playerTarget.subtitle}
            logoUrl={playerTarget.logoUrl}
            mediaType={playerTarget.mediaType}
            runtime={playerTarget.runtime || 0}
            season={playerTarget.season}
            episode={playerTarget.episode}
            episodes={playerEpisodes}
            onSelectEpisode={(nextEp) => {
              const seasonNum = playerTarget.season || 1;
              startPlayback({
                ...playerTarget,
                season: seasonNum,
                episode: nextEp.episodeNumber,
                runtime: nextEp.runtime || playerTarget.runtime || 0,
                initialTime: undefined,
                subtitle: `Season ${seasonNum} • Episode ${nextEp.episodeNumber}: ${nextEp.name}`,
              });
            }}
            streams={streams}
            activeIndex={activeStreamIndex}
            onSelectIndex={setActiveStreamIndex}
            loadingStreams={loadingStreams}
            streamError={streamError}
            onLoadMoreSources={handleLoadMoreSources}
            hasMoreSources={remainingBatchProviders.length > 0}
            pipMode={pipMode}
            onEnterPip={handleEnterPip}
            onRestoreFromPip={handleRestoreFromPip}
            initialTime={playerTarget.initialTime || 0}
            onProgress={handlePlayerProgress}
            onClose={handleClosePlayer}
          />
        </Suspense>
      )}

      {(!playerTarget || Boolean(pipMode)) && !hideDetailChrome && (
        <MobileBottomNav activeTab={activeBottomTab} onSelectTab={handleBottomNavSelect} />
      )}

      <UpdateBanner
        updateInfo={updateInfo}
        statusMessage={updateStatusMsg}
        busy={applyingUpdate}
        videoActive={Boolean(playerTarget && !pipMode)}
        onApply={handleApplyUpdate}
        onDismiss={handleDismissUpdate}
      />

      {settingsOpen && (
        <Suspense fallback={null}>
          <SettingsModal
            open={settingsOpen}
            onClose={() => setSettingsOpen(false)}
            providers={providers}
            onSettingsSaved={() => {
              setHomeError('');
              setHomeLoading(true);
              fetchHomeFeed()
                .then((feed) => setHomeFeed({ featured: feed.featured || [], shelves: feed.shelves || [] }))
                .catch((err) => setHomeError(err?.message || 'Unable to load home feed.'))
                .finally(() => setHomeLoading(false));
              fetchProviders()
                .then((data) => {
                  if (Array.isArray(data?.providers) && data.providers.length) {
                    setProviders(data.providers);
                  }
                })
                .catch(() => {});
            }}
            onProvidersSynced={(nextProviders) => {
              if (Array.isArray(nextProviders) && nextProviders.length) {
                setProviders(nextProviders);
              }
            }}
            onCheckUpdates={handleCheckUpdates}
            checkingUpdates={checkingUpdates}
            updateStatusMessage={updateStatusMsg}
          />
        </Suspense>
      )}
    </div>
  );
}
