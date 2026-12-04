import { useRef, useState } from 'react';
import { PlayIcon, StarIcon } from './Icons';

export default function MediaShelf({ title, items, onSelectTitle }) {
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
          const posterSrc = !brokenIds.has(item.id) ? item.posterUrl : null;
          return (
            <button
              key={`${item.mediaType}-${item.id}`}
              type="button"
              className="pv-card atv-shelf-card"
              onClick={() => onSelectTitle(item)}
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
                <span className="pv-card-type">{item.mediaType === 'tv' ? 'Series' : 'Film'}</span>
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
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
}
