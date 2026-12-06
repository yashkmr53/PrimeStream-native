import { getPlatform } from './platform';

const SETTINGS_KEY = 'primestream_settings_v1';
const PROVIDER_SETTINGS_KEY = 'primestream_provider_settings_v1';
const DISABLED_PROVIDERS_KEY = 'primestream_disabled_providers_v1';
const IDB_NAME = 'primestream_native_db';
const IDB_VERSION = 1;
const IDB_STORE = 'kv';

function readJsonLocal(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonLocal(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors
  }
}

async function getCapacitorPreferences() {
  if (getPlatform() !== 'capacitor') return null;
  try {
    const mod = await import('@capacitor/preferences');
    return mod.Preferences;
  } catch {
    return null;
  }
}

export async function getPref(key, fallback = null) {
  const prefs = await getCapacitorPreferences();
  if (prefs) {
    try {
      const { value } = await prefs.get({ key });
      if (value != null) {
        try {
          return JSON.parse(value);
        } catch {
          return value;
        }
      }
    } catch {
      // Fallback to localStorage
    }
  }
  return readJsonLocal(key, fallback);
}

export async function setPref(key, value) {
  writeJsonLocal(key, value);
  const prefs = await getCapacitorPreferences();
  if (prefs) {
    try {
      await prefs.set({ key, value: JSON.stringify(value) });
    } catch {
      // Ignore native preference write errors
    }
  }
}

export function getAppSettingsSync() {
  const saved = readJsonLocal(SETTINGS_KEY, {});
  return {
    tmdbApiKey: typeof saved?.tmdbApiKey === 'string' ? saved.tmdbApiKey.trim() : '',
    providerRepoUrl: typeof saved?.providerRepoUrl === 'string' ? saved.providerRepoUrl.trim() : '',
  };
}

export async function getAppSettings() {
  const saved = await getPref(SETTINGS_KEY, {});
  const syncFallback = getAppSettingsSync();
  return {
    tmdbApiKey: (saved?.tmdbApiKey ?? syncFallback.tmdbApiKey ?? '').trim(),
    providerRepoUrl: (saved?.providerRepoUrl ?? syncFallback.providerRepoUrl ?? '').trim(),
  };
}

export async function saveAppSettings(nextSettings) {
  const current = await getAppSettings();
  const merged = {
    tmdbApiKey: typeof nextSettings?.tmdbApiKey === 'string'
      ? nextSettings.tmdbApiKey.trim()
      : current.tmdbApiKey,
    providerRepoUrl: typeof nextSettings?.providerRepoUrl === 'string'
      ? nextSettings.providerRepoUrl.trim()
      : current.providerRepoUrl,
  };
  await setPref(SETTINGS_KEY, merged);
  return merged;
}

export function getProviderSettingsSync() {
  const saved = readJsonLocal(PROVIDER_SETTINGS_KEY, {});
  return saved && typeof saved === 'object' ? saved : {};
}

export async function saveProviderSettings(settingsByProvider) {
  const safe = settingsByProvider && typeof settingsByProvider === 'object' ? settingsByProvider : {};
  await setPref(PROVIDER_SETTINGS_KEY, safe);
  return safe;
}

export function getDisabledProvidersSync() {
  const saved = readJsonLocal(DISABLED_PROVIDERS_KEY, []);
  return Array.isArray(saved) ? saved : [];
}

export async function saveDisabledProviders(ids) {
  const clean = Array.isArray(ids) ? Array.from(new Set(ids.map(String))) : [];
  await setPref(DISABLED_PROVIDERS_KEY, clean);
  return clean;
}

export async function clearAppCaches() {
  try {
    localStorage.removeItem('primestream:home-feed:v1');
    localStorage.removeItem('primestream_provider_perf_v1');
    localStorage.removeItem('primestream:providers:v1');
  } catch {
    // Ignore
  }
  try {
    const db = await openIdb();
    await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Ignore
  }
}

function openIdb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  });
}

export async function idbGet(key) {
  try {
    const db = await openIdb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return readJsonLocal(`idb_fallback:${key}`, null);
  }
}

export async function idbSet(key, value) {
  try {
    const db = await openIdb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      const req = store.put(value, key);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    writeJsonLocal(`idb_fallback:${key}`, value);
  }
}

export async function syncLocalKeyToNative(key) {
  const prefs = await getCapacitorPreferences();
  if (!prefs) return;
  try {
    const raw = localStorage.getItem(key);
    if (raw != null) {
      await prefs.set({ key, value: raw });
    }
  } catch {
    // Ignore
  }
}

export async function hydrateNativeKeyToLocal(key) {
  const prefs = await getCapacitorPreferences();
  if (!prefs) return;
  try {
    const { value } = await prefs.get({ key });
    if (value != null && localStorage.getItem(key) == null) {
      localStorage.setItem(key, value);
    }
  } catch {
    // Ignore
  }
}
