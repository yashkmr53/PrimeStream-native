import { useState } from 'react';
import { PlayIcon, StarIcon } from './Icons';

export default function SearchResults({ query, results, searching, error, onSelectTitle }) {
  const [brokenIds, setBrokenIds] = useState(() => new Set());

  if (searching) {
    return (
      <main className="pv-home-empty">
        <div className="pv-spinner" />
        <p style={{ marginTop: 14 }}>Searching for &ldquo;{query}&rdquo;...</p>
      </main>
    );
  }

  if (error) {
    return (
      <main className="pv-home-empty">
        <p className="pv-error-text">{error}</p>
      </main>
    );
  }

  if (!results.length) {
    return (
      <main className="pv-home-empty">
        <h2>No results found</h2>
        <p>Try another movie, series, or show title.</p>
      </main>
    );
  }

  return (
    <main className="pv-results-page">
      <h2 className="pv-section-heading">
        Results for &ldquo;{query}&rdquo;
        <span className="pv-section-sub">{results.length} titles</span>
      </h2>

      <div className="pv-grid">
        {results.map((item) => {
          const posterSrc = !brokenIds.has(item.id) ? item.posterUrl : null;
          return (
            <button
              key={`${item.mediaType}-${item.id}`}
              type="button"
              className="pv-card"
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
    </main>
  );
}
