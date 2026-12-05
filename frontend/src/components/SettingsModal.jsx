import { useEffect, useState } from 'react';
import { getAppSettings, saveAppSettings } from '../native/storage';
import {
  DEFAULT_NUVIO_PLUGINS_REPOS,
  getProviderSyncStatus,
  syncProviders,
} from '../services/providerManager';
import { getAppVersionLabel } from '../updater';

function formatSyncTime(ts) {
  if (!ts) return 'Never';
  try {
    return new Date(ts).toLocaleString();
  } catch {
    return 'Unknown';
  }
}

export default function SettingsModal({
  open,
  onClose,
  onSettingsSaved,
  onProvidersSynced,
  onCheckUpdates,
  checkingUpdates,
  updateStatusMessage,
}) {
  const [tmdbApiKey, setTmdbApiKey] = useState('');
  const [providerRepoUrl, setProviderRepoUrl] = useState('');
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncInfo, setSyncInfo] = useState({ count: 0, syncedAt: null });
  const [appVersion, setAppVersion] = useState('');
  const [feedback, setFeedback] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (!open) return;
    setFeedback('');
    setErrorMsg('');
    getAppSettings().then((cfg) => {
      setTmdbApiKey(cfg.tmdbApiKey || '');
      setProviderRepoUrl(cfg.providerRepoUrl || '');
    });
    getProviderSyncStatus().then((status) => {
      setSyncInfo({ count: status.count || 0, syncedAt: status.syncedAt || null });
    });
    getAppVersionLabel().then((ver) => setAppVersion(ver || '1.0.0'));
  }, [open]);

  if (!open) return null;

  const handleSave = async (e) => {
    e.preventDefault();
    setSaving(true);
    setFeedback('');
    setErrorMsg('');
    try {
      const saved = await saveAppSettings({ tmdbApiKey, providerRepoUrl });
      setFeedback('Settings saved locally.');
      if (onSettingsSaved) onSettingsSaved(saved);
    } catch (err) {
      setErrorMsg(err?.message || 'Failed to save settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleSyncProviders = async () => {
    setSyncing(true);
    setFeedback('');
    setErrorMsg('');
    try {
      await saveAppSettings({ tmdbApiKey, providerRepoUrl });
      const bundle = await syncProviders({ force: true, repoUrlOverride: providerRepoUrl });
      setSyncInfo({ count: bundle.providers.length, syncedAt: bundle.syncedAt });
      setFeedback(`Synced ${bundle.providers.length} providers.`);
      if (onProvidersSynced) onProvidersSynced(bundle.providers);
    } catch (err) {
      setErrorMsg(err?.message || 'Provider sync failed.');
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="pv-settings-backdrop" role="dialog" aria-modal="true" aria-label="App Settings">
      <div className="pv-settings-card mac-glass">
        <div className="pv-settings-header">
          <div>
            <h2>Settings</h2>
            <p className="pv-settings-sub">
              Standalone on-device configuration • Version {appVersion || '...'}
            </p>
          </div>
          <button type="button" className="pv-settings-close" onClick={onClose} aria-label="Close settings">
            ×
          </button>
        </div>

        <form className="pv-settings-form" onSubmit={handleSave}>
          <label className="pv-settings-field">
            <span>TMDB API Key (v3)</span>
            <input
              type="text"
              value={tmdbApiKey}
              onChange={(e) => setTmdbApiKey(e.target.value)}
              placeholder="Enter your TMDB API key"
              autoComplete="off"
              spellCheck={false}
            />
          </label>

          <label className="pv-settings-field">
            <span>Provider Repo URL(s) (comma-separated)</span>
            <input
              type="text"
              value={providerRepoUrl}
              onChange={(e) => setProviderRepoUrl(e.target.value)}
              placeholder="https://github.com/<owner>/<providers-repo>, ..."
              autoComplete="off"
              spellCheck={false}
            />
          </label>

          <div className="pv-settings-actions-row" style={{ gap: 8 }}>
            <button
              type="button"
              className="pv-settings-secondary-btn"
              onClick={() => setProviderRepoUrl(DEFAULT_NUVIO_PLUGINS_REPOS.join(', '))}
            >
              Use All 13 Nuvio-Plugins Repos
            </button>
            <button type="submit" className="pv-settings-primary-btn" disabled={saving}>
              {saving ? 'Saving...' : 'Save Settings'}
            </button>
          </div>
        </form>

        <div className="pv-settings-section">
          <div className="pv-settings-row-info">
            <div>
              <strong>Providers</strong>
              <div className="pv-settings-meta">
                {syncInfo.count} loaded • Last synced: {formatSyncTime(syncInfo.syncedAt)}
              </div>
            </div>
            <button
              type="button"
              className="pv-settings-secondary-btn"
              onClick={handleSyncProviders}
              disabled={syncing}
            >
              {syncing ? 'Syncing...' : 'Sync Providers Now'}
            </button>
          </div>
        </div>

        <div className="pv-settings-section">
          <div className="pv-settings-row-info">
            <div>
              <strong>App Updates</strong>
              <div className="pv-settings-meta">
                Current version: {appVersion || 'unknown'}
                {updateStatusMessage ? ` • ${updateStatusMessage}` : ''}
              </div>
            </div>
            <button
              type="button"
              className="pv-settings-secondary-btn"
              onClick={onCheckUpdates}
              disabled={checkingUpdates}
            >
              {checkingUpdates ? 'Checking...' : 'Check for App Updates'}
            </button>
          </div>
        </div>

        {feedback && <div className="pv-settings-feedback ok">{feedback}</div>}
        {errorMsg && <div className="pv-settings-feedback err">{errorMsg}</div>}
      </div>
    </div>
  );
}
