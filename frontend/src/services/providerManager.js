import { nativeFetch } from '../native/httpClient';
import { getAppSettingsSync, idbGet, idbSet } from '../native/storage';

const IDB_PROVIDERS_BUNDLE_KEY = 'primestream:provider-bundle:v4';
const PROVIDERS_META_LOCAL_KEY = 'primestream:providers:v1';
const AUTO_REFRESH_AGE_MS = 6 * 60 * 60 * 1000;
const BLOCKED_PROVIDERS = new Set(['peachify']);

export const DEFAULT_NUVIO_PLUGINS_REPOS = [
  'https://eclipsia.codeberg.page/nuvio-plugin/',
  'https://github.com/kaminarizz/Kamirama-Plugin',
  'https://github.com/Abinanthankv/NuvioRepo',
  'https://github.com/michat88/nuvio-providers',
  'https://github.com/Gowaru/gowaru-nuvio-providers',
  'https://github.com/Wekmed/nuvio',
  'https://github.com/PirateZoro9/asura-providers',
  'https://github.com/KennethJYS/Nuvio-Providers-Latino',
  'https://github.com/adrianjael/pluggin-latino',
  'https://github.com/saimuelbr/saimuel-nuvio-repo',
  'https://github.com/mooncrown04/nuviotr',
  'https://github.com/fmustafayaman/turkish-nuvio',
  'https://codeberg.org/CENSORED/Nuvio-Plugin',
];

let memoryBundle = null;
let inflightSync = null;

export function clearProviderMemoryCache() {
  memoryBundle = null;
}

export function resolveProviderBaseUrl(singleUrl = '') {
  const raw = String(singleUrl || '').trim();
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

  // Convert https://codeberg.org/owner/repo(.git)? -> https://codeberg.org/owner/repo/raw/branch/main/
  const cbMatch = raw.match(
    /^https?:\/\/codeberg\.org\/([^/]+)\/([^/#?]+?)(?:\.git)?(?:\/src\/branch\/([^/#?]+)(?:\/(.*))?)?\/?$/i
  );
  if (cbMatch) {
    const [, owner, repo, branch = 'main', subPath = ''] = cbMatch;
    const cleanSub = subPath ? `${subPath.replace(/^\/+|\/+$/g, '')}/` : '';
    return `https://codeberg.org/${owner}/${repo}/raw/branch/${branch}/${cleanSub}`;
  }

  if (/\/manifest\.json(\?.*)?$/i.test(raw)) {
    return raw.replace(/manifest\.json(\?.*)?$/i, '');
  }

  return raw.endsWith('/') ? raw : `${raw}/`;
}

export function resolveProviderRepoList(overrideUrl = '') {
  const raw = String(
    overrideUrl ||
    getAppSettingsSync().providerRepoUrl ||
    import.meta.env.VITE_PROVIDER_REPO_URL ||
    ''
  ).trim();

  const customEntries = raw
    ? raw.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean)
    : [];

  // Always include all built-in nuvio-plugins repos automatically alongside any custom repos
  const entries = [...customEntries, ...DEFAULT_NUVIO_PLUGINS_REPOS];

  const seen = new Set();
  const resolved = [];
  for (const entry of entries) {
    const base = resolveProviderBaseUrl(entry);
    if (base && !seen.has(base)) {
      seen.add(base);
      resolved.push(base);
    }
  }
  return resolved;
}

function isDirectIdProviderCode(code = '') {
  if (!code || typeof code !== 'string') return false;
  const usesTitleSearch =
    /search\?|\/search\/|searchMovie|searchMedia|encodeURIComponent\([^)]*(?:title|query|name)\b/i.test(
      code
    );
  const usesDirectId = /\btmdbId\b|\bimdbId\b/i.test(code);
  return usesDirectId && !usesTitleSearch;
}

function normalizeProviderEntry(item, codeExists = true, repoBase = '', code = '') {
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
    directIdMatch: isDirectIdProviderCode(code),
    filename: item.filename || '',
    repoBase,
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
    repoUrl: bundle?.repoUrl || resolveProviderRepoList().join(', '),
  };
}

export async function getProviderScript(providerId) {
  const bundle = await getProviderBundle();
  return bundle?.scriptsById?.[providerId] || null;
}

async function fetchTextSafe(url, headers = {}) {
  const res = await nativeFetch(url, { headers, timeoutMs: 12000 });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  return res.text();
}

