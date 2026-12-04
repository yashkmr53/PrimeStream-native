import { FilmIcon, HomeIcon, SearchIcon, TvIcon } from './Icons';

export default function MobileBottomNav({ activeTab, onSelectTab }) {
  const tabs = [
    { id: 'home', label: 'Home', Icon: HomeIcon },
    { id: 'movies', label: 'Movies', Icon: FilmIcon },
    { id: 'search', label: 'Search', Icon: SearchIcon },
    { id: 'series', label: 'Series', Icon: TvIcon },
  ];

  return (
    <nav className="pv-mobile-bottom-nav" aria-label="Mobile navigation">
      {tabs.map(({ id, label, Icon }) => {
        const isActive = activeTab === id;
        return (
          <button
            key={id}
            type="button"
            className={`pv-bottom-tab ${isActive ? 'active' : ''}`}
            onClick={() => onSelectTab(id)}
            aria-current={isActive ? 'page' : undefined}
          >
            <span className="pv-bottom-tab-pill">
              <Icon size={18} />
            </span>
            <span className="pv-bottom-tab-label">{label}</span>
          </button>
        );
      })}
    </nav>
  );
}
