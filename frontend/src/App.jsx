import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchHomeFeed,
  fetchProviders,
  fetchTmdbDetails,
  fetchTmdbSeason,
  runScraperTest,
  searchTmdb,
} from './api';
import Navbar from './components/Navbar';
import HeroCarousel from './components/HeroCarousel';
import MediaShelf from './components/MediaShelf';
import SearchResults from './components/SearchResults';
import TitleDetail from './components/TitleDetail';
import StreamPlayer from './components/StreamPlayer';
import MobileBottomNav from './components/MobileBottomNav';

const PRIORITY_PROVIDERS = [
  'brellor',
  'haylox',
  'fendrix',
  'karnis',
  'evyrith',
  'maelith',
  'nyxora',
  'esvyl',
  'fastrion',
  'tyvrel',
  'zevran',
  'mavonyx',
  'vornix',
  'jyniq',
];

function scoreStreamForBrowser(stream) {
  const url = (stream.url || '').toLowerCase();
  const quality = String(stream.quality || '').toLowerCase();
  let score = 0;
  if (/\.mp4(\?|$)/.test(url)) score += 100;
  else if (/\.m3u8(\?|$)/.test(url)) score += 90;
  else if (/\.mkv(\?|$)/.test(url)) score += 10;
  if (quality.includes('1080')) score += 30;
  else if (quality.includes('2160') || quality.includes('4k')) score += 25;
  else if (quality.includes('720')) score += 20;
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
  const [providers, setProviders] = useState([]);
  const [selectedProvider, setSelectedProvider] = useState('auto');

  const [homeFeed, setHomeFeed] = useState({ featured: [], shelves: [] });
  const [homeLoading, setHomeLoading] = useState(true);
  const [homeError, setHomeError] = useState('');

  const [query, setQuery] = useState(() => readUrlState().q);
  const [submittedQuery, setSubmittedQuery] = useState(() => readUrlState().q);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [hasSearched, setHasSearched] = useState(() => Boolean(readUrlState().q));

  const [selectedTitle, setSelectedTitle] = useState(null);
  const [installPromptEvent, setInstallPromptEvent] = useState(null);
  const [homeCategory, setHomeCategory] = useState('home'); // 'home' | 'movies' | 'series'
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const searchInputRef = useRef(null);

  const [playerTarget, setPlayerTarget] = useState(null);
  const [playerEpisodes, setPlayerEpisodes] = useState([]);
  const [streams, setStreams] = useState([]);
  const [activeStreamIndex, setActiveStreamIndex] = useState(0);
  const [loadingStreams, setLoadingStreams] = useState(false);
  const [streamError, setStreamError] = useState('');
  const [remainingBatchProviders, setRemainingBatchProviders] = useState([]);

  const playbackSessionRef = useRef(0);
  const providersRef = useRef([]);
  const selectedProviderRef = useRef('auto');
  providersRef.current = providers;
  selectedProviderRef.current = selectedProvider;

  const buildProviderQueue = useCallback((mediaType) => {
    const sel = selectedProviderRef.current;
    if (sel !== 'auto') return [sel];
    const list = providersRef.current;
    const eligible = list
      .filter((p) => !p.supportedTypes?.length || p.supportedTypes.includes(mediaType))
      .map((p) => p.id);

    const prioritySet = new Set(PRIORITY_PROVIDERS);
    const ordered = [
      ...PRIORITY_PROVIDERS.filter((id) => eligible.includes(id)),
      ...eligible.filter((id) => !prioritySet.has(id)),
    ];
    return ordered.length ? ordered : ['brellor'];
  }, []);

  const scanBatch = useCallback(async (batchIds, target, sessionId, replaceExisting) => {
    setLoadingStreams(true);
    setStreamError('');

    try {
      const data = await runScraperTest({
        providerIds: batchIds,
        tmdbId: target.tmdbId,
        mediaType: target.mediaType,
        season: target.season,
        episode: target.episode,
        targetTitle: target.title,
        timeoutMs: 12000,
      });

      if (playbackSessionRef.current !== sessionId) return [];

      const providerNames = new Map(providersRef.current.map((p) => [p.id, p.name]));
      const incoming = [];
      for (const res of data.results || []) {
        for (const s of res.streams || []) {
          incoming.push({
            ...s,
            providerId: res.providerId,
            providerName: providerNames.get(res.providerId) || res.providerId,
          });
        }
      }

      incoming.sort((a, b) => scoreStreamForBrowser(b) - scoreStreamForBrowser(a));

      if (incoming.length) {
        setStreams((prev) => (replaceExisting ? incoming : [...prev, ...incoming]));
        if (replaceExisting) {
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
      if (playbackSessionRef.current === sessionId) {
        setLoadingStreams(false);
      }
    }
  }, []);

  const startPlayback = useCallback(
    async (target, skipUrlPush = false) => {
      const sessionId = ++playbackSessionRef.current;
      setPlayerTarget(target);
      setStreams([]);
      setActiveStreamIndex(0);
      setStreamError('');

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

      if (!target.logoUrl) {
        fetchTmdbDetails(target.tmdbId, target.mediaType)
          .then((details) => {
            if (playbackSessionRef.current === sessionId && details) {
              setPlayerTarget((prev) =>
                prev && prev.tmdbId === target.tmdbId
                  ? {
                      ...prev,
                      title: details.title || prev.title,
                      logoUrl: details.logoUrl || prev.logoUrl,
                    }
                  : prev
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

      const queue = buildProviderQueue(target.mediaType);
      const firstBatch = queue.slice(0, 4);
      const rest = queue.slice(4);
      setRemainingBatchProviders(rest);

      const found = await scanBatch(firstBatch, target, sessionId, true);
      if (playbackSessionRef.current !== sessionId) return;

      if (!found.length && rest.length && selectedProviderRef.current === 'auto') {
        const secondBatch = rest.slice(0, 6);
        setRemainingBatchProviders(rest.slice(6));
        await scanBatch(secondBatch, target, sessionId, true);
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
      setSelectedTitle({ id: url.id, mediaType: url.type, title: '' });
      try {
        const details = await fetchTmdbDetails(url.id, url.type);
        setSelectedTitle(details);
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
        } else {
          playbackSessionRef.current += 1;
          setPlayerTarget(null);
        }
      } catch {
        // Keep stub or fallback cleanly
      }
    } else {
      setSelectedTitle(null);
      playbackSessionRef.current += 1;
      setPlayerTarget(null);
    }
  }, [startPlayback]);

  useEffect(() => {
    fetchProviders()
      .then((data) => {
        const list = data.providers || [];
        providersRef.current = list;
        setProviders(list);
      })
      .catch(() => {})
      .finally(() => {
        hydrateFromUrl();
      });

    fetchHomeFeed()
      .then((data) => setHomeFeed({ featured: data.featured || [], shelves: data.shelves || [] }))
      .catch((err) => setHomeError(err.message))
      .finally(() => setHomeLoading(false));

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
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
      window.removeEventListener('appinstalled', handleAppInstalled);
    };
  }, [hydrateFromUrl]);

  async function handleInstallApp() {
    if (!installPromptEvent) return;
    installPromptEvent.prompt();
    await installPromptEvent.userChoice.catch(() => {});
    setInstallPromptEvent(null);
  }

  async function handleSearch() {
    const trimmed = query.trim();
    if (!trimmed) return;

    playbackSessionRef.current += 1;
    setSelectedTitle(null);
    setPlayerTarget(null);
    setHasSearched(true);
    setSubmittedQuery(trimmed);
    setSearching(true);
    setSearchError('');
    writeUrlState({ q: trimmed });

    try {
      const data = await searchTmdb(trimmed);
      setSearchResults(data.results || []);
    } catch (err) {
      setSearchError(err.message);
      setSearchResults([]);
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
  }

  async function handleLoadMoreSources() {
    if (!playerTarget || !remainingBatchProviders.length) return;
    const sessionId = playbackSessionRef.current;
    const nextBatch = remainingBatchProviders.slice(0, 6);
    setRemainingBatchProviders((prev) => prev.slice(6));
    await scanBatch(nextBatch, playerTarget, sessionId, streams.length === 0);
  }

  function handleClosePlayer() {
    playbackSessionRef.current += 1;
    const target = playerTarget;
    setPlayerTarget(null);
    setStreams([]);
    setLoadingStreams(false);
    if (selectedTitle) {
      writeUrlState({
        q: hasSearched ? submittedQuery : '',
        type: selectedTitle.mediaType,
        id: selectedTitle.id,
      });
    } else if (target) {
      writeUrlState({ q: hasSearched ? submittedQuery : '' });
    }
  }

  function handleBackFromDetail() {
    setSelectedTitle(null);
    writeUrlState({ q: hasSearched ? submittedQuery : '' });
  }

  function handleGoHome() {
    playbackSessionRef.current += 1;
    setPlayerTarget(null);
    setStreams([]);
    setLoadingStreams(false);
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
      window.scrollTo({ top: 0, behavior: 'smooth' });
      setTimeout(() => searchInputRef.current?.focus(), 70);
      return;
    }
    playbackSessionRef.current += 1;
    setPlayerTarget(null);
    setSelectedTitle(null);
    setHasSearched(false);
    setMobileSearchOpen(false);
    setHomeCategory(tab);
    writeUrlState({});
    window.scrollTo({ top: 0, behavior: 'smooth' });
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

  return (
    <div className="pv-app">
      <Navbar
        query={query}
        setQuery={setQuery}
        searching={searching}
        onSearch={handleSearch}
        onGoHome={() => {
          setHomeCategory('home');
          setMobileSearchOpen(false);
          handleGoHome();
        }}
        showHomePill={hasSearched || Boolean(selectedTitle)}
        canInstall={Boolean(installPromptEvent)}
        onInstallApp={handleInstallApp}
        searchInputRef={searchInputRef}
        mobileSearchOpen={mobileSearchOpen}
        setMobileSearchOpen={setMobileSearchOpen}
      />

      {!hasSearched && !selectedTitle && (
        <main className="atv-home">
          {homeLoading ? (
            <div className="pv-home-empty">
              <div className="pv-spinner" />
              <p style={{ marginTop: 14 }}>Loading latest movies and series...</p>
            </div>
          ) : homeError && !homeFeed.shelves.length ? (
            <div className="pv-home-empty">
              <h2>Ready to stream</h2>
              <p>Search any movie, series, or show above to start watching.</p>
            </div>
          ) : (
            <>
              <HeroCarousel
                items={visibleFeatured.length ? visibleFeatured : homeFeed.featured}
                pausedExternal={Boolean(playerTarget)}
                onSelectTitle={handleSelectTitle}
                onWatch={startPlayback}
              />
              <div className="atv-shelves-wrap">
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
          trailerSuspended={Boolean(playerTarget)}
          onBack={handleBackFromDetail}
          onWatch={startPlayback}
        />
      )}

      {playerTarget && (
        <StreamPlayer
          title={playerTarget.title}
          subtitle={playerTarget.subtitle}
          logoUrl={playerTarget.logoUrl}
          mediaType={playerTarget.mediaType}
          season={playerTarget.season}
          episode={playerTarget.episode}
          episodes={playerEpisodes}
          onSelectEpisode={(nextEp) => {
            const seasonNum = playerTarget.season || 1;
            startPlayback({
              ...playerTarget,
              season: seasonNum,
              episode: nextEp.episodeNumber,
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
          onClose={handleClosePlayer}
        />
      )}

      {!playerTarget && (
        <MobileBottomNav activeTab={activeBottomTab} onSelectTab={handleBottomNavSelect} />
      )}
    </div>
  );
}
