import { ArrowLeftIcon, DownloadIcon, PlayIcon, RotateIcon, SearchIcon, SlidersIcon } from './Icons';
import { getPlatform } from '../native/platform';

export default function Navbar({
  query,
  setQuery,
  searching,
  onSearch,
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
            onClick={() => setMobileSearchOpen(false)}
            aria-label="Close search"
          >
            <ArrowLeftIcon size={16} />
          </button>
        )}

        <form
          className="pv-search-form"
          onSubmit={(e) => {
            e.preventDefault();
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
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search movies, series, shows..."
            aria-label="Search movies, series, or shows"
          />
          {query && (
            <button
              type="button"
              className="pv-clear-btn"
              onClick={onGoHome}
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
