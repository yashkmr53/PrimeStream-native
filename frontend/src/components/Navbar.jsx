import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeftIcon,
  DownloadIcon,
  PlayIcon,
  RotateIcon,
  SearchIcon,
  SlidersIcon,
  StarIcon,
} from './Icons';
import { getPlatform } from '../native/platform';

export default function Navbar({
  query,
  setQuery,
  searching,
  onSearch,
  onSelectSuggestion,
  suggestions = [],
  suggesting = false,
  recentSearches = [],
  onSelectRecentSearch,
  onRemoveRecentSearch,
  onClearRecentSearches,
  onGoHome,
  showHomePill,
  canInstall,
  onInstallApp,
  onCheckUpdates,
  checkingUpdates,
  onOpenSettings,
  searchInputRef,
  mobileSearchOpen,
  setMobileSearchOpen,
}) {
  const isNativeShell = getPlatform() !== 'web';
  const wrapRef = useRef(null);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);

  const trimmedQuery = query.trim();
  const showRecent = dropdownOpen && !trimmedQuery && recentSearches.length > 0;
  const showSuggestions =
    dropdownOpen &&
    trimmedQuery.length >= 2 &&
    (suggesting || suggestions.length > 0);
  const menuVisible = showRecent || showSuggestions;

  useEffect(() => {
    setActiveIndex(-1);
  }, [trimmedQuery, suggestions.length, recentSearches.length]);

  useEffect(() => {
    function handleOutsideClick(e) {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) {
        setDropdownOpen(false);
      }
    }
    document.addEventListener('pointerdown', handleOutsideClick);
    return () => document.removeEventListener('pointerdown', handleOutsideClick);
  }, []);

  function handleKeyDown(e) {
    if (e.key === 'Escape') {
      setDropdownOpen(false);
      setActiveIndex(-1);
      return;
    }
    const listLen = showRecent ? recentSearches.length : showSuggestions ? suggestions.length : 0;
    if (!listLen) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % listLen);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) => (prev <= 0 ? listLen - 1 : prev - 1));
    } else if (e.key === 'Enter' && activeIndex >= 0) {
      e.preventDefault();
      if (showRecent) {
        const chosen = recentSearches[activeIndex];
        setDropdownOpen(false);
        setMobileSearchOpen(false);
        onSelectRecentSearch?.(chosen);
      } else if (showSuggestions) {
        const item = suggestions[activeIndex];
        setDropdownOpen(false);
        setMobileSearchOpen(false);
        onSelectSuggestion?.(item);
      }
    }
  }

  return (
    <header className={`pv-nav ${mobileSearchOpen ? 'mobile-search-active' : ''}`}>
      <div className="pv-nav-left">
        <button type="button" className="pv-brand" onClick={onGoHome} aria-label="PrimeStream Home">
          <span className="pv-brand-mark">
            <PlayIcon size={14} />
          </span>
          <span className="pv-brand-text">
            prime<span className="pv-brand-accent">stream</span>
          </span>
        </button>
        {showHomePill && (
          <button type="button" className="pv-nav-home-btn" onClick={onGoHome}>
            Home
          </button>
        )}
      </div>

      <div className="pv-nav-right">
        {mobileSearchOpen && (
          <button
            type="button"
            className="pv-glass-btn pv-glass-icon-btn pv-mobile-only"
            onClick={() => {
              setDropdownOpen(false);
              setMobileSearchOpen(false);
            }}
            aria-label="Close search"
          >
            <ArrowLeftIcon size={16} />
          </button>
        )}

        <div className="pv-search-wrap" ref={wrapRef}>
          <form
            className="pv-search-form"
            onSubmit={(e) => {
              e.preventDefault();
              setDropdownOpen(false);
              setMobileSearchOpen(false);
              onSearch();
            }}
          >
            <input
              ref={searchInputRef}
              type="text"
              inputMode="search"
              className="pv-search-input"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setDropdownOpen(true);
              }}
              onFocus={() => setDropdownOpen(true)}
              onKeyDown={handleKeyDown}
              placeholder="Search movies, series, shows..."
              aria-label="Search movies, series, or shows"
              aria-autocomplete="list"
              aria-expanded={menuVisible}
            />
            {query && (
              <button
                type="button"
                className="pv-clear-btn"
                onClick={() => {
                  setDropdownOpen(false);
                  onGoHome();
                }}
                aria-label="Clear search"
              >
                ×
              </button>
            )}
            <button
              type="submit"
              className="pv-search-btn"
              disabled={searching}
              aria-label="Submit search"
            >
              <SearchIcon size={15} />
            </button>
          </form>

          {menuVisible && (
            <div className="pv-search-dropdown mac-glass" role="listbox">
              {showRecent && (
                <>
                  <div className="pv-search-dd-header">
                    <span>Recent Searches</span>
                    {onClearRecentSearches && (
                      <button
                        type="button"
                        className="pv-search-dd-clear"
                        onClick={onClearRecentSearches}
                      >
                        Clear
                      </button>
                    )}
                  </div>
                  {recentSearches.map((term, idx) => (
                    <div
                      key={term}
                      className={`pv-search-dd-row pv-search-dd-recent ${
                        activeIndex === idx ? 'active' : ''
                      }`}
                    >
                      <button
                        type="button"
                        className="pv-search-dd-recent-btn"
                        onClick={() => {
                          setDropdownOpen(false);
                          setMobileSearchOpen(false);
                          onSelectRecentSearch?.(term);
                        }}
                      >
                        <SearchIcon size={13} />
                        <span>{term}</span>
                      </button>
                      {onRemoveRecentSearch && (
                        <button
                          type="button"
                          className="pv-search-dd-remove"
                          onClick={(e) => {
                            e.stopPropagation();
                            onRemoveRecentSearch(term);
                          }}
                          aria-label={`Remove ${term}`}
                        >
                          ×
                        </button>
                      )}
                    </div>
                  ))}
                </>
              )}

              {showSuggestions && (
                <>
                  <div className="pv-search-dd-header">
                    <span>{suggesting && !suggestions.length ? 'Searching...' : 'Suggestions'}</span>
                  </div>
                  {suggestions.map((item, idx) => (
                    <button
                      key={`${item.mediaType}-${item.id}`}
                      type="button"
                      role="option"
                      aria-selected={activeIndex === idx}
                      className={`pv-search-dd-row pv-search-dd-item ${
                        activeIndex === idx ? 'active' : ''
                      }`}
                      onClick={() => {
                        setDropdownOpen(false);
                        setMobileSearchOpen(false);
                        onSelectSuggestion?.(item);
                      }}
                    >
                      {item.posterUrl ? (
                        <img
                          className="pv-search-dd-poster"
                          src={item.posterUrl}
                          alt=""
                          loading="lazy"
                        />
                      ) : (
                        <span className="pv-search-dd-poster pv-search-dd-no-poster" />
                      )}
                      <span className="pv-search-dd-info">
                        <span className="pv-search-dd-title">{item.title}</span>
                        <span className="pv-search-dd-meta">
                          <span>{item.mediaType === 'tv' ? 'Series' : 'Film'}</span>
                          {item.year && <span>• {item.year}</span>}
                          {item.rating ? (
                            <span className="pv-rating">
                              <StarIcon size={10} /> {item.rating}
                            </span>
                          ) : null}
                        </span>
                      </span>
                    </button>
                  ))}
                  {!suggesting && (
                    <button
                      type="button"
                      className="pv-search-dd-footer"
                      onClick={() => {
                        setDropdownOpen(false);
                        setMobileSearchOpen(false);
                        onSearch();
                      }}
                    >
                      See all results for &ldquo;{trimmedQuery}&rdquo;
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </div>

        <div className="pv-nav-icons">
          {isNativeShell && onCheckUpdates && (
            <button
              type="button"
              className="pv-glass-btn pv-glass-icon-btn"
              onClick={onCheckUpdates}
              disabled={checkingUpdates}
              aria-label="Check for Updates"
              title="Check for Updates"
            >
              <span className={checkingUpdates ? 'pv-spin-inline' : ''}>
                <RotateIcon size={15} />
              </span>
            </button>
          )}

          {canInstall && (
            <button
              type="button"
              className="pv-glass-btn pv-glass-icon-btn pv-install-btn"
              onClick={onInstallApp}
              aria-label="Install PrimeStream app"
              title="Install PrimeStream"
            >
              <DownloadIcon size={16} />
            </button>
          )}

          {onOpenSettings && (
            <button
              type="button"
              className="pv-glass-btn pv-glass-icon-btn"
              onClick={onOpenSettings}
              aria-label="Open Settings"
              title="Settings"
            >
              <SlidersIcon size={15} />
            </button>
          )}

          <button
            type="button"
            className="pv-glass-btn pv-glass-icon-btn pv-mobile-search-trigger"
            onClick={() => {
              setMobileSearchOpen(true);
              setTimeout(() => searchInputRef.current?.focus(), 60);
            }}
            aria-label="Open search"
            title="Search"
          >
            <SearchIcon size={16} />
          </button>
        </div>
      </div>
    </header>
  );
}
