import { nativeFetch } from '../native/httpClient';
import { getAppSettingsSync, idbGet, idbSet } from '../native/storage';

const IDB_PROVIDERS_BUNDLE_KEY = 'primestream:provider-bundle:v2';
const PROVIDERS_META_LOCAL_KEY = 'primestream:providers:v1';
const AUTO_REFRESH_AGE_MS = 6 * 60 * 60 * 1000;

let memoryBundle = null;
let inflightSync = null;

export function resolveProviderBaseUrl(overrideUrl = '') {
  const raw = String(
    overrideUrl ||
    getAppSettingsSync().providerRepoUrl ||
    import.meta.env.VITE_PROVIDER_REPO_URL ||
    ''
  ).trim();

  if (!raw) return '';

  // Convert https://github.com/owner/repo(.git)?(/tree/branch)? -> https://raw.githubusercontent.com/owner/repo/branch/
  const ghMatch = raw.match(
    /^https?:\/\/github\.com\/([^/]+)\/([^/#?]+?)(?:\.git)?(?:\/(?:tree|blob)\/([^/#?]+)(?:\/(.*))?)?\/?$/i
  );
  if (ghMatch) {
    const [, owner, repo, branch = 'main', subPath = ''] = ghMatch;
    const cleanSub = subPath ? `${subPath.replace(/^\/+|\/+$/g, '')}/` : '';
    return `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${cleanSub}`;
  }

  // If user pasted direct manifest.json URL, strip manifest.json
  if (/\/manifest\.json(\?.*)?$/i.test(raw)) {
    return raw.replace(/manifest\.json(\?.*)?$/i, '');
  }

  return raw.endsWith('/') ? raw : `${raw}/`;
}

function normalizeProviderEntry(item, codeExists = true) {
  return {
    id: item.id,
    name: item.name || item.id,
    description: item.description || '',
    version: item.version || '1.0.0',
    supportedTypes: item.supportedTypes || ['movie', 'tv'],
    formats: item.formats || [],
    contentLanguage: item.contentLanguage || [],
    enabled: item.enabled !== false,
    hasSettings: Boolean(item.hasSettings),
    fileExists: codeExists,
    filename: item.filename || '',
  };
}

export async function getProviderBundle() {
  if (memoryBundle) return memoryBundle;
  const stored = await idbGet(IDB_PROVIDERS_BUNDLE_KEY);
  if (stored && typeof stored === 'object') {
    memoryBundle = stored;
    return stored;
  }
  return null;
}

export function getCachedProvidersMetaSync() {
  try {
    const raw = localStorage.getItem(PROVIDERS_META_LOCAL_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length ? parsed : null;
  } catch {
    return null;
  }
}

export async function getProviderSyncStatus() {
  const bundle = await getProviderBundle();
  return {
    count: Array.isArray(bundle?.providers) ? bundle.providers.length : 0,
    syncedAt: bundle?.syncedAt || null,
    repoUrl: bundle?.repoUrl || resolveProviderBaseUrl(),
  };
}

export async function getProviderScript(providerId) {
  const bundle = await getProviderBundle();
  return bundle?.scriptsById?.[providerId] || null;
}

async function fetchTextSafe(url, headers = {}) {
  const res = await nativeFetch(url, { headers, timeoutMs: 15000 });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  return res.text();
}

export async function syncProviders({ force = false, repoUrlOverride = '' } = {}) {
  if (inflightSync && !force) return inflightSync;

  const run = async () => {
    const baseUrl = resolveProviderBaseUrl(repoUrlOverride);
    if (!baseUrl) {
      const existing = await getProviderBundle();
      if (existing?.providers?.length) return existing;
      throw new Error('Provider Repo URL is not configured. Add it in Settings or .env.local.');
    }

    const existing = await getProviderBundle();
    const manifestUrl = `${baseUrl}manifest.json`;
    const reqHeaders = {};
    if (!force && existing?.etag && existing?.repoUrl === baseUrl) {
      reqHeaders['If-None-Match'] = existing.etag;
    }

    const manifestRes = await nativeFetch(manifestUrl, { headers: reqHeaders, timeoutMs: 15000 });
    if (manifestRes.status === 304 && existing?.providers?.length) {
      const refreshed = { ...existing, syncedAt: Date.now() };
      memoryBundle = refreshed;
      await idbSet(IDB_PROVIDERS_BUNDLE_KEY, refreshed);
      return refreshed;
    }

    if (!manifestRes.ok) {
      throw new Error(`Failed to fetch manifest.json (${manifestRes.status})`);
    }

    const manifest = await manifestRes.json();
    const etag = manifestRes.headers?.get?.('etag') || '';
    const scrapers = Array.isArray(manifest?.scrapers) ? manifest.scrapers : [];
    const enabledScrapers = scrapers.filter((s) => s && s.id && s.enabled !== false);

    const scriptsById = { ...(existing?.scriptsById || {}) };
    const providers = [];

    // Fetch provider JS modules in small concurrent batches
    const CONCURRENCY = 8;
    let cursor = 0;
    const worker = async () => {
      while (cursor < enabledScrapers.length) {
        const item = enabledScrapers[cursor++];
        const primaryUrl = `${baseUrl}providers/${item.id}.js`;
        let code = null;
        try {
          code = await fetchTextSafe(primaryUrl);
        } catch {
          if (item.filename && /^https?:\/\//i.test(item.filename) && item.filename !== primaryUrl) {
            try {
              code = await fetchTextSafe(item.filename);
            } catch {
              code = null;
            }
          }
        }
        if (code) {
          scriptsById[item.id] = code;
        }
        providers.push(normalizeProviderEntry(item, Boolean(scriptsById[item.id])));
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, Math.max(1, enabledScrapers.length)) }, () => worker())
    );

    providers.sort((a, b) => a.name.localeCompare(b.name));

    const nextBundle = {
      repoUrl: baseUrl,
      etag,
      syncedAt: Date.now(),
      manifestVersion: manifest?.version || '',
      providers,
      scriptsById,
    };

    memoryBundle = nextBundle;
    await idbSet(IDB_PROVIDERS_BUNDLE_KEY, nextBundle);
    try {
      localStorage.setItem(PROVIDERS_META_LOCAL_KEY, JSON.stringify(providers));
    } catch {
      // Ignore quota errors
    }
    return nextBundle;
  };

  inflightSync = run().finally(() => {
    inflightSync = null;
  });
  return inflightSync;
}

export async function listProviders({ refresh = false } = {}) {
  if (refresh) {
    const bundle = await syncProviders({ force: true });
    return bundle.providers;
  }

  const existing = await getProviderBundle();
  if (existing?.providers?.length) {
    const age = Date.now() - (existing.syncedAt || 0);
    if (age > AUTO_REFRESH_AGE_MS && resolveProviderBaseUrl()) {
      syncProviders({ force: false }).catch(() => {});
    }
    return existing.providers;
  }

  const bundle = await syncProviders({ force: false });
  return bundle.providers;
}