async function fetchManifestForBase(baseUrl) {
  const candidates = [baseUrl];
  if (/^https:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/main\/$/i.test(baseUrl)) {
    candidates.push(baseUrl.replace(/\/main\/$/i, '/master/'));
  }
  if (/^https:\/\/codeberg\.org\/[^/]+\/[^/]+\/raw\/branch\/main\/$/i.test(baseUrl)) {
    candidates.push(baseUrl.replace(/\/main\/$/i, '/master/'));
    candidates.push(baseUrl.replace(/\/main\/$/i, '/pages/'));
  }

  for (const candidate of candidates) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const res = await nativeFetch(`${candidate}manifest.json`, { timeoutMs: 15000 });
        if (res.ok) {
          const manifest = await res.json();
          return { baseUrl: candidate, manifest };
        }
        if (res.status === 404) break;
      } catch {
        // Retry once on transient network/TLS timeout
      }
    }
  }
  return null;
}

async function fetchProviderCode(baseUrl, item) {
  const candidates = [];
  const fn = String(item.filename || '').trim();
  if (fn) {
    if (/^https?:\/\//i.test(fn)) {
      candidates.push(fn);
    } else {
      candidates.push(`${baseUrl}${fn.replace(/^\.?\//, '')}`);
    }
  }
  candidates.push(`${baseUrl}providers/${item.id}.js`);
  candidates.push(`${baseUrl}src/providers/${item.id}.js`);

  const seen = new Set();
  for (const url of candidates) {
    if (!url || seen.has(url)) continue;
    seen.add(url);
    try {
      const code = await fetchTextSafe(url);
      if (code && code.trim()) return code;
    } catch {
      // Try next candidate
    }
  }
  return null;
}

export async function syncProviders({ force = false, repoUrlOverride = '' } = {}) {
  if (inflightSync && !force) return inflightSync;

  const run = async () => {
    const repoList = resolveProviderRepoList(repoUrlOverride);
    if (!repoList.length) {
      const existing = await getProviderBundle();
      if (existing?.providers?.length) return existing;
      throw new Error('Provider Repo URL is not configured.');
    }

    const existing = await getProviderBundle();
    const scriptsById = { ...(existing?.scriptsById || {}) };
    const providerMap = new Map();

    const manifestResults = [];
    let repoCursor = 0;
    const manifestWorker = async () => {
      while (repoCursor < repoList.length) {
        const base = repoList[repoCursor++];
        manifestResults.push(await fetchManifestForBase(base));
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, repoList.length) }, () => manifestWorker()));
    const activeRepos = manifestResults.filter(Boolean);

    if (!activeRepos.length) {
      if (existing?.providers?.length) return existing;
      throw new Error('Failed to fetch manifest.json from configured provider repos.');
    }

    let activeCursor = 0;
    const repoSyncWorker = async () => {
      while (activeCursor < activeRepos.length) {
        const { baseUrl, manifest } = activeRepos[activeCursor++];
        const scrapers = Array.isArray(manifest?.scrapers) ? manifest.scrapers : [];
        const enabledScrapers = scrapers.filter(
          (s) => s && s.id && s.enabled !== false && !BLOCKED_PROVIDERS.has(String(s.id).toLowerCase())
        );

        const CONCURRENCY = 6;
        let cursor = 0;
        const worker = async () => {
          while (cursor < enabledScrapers.length) {
            const item = enabledScrapers[cursor++];
            if (providerMap.has(item.id) && scriptsById[item.id]) continue;
            const code = await fetchProviderCode(baseUrl, item);
            if (code) {
              scriptsById[item.id] = code;
            }
            if (!providerMap.has(item.id) || code) {
              providerMap.set(
                item.id,
                normalizeProviderEntry(
                  item,
                  Boolean(scriptsById[item.id]),
                  baseUrl,
                  scriptsById[item.id] || ''
                )
              );
            }
          }
        };

        await Promise.all(
          Array.from({ length: Math.min(CONCURRENCY, Math.max(1, enabledScrapers.length)) }, () => worker())
        );
      }
    };
    await Promise.all(Array.from({ length: Math.min(3, activeRepos.length) }, () => repoSyncWorker()));

    const providers = Array.from(providerMap.values()).sort((a, b) => a.name.localeCompare(b.name));

    const nextBundle = {
      repoUrl: repoList.join(', '),
      syncedAt: Date.now(),
      partial: activeRepos.length < repoList.length,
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
  const desiredRepoKey = resolveProviderRepoList().join(', ');
  if (existing?.providers?.length) {
    const repoChanged = Boolean(desiredRepoKey) && existing.repoUrl !== desiredRepoKey;
    if (repoChanged) {
      const bundle = await syncProviders({ force: true }).catch(() => null);
      if (bundle?.providers?.length) return bundle.providers;
    }
    const age = Date.now() - (existing.syncedAt || 0);
    const maxAge = existing.partial ? 60_000 : AUTO_REFRESH_AGE_MS;
    if (age > maxAge && desiredRepoKey) {
      syncProviders({ force: false }).catch(() => {});
    }
    return existing.providers;
  }

  const bundle = await syncProviders({ force: false });
  return bundle.providers;
}
