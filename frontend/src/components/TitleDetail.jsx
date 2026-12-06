import { useEffect, useState } from 'react';
import {
  fetchTmdbDetails,
  fetchTmdbSeason,
  getCachedTmdbDetails,
  getCachedTmdbSeason,
  prefetchStreams,
} from '../api';
import CleanTrailer from './CleanTrailer';
import MediaShelf from './MediaShelf';
import {
  ArrowLeftIcon,
  BookmarkIcon,
  PlayIcon,
  StarIcon,
  VolumeOffIcon,
  VolumeOnIcon,
} from './Icons';
import { getResumeTimeForItem, isInWatchLater } from '../storage';
import { getDisabledProvidersSync } from '../native/storage';

const PREFETCH_PRIORITY = [
  'tyvrel',
  'fendrix',
  'karnis',
  'maelith',
  'nyxora',
  'esvyl',
  'fastrion',
  'zevran',
  'mavonyx',
  'vornix',
  'jyniq',
  'evyrith',
  'haylox',
];

export default function TitleDetail({
  item,
  providers,
  selectedProvider,
  setSelectedProvider,
  watchlist = [],
  recentWatched = [],
  onToggleWatchLater,
  onSelectTitle,
  trailerSuspended = false,
  onBack,
  onWatch,
}) {
  const normalizedId = String(item.id);
  const initialCached =
    (Array.isArray(item.cast) ? item : null) ||
    getCachedTmdbDetails(normalizedId, item.mediaType);

  const [details, setDetails] = useState(initialCached);
  const [loading, setLoading] = useState(!initialCached);
  const [seasonNum, setSeasonNum] = useState(initialCached?.seasons?.[0]?.seasonNumber || 1);
  const [episodes, setEpisodes] = useState(() => {
    if (initialCached?.mediaType !== 'tv') return [];
    const s = initialCached?.seasons?.[0]?.seasonNumber || 1;
    return getCachedTmdbSeason(normalizedId, s)?.episodes || [];
  });
  const [loadingEpisodes, setLoadingEpisodes] = useState(false);
  const [backdropBroken, setBackdropBroken] = useState(false);
  const [logoBroken, setLogoBroken] = useState(false);
  const [trailerMuted, setTrailerMuted] = useState(true);
  const [readyTrailerKey, setReadyTrailerKey] = useState(null);
  const [trailerArmed, setTrailerArmed] = useState(false);
  const [brokenCastIds, setBrokenCastIds] = useState(() => new Set());

  useEffect(() => {
    if (trailerSuspended) {
      setTrailerArmed(false);
      return undefined;
    }
    setTrailerArmed(false);
    const t = setTimeout(() => setTrailerArmed(true), 350);
    return () => clearTimeout(t);
  }, [normalizedId, item.mediaType, trailerSuspended]);

  useEffect(() => {
    if (trailerSuspended || !providers?.length) return undefined;
    const priorityIdx = new Map(PREFETCH_PRIORITY.map((id, i) => [id, i]));
    const disabledSet = new Set(getDisabledProvidersSync());
    const targetProviders =
      selectedProvider && selectedProvider !== 'auto'
        ? [selectedProvider]
        : providers
            .filter((p) => !disabledSet.has(p.id) && (!p.supportedTypes?.length || p.supportedTypes.includes(item.mediaType)))
            .filter((p) => p.id !== 'brellor')
            .sort((a, b) => {
              const ia = priorityIdx.has(a.id) ? priorityIdx.get(a.id) : 999;
              const ib = priorityIdx.has(b.id) ? priorityIdx.get(b.id) : 999;
              return ia - ib;
            })
            .slice(0, 6)
            .map((p) => p.id);
    if (!targetProviders.length) return undefined;

    const recentTvMatch =
      item.mediaType === 'tv'
        ? (recentWatched || []).find(
            (r) => String(r.id) === normalizedId && r.mediaType === 'tv'
          )
        : null;
    const prefetchSeason =
      item.mediaType === 'tv' ? recentTvMatch?.season || seasonNum || 1 : undefined;
    const prefetchEpisode =
      item.mediaType === 'tv' ? recentTvMatch?.episode || 1 : undefined;

    const timer = setTimeout(() => {
      prefetchStreams({
        providerIds: targetProviders,
        tmdbId: normalizedId,
        mediaType: item.mediaType,
        season: prefetchSeason,
        episode: prefetchEpisode,
      });
    }, 350);
    return () => clearTimeout(timer);
  }, [normalizedId, item.mediaType, seasonNum, providers, selectedProvider, trailerSuspended, recentWatched]);

  useEffect(() => {
    setReadyTrailerKey(null);
    const cached = getCachedTmdbDetails(normalizedId, item.mediaType);
    if (cached) {
      setDetails(cached);
      setLoading(false);
      if (cached.mediaType === 'tv' && cached.seasons?.length) {
        setSeasonNum((prev) =>
          cached.seasons.some((s) => s.seasonNumber === prev)
            ? prev
            : cached.seasons[0].seasonNumber || 1
        );
      }
      return undefined;
    }

    let cancelled = false;
    setLoading(true);
    setDetails(null);
    setEpisodes([]);
    setBackdropBroken(false);
    setLogoBroken(false);
    setTrailerMuted(true);
    setReadyTrailerKey(null);

    fetchTmdbDetails(normalizedId, item.mediaType)
      .then((data) => {
        if (cancelled) return;
        setDetails(data);
        if (data.mediaType === 'tv' && data.seasons?.length) {
          setSeasonNum(data.seasons[0].seasonNumber || 1);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [normalizedId, item.mediaType]);

  useEffect(() => {
    if (!details || details.mediaType !== 'tv') return undefined;
    const cachedSeason = getCachedTmdbSeason(String(details.id), seasonNum);
    if (cachedSeason) {
      setEpisodes(cachedSeason.episodes || []);
      setLoadingEpisodes(false);
      return undefined;
    }

    let cancelled = false;
    setLoadingEpisodes(true);
    fetchTmdbSeason(String(details.id), seasonNum)
      .then((data) => {
        if (!cancelled) setEpisodes(data.episodes || []);
      })
      .catch(() => {
        if (!cancelled) setEpisodes([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingEpisodes(false);
      });

    return () => {
      cancelled = true;
    };
  }, [details?.id, details?.mediaType, seasonNum]);

  const info = details || item;
  const backdrop = info.backdropUrl || info.posterUrl;
  const trailerKey = info.trailerKey || item.trailerKey || null;
  const cast = details?.cast || [];
  const recommendations = details?.recommendations || [];
  const saved = isInWatchLater(watchlist, info.id, info.mediaType);
  const recentMatch = (recentWatched || []).find(
    (r) => String(r.id) === normalizedId && r.mediaType === (info.mediaType === 'tv' ? 'tv' : 'movie')
  );
  const resumeSeason =
    info.mediaType === 'tv' ? recentMatch?.season || seasonNum : null;
  const resumeEpisode =
    info.mediaType === 'tv'
      ? recentMatch?.episode || episodes[0]?.episodeNumber || 1
      : null;
  const resumeTime = getResumeTimeForItem(
    recentWatched,
    normalizedId,
    info.mediaType,
    resumeSeason,
    resumeEpisode
  );
  const primaryWatchLabel =
    info.mediaType === 'tv'
      ? resumeTime > 0
        ? `Resume S${resumeSeason} E${resumeEpisode}`
        : `Watch S${resumeSeason} E${resumeEpisode}`
      : resumeTime > 0
      ? `Resume (${Math.max(1, Math.round(resumeTime / 60))}m)`
      : 'Watch Now';
  const trailerReady = Boolean(trailerKey) && readyTrailerKey === trailerKey && !trailerSuspended;

  return (
    <main className="pv-detail-page">
      <section className="pv-hero pv-detail-hero">
        <div className={`pv-detail-media ${trailerReady ? 'trailer-ready' : ''}`}>
          {trailerKey && trailerArmed && !trailerSuspended && (
            <CleanTrailer
              trailerKey={trailerKey}
              title={info.title}
              muted={trailerMuted}
              onReadyChange={(ready) =>
                setReadyTrailerKey(ready ? trailerKey : null)
              }
            />
          )}
          {backdrop && !backdropBroken && (
            <img
              className="pv-hero-backdrop"
              src={backdrop}
              alt=""
              onError={() => setBackdropBroken(true)}
            />
          )}
        </div>
        <div className="pv-detail-scrim" />

        <div className="pv-detail-topbar">
          <button type="button" className="pv-glass-btn" onClick={onBack}>
            <ArrowLeftIcon size={15} />
            <span>Back</span>
          </button>

          {trailerKey && (
            <button
              type="button"
              className="pv-glass-btn pv-glass-icon-btn"
              onClick={() => setTrailerMuted((prev) => !prev)}
              aria-label={trailerMuted ? 'Unmute trailer' : 'Mute trailer'}
              title={trailerMuted ? 'Unmute trailer' : 'Mute trailer'}
            >
              {trailerMuted ? <VolumeOffIcon size={16} /> : <VolumeOnIcon size={16} />}
            </button>
          )}
        </div>

        <div className="pv-hero-content pv-detail-bottom-info">
          {info.logoUrl && !logoBroken ? (
            <img
              className="pv-hero-logo"
              src={info.logoUrl}
              alt={info.title}
              onError={() => setLogoBroken(true)}
            />
          ) : (
            <h1 className="pv-hero-title">{info.title}</h1>
          )}

          <div className="pv-hero-meta">
            <span className="pv-prime-badge">PrimeStream</span>
            {info.rating ? (
              <span className="pv-rating">
                <StarIcon size={12} /> {info.rating}
              </span>
            ) : null}
            {info.year && <span>{info.year}</span>}
            {info.runtime ? <span>{info.runtime} min</span> : null}
            {info.genres?.length ? <span>{info.genres.slice(0, 3).join(' • ')}</span> : null}
          </div>

          <p className="pv-hero-overview">
            {info.overview || (loading ? 'Loading title details...' : 'No description available.')}
          </p>

          <div className="pv-hero-actions">
            <button
              type="button"
              className="pv-watch-btn"
              onClick={() =>
                onWatch({
                  title: info.title,
                  logoUrl: info.logoUrl || null,
                  posterUrl: info.posterUrl || null,
                  backdropUrl: info.backdropUrl || null,
                  year: info.year || '',
                  runtime: info.runtime || 0,
                  rating: info.rating ?? null,
                  overview: info.overview || '',
                  mediaType: info.mediaType,
                  tmdbId: String(info.id),
                  season: info.mediaType === 'tv' ? resumeSeason : null,
                  episode: info.mediaType === 'tv' ? resumeEpisode : null,
                  initialTime: resumeTime,
                  subtitle:
                    info.mediaType === 'tv'
                      ? `Season ${resumeSeason} • Episode ${resumeEpisode}`
                      : info.year || '',
                })
              }
            >
              <PlayIcon size={15} />
              <span>{primaryWatchLabel}</span>
            </button>

            {onToggleWatchLater && (
              <button
                type="button"
                className={`pv-glass-btn pv-watchlist-btn ${saved ? 'active' : ''}`}
                onClick={() => onToggleWatchLater(info)}
              >
                <BookmarkIcon size={15} filled={saved} />
                <span>{saved ? 'Saved' : 'Watch Later'}</span>
              </button>
            )}
          </div>
        </div>
      </section>

      {cast.length > 0 && (
        <section className="pv-cast-section" aria-label="Cast">
          <h3 className="pv-detail-subheading">Cast</h3>
          <div className="pv-cast-rail">
            {cast.map((person) => {
              const showPhoto = person.profileUrl && !brokenCastIds.has(person.id);
              const initials = person.name
                .split(/\s+/)
                .slice(0, 2)
                .map((w) => w[0]?.toUpperCase() || '')
                .join('');
              return (
                <div key={`${person.id}-${person.name}`} className="pv-cast-card">
                  <div className="pv-cast-avatar">
                    {showPhoto ? (
                      <img
                        src={person.profileUrl}
                        alt={person.name}
                        loading="lazy"
                        decoding="async"
                        onError={() =>
                          setBrokenCastIds((prev) => {
                            const next = new Set(prev);
                            next.add(person.id);
                            return next;
                          })
                        }
                      />
                    ) : (
                      <span>{initials || '?'}</span>
                    )}
                  </div>
                  <div className="pv-cast-name">{person.name}</div>
                  {person.character && <div className="pv-cast-role">{person.character}</div>}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {info.mediaType === 'tv' && (
        <section className="pv-episodes-section">
          <div className="pv-episodes-header">
            <h3 className="pv-detail-subheading">Episodes</h3>
            {details?.seasons?.length > 0 && (
              <select
                className="pv-season-select"
                value={seasonNum}
                onChange={(e) => setSeasonNum(Number(e.target.value))}
                aria-label="Select season"
              >
                {details.seasons.map((s) => (
                  <option key={s.seasonNumber} value={s.seasonNumber}>
                    {s.name || `Season ${s.seasonNumber}`} ({s.episodeCount} eps)
                  </option>
                ))}
              </select>
            )}
          </div>

          {loadingEpisodes ? (
            <p className="pv-section-sub">Loading episodes...</p>
          ) : (
            <div className="pv-episodes-list">
              {episodes.map((ep) => (
                <button
                  key={ep.episodeNumber}
                  type="button"
                  className="pv-episode-row"
                  onClick={() =>
                    onWatch({
                      title: info.title,
                      logoUrl: info.logoUrl || null,
                      posterUrl: info.posterUrl || null,
                      backdropUrl: info.backdropUrl || null,
                      year: info.year || '',
                      runtime: ep.runtime || info.runtime || 0,
                      rating: info.rating ?? null,
                      overview: info.overview || '',
                      mediaType: 'tv',
                      tmdbId: String(info.id),
                      season: seasonNum,
                      episode: ep.episodeNumber,
                      subtitle: `Season ${seasonNum} • Episode ${ep.episodeNumber}: ${ep.name}`,
                    })
                  }
                >
                  <div className="pv-ep-thumb-wrap">
                    {ep.stillUrl ? (
                      <img
                        className="pv-episode-thumb"
                        src={ep.stillUrl}
                        alt={ep.name}
                        loading="lazy"
                        decoding="async"
                      />
                    ) : (
                      <div className="pv-episode-thumb pv-episode-fallback">
                        <span>S{seasonNum} E{ep.episodeNumber}</span>
                      </div>
                    )}
                    <span className="pv-ep-num-badge">E{ep.episodeNumber}</span>
                    <span className="pv-ep-play-badge" aria-hidden="true">
                      <PlayIcon size={13} />
                    </span>
                  </div>
                  <div className="pv-episode-info">
                    <div className="pv-episode-title">
                      <span className="pv-episode-name">
                        {ep.episodeNumber}. {ep.name}
                      </span>
                      {ep.runtime ? (
                        <span className="pv-ep-runtime-pill">{ep.runtime}m</span>
                      ) : null}
                    </div>
                    {ep.overview && <div className="pv-episode-overview">{ep.overview}</div>}
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      {recommendations.length > 0 && (
        <section className="pv-recommendations-section" aria-label="More Like This">
          <MediaShelf
            title="More Like This"
            items={recommendations}
            onSelectTitle={(rec) => onSelectTitle?.(rec)}
          />
        </section>
      )}
    </main>
  );
}
