import { useEffect, useRef, useState } from 'react';
import CleanTrailer from './CleanTrailer';
import { BookmarkIcon, PlayIcon, StarIcon, VolumeOffIcon, VolumeOnIcon } from './Icons';
import { isInWatchLater } from '../storage';

export default function HeroCarousel({
  items,
  pausedExternal = false,
  watchlist = [],
  onToggleWatchLater,
  onSelectTitle,
  onWatch,
}) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [trailerMuted, setTrailerMuted] = useState(true);
  const [readyTrailerKey, setReadyTrailerKey] = useState(null);
  const [trailerMountArmed, setTrailerMountArmed] = useState(false);
  const [brokenIds, setBrokenIds] = useState(() => new Set());
  const touchStartX = useRef(null);

  useEffect(() => {
    setReadyTrailerKey(null);
    if (pausedExternal) {
      setTrailerMountArmed(false);
      return undefined;
    }
    setTrailerMountArmed(false);
    const t = setTimeout(() => setTrailerMountArmed(true), 450);
    return () => clearTimeout(t);
  }, [activeIndex, pausedExternal]);

  useEffect(() => {
    if (!items.length || paused) return undefined;
    const active = items[activeIndex];
    const delayMs = active?.trailerKey ? 22000 : 6500;
    const timer = setInterval(() => {
      setActiveIndex((prev) => (prev + 1) % items.length);
    }, delayMs);
    return () => clearInterval(timer);
  }, [items, activeIndex, paused]);

  useEffect(() => {
    if (activeIndex >= items.length) setActiveIndex(0);
  }, [items.length, activeIndex]);

  if (!items.length) return null;

  const current = items[activeIndex];
  const goPrev = () => setActiveIndex((prev) => (prev - 1 + items.length) % items.length);
  const goNext = () => setActiveIndex((prev) => (prev + 1) % items.length);

  return (
    <section
      className="atv-hero"
      aria-roledescription="carousel"
      aria-label="Featured releases"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      onTouchStart={(e) => {
        touchStartX.current = e.touches[0]?.clientX ?? null;
      }}
      onTouchEnd={(e) => {
        if (touchStartX.current == null) return;
        const delta = (e.changedTouches[0]?.clientX ?? 0) - touchStartX.current;
        touchStartX.current = null;
        if (Math.abs(delta) > 45) {
          if (delta < 0) goNext();
          else goPrev();
        }
      }}
    >
      <div className="atv-hero-slides">
        {items.map((item, idx) => {
          const total = items.length;
          const isActive = idx === activeIndex;
          const isAdjacent =
            total <= 3 ||
            idx === (activeIndex + 1) % total ||
            idx === (activeIndex - 1 + total) % total;
          const imgSrc =
            (isActive || isAdjacent) && !brokenIds.has(item.id)
              ? item.backdropUrl || item.posterUrl
              : null;
          const isSlideTrailerReady =
            isActive && !pausedExternal && Boolean(item.trailerKey) && readyTrailerKey === item.trailerKey;

          return (
            <div
              key={`${item.mediaType}-${item.id}`}
              className={`atv-hero-slide ${isActive ? 'active' : ''} ${
                isSlideTrailerReady ? 'trailer-ready' : ''
              }`}
              aria-hidden={!isActive}
            >
              {isActive && trailerMountArmed && !pausedExternal && item.trailerKey && (
                <CleanTrailer
                  trailerKey={item.trailerKey}
                  title={item.title}
                  muted={trailerMuted}
                  onReadyChange={(ready) =>
                    setReadyTrailerKey(ready ? item.trailerKey : null)
                  }
                />
              )}
              {imgSrc && (
                <img
                  src={imgSrc}
                  alt=""
                  className="atv-hero-img"
                  loading={isActive ? 'eager' : 'lazy'}
                  decoding="async"
                  onError={() =>
                    setBrokenIds((prev) => {
                      const next = new Set(prev);
                      next.add(item.id);
                      return next;
                    })
                  }
                />
              )}
            </div>
          );
        })}
      </div>

      <div className="atv-hero-scrim" />

      <button
        type="button"
        className="atv-arrow atv-arrow-left"
        onClick={goPrev}
        aria-label="Previous featured title"
      >
        ‹
      </button>
      <button
        type="button"
        className="atv-arrow atv-arrow-right"
        onClick={goNext}
        aria-label="Next featured title"
      >
        ›
      </button>

      <div className="atv-hero-inner">
        <div className="atv-hero-copy">
          <div className="atv-hero-kicker">
            <span className="atv-pill-badge">
              {current.mediaType === 'tv' ? 'Featured Series' : 'Featured Film'}
            </span>
            {current.year && <span>{current.year}</span>}
            {current.rating ? (
              <span className="pv-rating">
                <StarIcon size={12} /> {current.rating}
              </span>
            ) : null}
          </div>

          <h1 className="atv-hero-title">{current.title}</h1>
          {current.overview && <p className="atv-hero-overview">{current.overview}</p>}

          <div className="atv-hero-cta">
            <button
              type="button"
              className="pv-watch-btn"
              onClick={() =>
                onWatch({
                  title: current.title,
                  logoUrl: current.logoUrl || null,
                  posterUrl: current.posterUrl || null,
                  backdropUrl: current.backdropUrl || null,
                  year: current.year || '',
                  runtime: current.runtime || 0,
                  rating: current.rating ?? null,
                  overview: current.overview || '',
                  mediaType: current.mediaType,
                  tmdbId: String(current.id),
                  season: current.mediaType === 'tv' ? 1 : null,
                  episode: current.mediaType === 'tv' ? 1 : null,
                  subtitle: current.mediaType === 'tv' ? 'Season 1 • Episode 1' : current.year || '',
                })
              }
            >
              <PlayIcon size={15} />
              <span>{current.mediaType === 'tv' ? 'Watch S1 E1' : 'Watch Now'}</span>
            </button>
            <button
              type="button"
              className="atv-secondary-btn"
              onClick={() => onSelectTitle(current)}
            >
              More Info
            </button>
            {onToggleWatchLater && (
              <button
                type="button"
                className={`atv-mute-btn ${
                  isInWatchLater(watchlist, current.id, current.mediaType) ? 'saved' : ''
                }`}
                onClick={() => onToggleWatchLater(current)}
                aria-label={
                  isInWatchLater(watchlist, current.id, current.mediaType)
                    ? 'Remove from Watch Later'
                    : 'Save to Watch Later'
                }
                title={
                  isInWatchLater(watchlist, current.id, current.mediaType)
                    ? 'Saved to Watch Later'
                    : 'Save to Watch Later'
                }
              >
                <BookmarkIcon
                  size={16}
                  filled={isInWatchLater(watchlist, current.id, current.mediaType)}
                />
              </button>
            )}
            {current.trailerKey && (
              <button
                type="button"
                className="atv-mute-btn"
                onClick={() => setTrailerMuted((prev) => !prev)}
                aria-label={trailerMuted ? 'Unmute trailer' : 'Mute trailer'}
                title={trailerMuted ? 'Unmute trailer' : 'Mute trailer'}
              >
                {trailerMuted ? <VolumeOffIcon size={16} /> : <VolumeOnIcon size={16} />}
              </button>
            )}
          </div>
        </div>

        <div className="atv-thumb-rail" role="tablist" aria-label="Choose featured title">
          {items.map((item, idx) => {
            const thumbSrc = !brokenIds.has(`t-${item.id}`)
              ? item.backdropUrl || item.posterUrl
              : null;
            const isActive = idx === activeIndex;
            return (
              <button
                key={`thumb-${item.mediaType}-${item.id}`}
                type="button"
                role="tab"
                aria-selected={isActive}
                aria-label={item.title}
                className={`atv-thumb-btn ${isActive ? 'active' : ''}`}
                onClick={() => setActiveIndex(idx)}
              >
                {thumbSrc ? (
                  <img
                    src={thumbSrc}
                    alt=""
                    onError={() =>
                      setBrokenIds((prev) => {
                        const next = new Set(prev);
                        next.add(`t-${item.id}`);
                        return next;
                      })
                    }
                  />
                ) : (
                  <span className="atv-thumb-fallback">{item.title}</span>
                )}
                <span className="atv-thumb-progress" />
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
