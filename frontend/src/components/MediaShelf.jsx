import { useRef, useState } from 'react';
import { PlayIcon, StarIcon } from './Icons';

export default function MediaShelf({
  title,
  items,
  showProgress = false,
  onSelectTitle,
  onRemoveItem,
}) {
  const railRef = useRef(null);
  const [brokenIds, setBrokenIds] = useState(() => new Set());

  if (!items || !items.length) return null;

  function scrollByDir(dir) {
    const el = railRef.current;
    if (!el) return;
    const distance = Math.max(260, Math.floor(el.clientWidth * 0.78));
    el.scrollBy({ left: dir * distance, behavior: 'smooth' });
  }

  return (
    <section className="atv-shelf" aria-label={title}>
      <div className="atv-shelf-header">
        <h2 className="atv-shelf-title">{title}</h2>
        <div className="atv-shelf-controls">
          <button
            type="button"
            className="atv-shelf-btn"
            onClick={() => scrollByDir(-1)}
            aria-label={`Scroll ${title} left`}
          >
            ‹
          </button>
          <button
            type="button"
            className="atv-shelf-btn"
            onClick={() => scrollByDir(1)}
            aria-label={`Scroll ${title} right`}
          >
            ›
          </button>
        </div>
      </div>

      <div className="atv-shelf-rail" ref={railRef}>
        {items.map((item) => {
          const posterSrc = !brokenIds.has(item.id)
            ? item.posterUrl || item.backdropUrl
            : null;
          const badgeText =
            showProgress && item.mediaType === 'tv' && item.season && item.episode
              ? `S${item.season} E${item.episode}`
              : item.mediaType === 'tv'
              ? 'Series'
              : 'Film';
          const progressPct =
            showProgress && typeof item.progressPct === 'number' && item.progressPct > 0
              ? Math.min(100, Math.max(4, item.progressPct))
              : 0;

          return (
            <div
              key={`${item.mediaType}-${item.id}`}
              role="button"
              tabIndex={0}
              className="pv-card atv-shelf-card"
              onClick={() => onSelectTitle(item)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onSelectTitle(item);
                }
              }}
            >
              <div className="pv-card-poster-wrap">
                {posterSrc ? (
                  <img
                    className="pv-card-poster"
                    src={posterSrc}
                    alt={item.title}
                    loading="lazy"
                    decoding="async"
                    onError={() =>
                      setBrokenIds((prev) => {
                        const next = new Set(prev);
                        next.add(item.id);
                        return next;
                      })
                    }
                  />
                ) : (
                  <div className="pv-card-no-poster">
                    <span>{item.title}</span>
                  </div>
                )}
                <div className="pv-card-scrim" />
                <span className="pv-card-type">{badgeText}</span>
                {onRemoveItem && (
                  <button
                    type="button"
                    className="pv-card-remove"
                    aria-label={`Remove ${item.title} from ${title}`}
                    title="Remove"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRemoveItem(item);
                    }}
                  >
                    ×
                  </button>
                )}
                <span className="pv-card-play" aria-hidden="true">
                  <PlayIcon size={16} />
                </span>
                <div className="pv-card-overlay-info">
                  <div className="pv-card-title">{item.title}</div>
                  <div className="pv-card-meta">
                    {item.year && <span>{item.year}</span>}
                    {item.rating ? (
                      <span className="pv-rating">
                        <StarIcon size={11} /> {item.rating}
                      </span>
                    ) : null}
                  </div>
                </div>
                {progressPct > 0 && (
                  <div className="pv-card-progress-track" aria-hidden="true">
                    <div
                      className="pv-card-progress-fill"
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
