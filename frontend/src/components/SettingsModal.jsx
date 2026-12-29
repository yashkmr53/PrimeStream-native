import { useEffect, useMemo, useState } from 'react';
import {
  clearAppCaches,
  getAppSettings,
  getDisabledProvidersSync,
  getProviderSettingsSync,
  saveAppSettings,
  saveDisabledProviders,
  saveProviderSettings,
} from '../native/storage';
import {
  clearProviderMemoryCache,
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
  providers = [],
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
  const [clearing, setClearing] = useState(false);
  const [syncInfo, setSyncInfo] = useState({ count: 0, syncedAt: null });
  const [appVersion, setAppVersion] = useState('');
  const [feedback, setFeedback] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const [manageOpen, setManageOpen] = useState(false);
  const [providerFilter, setProviderFilter] = useState('');
  const [disabledIds, setDisabledIds] = useState(() => new Set());
  const [providerSettingsMap, setProviderSettingsMap] = useState({});
  const [editingProviderId, setEditingProviderId] = useState(null);
  const [editingJson, setEditingJson] = useState('{}');

  useEffect(() => {
    if (!open) return;
    setFeedback('');
    setErrorMsg('');
    setDisabledIds(new Set(getDisabledProvidersSync()));
    setProviderSettingsMap(getProviderSettingsSync());
    getAppSettings().then((cfg) => {
      setTmdbApiKey(cfg.tmdbApiKey || '');
      setProviderRepoUrl(cfg.providerRepoUrl || '');
    });
    getProviderSyncStatus().then((status) => {
      setSyncInfo({ count: status.count || 0, syncedAt: status.syncedAt || null });
    });
    getAppVersionLabel().then((ver) => setAppVersion(ver || '1.0.0'));
  }, [open]);

  const providerCounts = useMemo(() => {
    const loaded = providers.length || syncInfo.count || 0;
    const enabled = providers.length
      ? providers.filter((p) => !disabledIds.has(p.id)).length
      : Math.max(0, loaded - disabledIds.size);
    return { loaded, enabled: Math.min(loaded, enabled) };
  }, [providers, syncInfo.count, disabledIds]);

  const filteredProviders = useMemo(() => {
    const q = providerFilter.trim().toLowerCase();
    if (!q) return providers;
    return providers.filter((p) => {
      const langs = (p.contentLanguage || []).join(' ').toLowerCase();
      return (
        String(p.name || '').toLowerCase().includes(q) ||
        String(p.id || '').toLowerCase().includes(q) ||
        langs.includes(q)
      );
    });
  }, [providers, providerFilter]);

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

  const handleClearCache = async () => {
    setClearing(true);
    setFeedback('');
    setErrorMsg('');
    try {
      clearProviderMemoryCache();
      await clearAppCaches();
      setSyncInfo({ count: 0, syncedAt: null });
      setFeedback('Cache cleared. Re-syncing feeds and providers...');
      if (onSettingsSaved) onSettingsSaved({ tmdbApiKey, providerRepoUrl });
    } catch (err) {
      setErrorMsg(err?.message || 'Failed to clear cache.');
    } finally {
      setClearing(false);
    }
  };

  const handleToggleProvider = async (providerId) => {
    const next = new Set(disabledIds);
    if (next.has(providerId)) next.delete(providerId);
    else next.add(providerId);
    setDisabledIds(next);
    await saveDisabledProviders(Array.from(next));
  };

  const handleOpenProviderConfig = (providerId) => {
    if (editingProviderId === providerId) {
      setEditingProviderId(null);
      return;
    }
    const existing = providerSettingsMap[providerId] || {};
    setEditingProviderId(providerId);
    setEditingJson(JSON.stringify(existing, null, 2));
  };

  const handleSaveProviderConfig = async (providerId) => {
    setErrorMsg('');
    try {
      const parsed = editingJson.trim() ? JSON.parse(editingJson) : {};
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Provider settings must be a JSON object.');
      }
      const next = { ...providerSettingsMap, [providerId]: parsed };
      setProviderSettingsMap(next);
      await saveProviderSettings(next);
      setEditingProviderId(null);
      setFeedback(`Saved settings for ${providerId}.`);
    } catch (err) {
      setErrorMsg(err?.message || 'Invalid JSON for provider settings.');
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
            <span>Extra Provider Repo URL(s) (optional, comma-separated)</span>
            <input
              type="text"
              value={providerRepoUrl}
              onChange={(e) => setProviderRepoUrl(e.target.value)}
              placeholder="All 13 nuvio-plugins repos are synced automatically"
              autoComplete="off"
              spellCheck={false}
            />
          </label>

          <div className="pv-settings-actions-row">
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
                {providerCounts.loaded} loaded ({providerCounts.enabled} enabled) • Last synced: {formatSyncTime(syncInfo.syncedAt)}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="pv-settings-secondary-btn"
                onClick={() => setManageOpen((v) => !v)}
              >
                {manageOpen ? 'Hide List' : 'Manage Providers'}
              </button>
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

          {manageOpen && (
            <div className="pv-provider-manager">
              <input
                type="text"
                className="pv-provider-search"
                value={providerFilter}
                onChange={(e) => setProviderFilter(e.target.value)}
                placeholder="Filter by name, id, or language (e.g. en, hi, tr, pt)..."
              />
              <div className="pv-provider-list">
                {filteredProviders.map((p) => {
                  const enabled = !disabledIds.has(p.id);
                  const isEditing = editingProviderId === p.id;
                  return (
                    <div key={p.id} className="pv-provider-item">
                      <div className="pv-provider-item-row">
                        <label className="pv-provider-toggle">
                          <input
                            type="checkbox"
                            checked={enabled}
                            onChange={() => handleToggleProvider(p.id)}
                          />
                          <span>
                            <strong>{p.name}</strong>
                            <small>
                              {' '}
                              ({p.id}
                              {p.contentLanguage?.length ? ` • ${p.contentLanguage.join('/')}` : ''})
                            </small>
                          </span>
                        </label>
                        {(p.hasSettings || Object.keys(providerSettingsMap[p.id] || {}).length > 0) && (
                          <button
                            type="button"
                            className="pv-settings-secondary-btn pv-provider-cfg-btn"
                            onClick={() => handleOpenProviderConfig(p.id)}
                          >
                            {isEditing ? 'Close' : 'Config'}
                          </button>
                        )}
                      </div>
                      {isEditing && (
                        <div className="pv-provider-cfg-box">
                          <textarea
                            rows={4}
                            value={editingJson}
                            onChange={(e) => setEditingJson(e.target.value)}
                            spellCheck={false}
                          />
                          <button
                            type="button"
                            className="pv-settings-primary-btn"
                            onClick={() => handleSaveProviderConfig(p.id)}
                          >
                            Save Provider Config
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className="pv-settings-section">
          <div className="pv-settings-row-info">
            <div>
              <strong>App Updates &amp; Cache</strong>
              <div className="pv-settings-meta">
                Current version: {appVersion || 'unknown'}
                {updateStatusMessage ? ` • ${updateStatusMessage}` : ''}
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="pv-settings-secondary-btn"
                onClick={handleClearCache}
                disabled={clearing}
              >
                {clearing ? 'Clearing...' : 'Clear Cache'}
              </button>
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
        </div>

        {feedback && <div className="pv-settings-feedback ok">{feedback}</div>}
        {errorMsg && <div className="pv-settings-feedback err">{errorMsg}</div>}
      </div>
    </div>
  );
}
