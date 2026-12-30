import * as cheerio from 'cheerio';
import CryptoJS from 'crypto-js';
import { nativeFetch } from '../native/httpClient';
import { getProviderSettingsSync } from '../native/storage';
import { getProviderScript } from './providerManager';
import { resolveTmdbApiKey } from './tmdbService';

function formatLogArg(arg) {
  if (typeof arg === 'string') return arg;
  try {
    return JSON.stringify(arg);
  } catch {
    return String(arg);
  }
}

function createTracedFetch(trace, fetchTimeoutMs = 15000) {
  return async (input, init = {}) => {
    const url = typeof input === 'string' ? input : (input && input.url) || String(input);
    const method = (init && init.method) || (input && input.method) || 'GET';
    const start = Date.now();
    try {
      const res = await nativeFetch(url, {
        method,
        headers: init.headers || (input && input.headers) || {},
        body: init.body,
        timeoutMs: fetchTimeoutMs,
        signal: init.signal,
      });
      trace.push({
        url,
        method: String(method).toUpperCase(),
        status: res.status,
        ok: res.ok,
        durationMs: Date.now() - start,
      });
      return res;
    } catch (err) {
      trace.push({
        url,
        method: String(method).toUpperCase(),
        status: 0,
        ok: false,
        durationMs: Date.now() - start,
        error: err?.message || String(err),
      });
      throw err;
    }
  };
}

function createBufferShim() {
  const utf8Enc = new TextEncoder();
  const utf8Dec = new TextDecoder();

  function wrapBytes(bytes) {
    const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    arr.toString = function toString(encoding = 'utf8') {
      const enc = String(encoding).toLowerCase();
      if (enc === 'base64') {
        let bin = '';
        for (let i = 0; i < arr.length; i += 1) bin += String.fromCharCode(arr[i]);
        return btoa(bin);
      }
      if (enc === 'hex') {
        return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
      }
      return utf8Dec.decode(arr);
    };
    return arr;
  }

  return {
    isBuffer: (obj) => obj instanceof Uint8Array,
    alloc: (size, fill = 0) => {
      const buf = new Uint8Array(Number(size) || 0);
      if (fill) buf.fill(typeof fill === 'number' ? fill : String(fill).charCodeAt(0));
      return wrapBytes(buf);
    },
    from(input, encoding = 'utf8') {
      if (input instanceof Uint8Array || Array.isArray(input)) {
        return wrapBytes(new Uint8Array(input));
      }
      const str = String(input ?? '');
      const enc = String(encoding).toLowerCase();
      if (enc === 'base64') {
        const bin = atob(str);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
        return wrapBytes(out);
      }
      if (enc === 'hex') {
        const len = Math.floor(str.length / 2);
        const out = new Uint8Array(len);
        for (let i = 0; i < len; i += 1) out[i] = parseInt(str.slice(i * 2, i * 2 + 2), 16) || 0;
        return wrapBytes(out);
      }
      return wrapBytes(utf8Enc.encode(str));
    },
  };
}

const BufferShim = createBufferShim();
const compiledFactoryCache = new Map();

function getCompiledFactory(providerId, code, argNames) {
  const sig = `${code.length}:${code.slice(0, 64)}:${code.slice(-64)}`;
  const cached = compiledFactoryCache.get(providerId);
  if (cached && cached.sig === sig) {
    return cached.factory;
  }
  // eslint-disable-next-line no-new-func
  const factory = new Function(...argNames, `${code}\n//# sourceURL=provider-${providerId}.js`);
  compiledFactoryCache.set(providerId, { sig, factory });
  return factory;
}

function createAxiosShim(tracedFetch) {
  const buildUrlWithParams = (url, params) => {
    if (!params || typeof params !== 'object') return url;
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null) qs.append(k, String(v));
    }
    const str = qs.toString();
    if (!str) return url;
    return `${url}${url.includes('?') ? '&' : '?'}${str}`;
  };

  const request = async (urlOrConfig, maybeConfig = {}) => {
    const cfg = typeof urlOrConfig === 'string'
      ? { ...maybeConfig, url: urlOrConfig }
      : { ...(urlOrConfig || {}) };
    const method = String(cfg.method || 'GET').toUpperCase();
    const fullUrl = buildUrlWithParams(cfg.url || '', cfg.params);
    const headers = { ...(cfg.headers || {}) };
    let body = cfg.data ?? cfg.body;
    if (body !== undefined && body !== null && typeof body === 'object' && !(body instanceof FormData) && !(body instanceof URLSearchParams)) {
      if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
        headers['Content-Type'] = 'application/json';
      }
      body = JSON.stringify(body);
    }

    const res = await tracedFetch(fullUrl, { method, headers, body });
    const text = await res.text();
    let data = text;
    if (cfg.responseType === 'text') {
      data = text;
    } else {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }

    const headersObj = {};
    res.headers?.forEach?.((v, k) => {
      headersObj[k] = v;
    });

    if (!res.ok) {
      const err = new Error(`Request failed with status code ${res.status}`);
      err.response = { status: res.status, statusText: res.statusText, data, headers: headersObj };
      throw err;
    }

    return {
      data,
      status: res.status,
      statusText: res.statusText || 'OK',
      headers: headersObj,
      config: cfg,
    };
  };

  const axiosFn = (urlOrConfig, maybeConfig) => request(urlOrConfig, maybeConfig);
  axiosFn.request = request;
  axiosFn.get = (url, config = {}) => request({ ...config, url, method: 'GET' });
  axiosFn.head = (url, config = {}) => request({ ...config, url, method: 'HEAD' });
  axiosFn.delete = (url, config = {}) => request({ ...config, url, method: 'DELETE' });
  axiosFn.post = (url, data, config = {}) => request({ ...config, url, data, method: 'POST' });
  axiosFn.put = (url, data, config = {}) => request({ ...config, url, data, method: 'PUT' });
  axiosFn.patch = (url, data, config = {}) => request({ ...config, url, data, method: 'PATCH' });
  axiosFn.create = (defaults = {}) => createAxiosShim((u, init = {}) =>
    tracedFetch(
      defaults.baseURL && !/^https?:\/\//i.test(u) ? `${defaults.baseURL.replace(/\/+$/, '')}/${u.replace(/^\/+/, '')}` : u,
      { ...init, headers: { ...(defaults.headers?.common || {}), ...(defaults.headers || {}), ...(init.headers || {}) } }
    )
  );
  return axiosFn;
}

function customRequire(modName, axiosShim) {
  if (modName === 'cheerio' || modName === 'cheerio-without-node-native') {
    return cheerio;
  }
  if (modName === 'crypto-js') {
    return CryptoJS;
  }
  if (modName === 'axios' && axiosShim) {
    return axiosShim;
  }
  throw new Error(`Unsupported module in on-device scraper sandbox: ${modName}`);
}

export async function executeProviderCode(providerId, code, options = {}) {
  if (!/^[a-zA-Z0-9_-]+$/.test(providerId)) {
    throw new Error(`Invalid provider id: ${providerId}`);
  }

  const trace = options.trace || [];
  const logs = options.logs || [];
  const moduleObj = { exports: {} };
  const tracedFetch = createTracedFetch(trace, options.fetchTimeoutMs ?? 15000);
  const axiosShim = createAxiosShim(tracedFetch);

  let resolvedTmdbKey = '';
  try {
    resolvedTmdbKey = resolveTmdbApiKey(options.tmdbApiKey || '');
  } catch {
    resolvedTmdbKey = '';
  }

  const sandboxConsole = {
    log: (...args) => logs.push({ level: 'log', message: args.map(formatLogArg).join(' ') }),
    info: (...args) => logs.push({ level: 'info', message: args.map(formatLogArg).join(' ') }),
    warn: (...args) => logs.push({ level: 'warn', message: args.map(formatLogArg).join(' ') }),
    error: (...args) => logs.push({ level: 'error', message: args.map(formatLogArg).join(' ') }),
    debug: (...args) => logs.push({ level: 'debug', message: args.map(formatLogArg).join(' ') }),
  };

  const sandboxGlobal = {
    fetch: tracedFetch,
    axios: axiosShim,
    Headers: globalThis.Headers,
    Request: globalThis.Request,
    Response: globalThis.Response,
    FormData: globalThis.FormData,
    URL: globalThis.URL,
    URLSearchParams: globalThis.URLSearchParams,
    TextEncoder: globalThis.TextEncoder,
    TextDecoder: globalThis.TextDecoder,
    AbortController: globalThis.AbortController,
    AbortSignal: globalThis.AbortSignal,
    Buffer: BufferShim,
    atob: globalThis.atob,
    btoa: globalThis.btoa,
    crypto: globalThis.crypto,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    structuredClone: globalThis.structuredClone,
    CryptoJS,
    cheerio,
    process: { env: {} },
    TMDB_API_KEY: resolvedTmdbKey,
    SCRAPER_SETTINGS: options.settings || {},
  };
  sandboxGlobal.global = sandboxGlobal;
  sandboxGlobal.globalThis = sandboxGlobal;

  const sandboxEnv = {
    module: moduleObj,
    exports: moduleObj.exports,
    require: (modName) => customRequire(modName, axiosShim),
    console: sandboxConsole,
    ...sandboxGlobal,
    global: sandboxGlobal,
    globalThis: sandboxGlobal,
    window: undefined,
    document: undefined,
    self: undefined,
    top: undefined,
    parent: undefined,
    frames: undefined,
    location: undefined,
    navigator: undefined,
    localStorage: undefined,
    sessionStorage: undefined,
    indexedDB: undefined,
    Capacitor: undefined,
    __TAURI__: undefined,
    __TAURI_INTERNALS__: undefined,
    XMLHttpRequest: undefined,
    WebSocket: undefined,
  };

  const argNames = Object.keys(sandboxEnv);
  const argValues = Object.values(sandboxEnv);
  const factory = getCompiledFactory(providerId, code, argNames);
  factory(...argValues);

  return { exports: moduleObj.exports, trace, logs };
}

export async function runSingleProvider(providerId, params = {}) {
  const {
    tmdbId,
    mediaType = 'movie',
    season,
    episode,
    tmdbApiKey = '',
    settings,
    timeoutMs = 15000,
  } = params;

  const start = Date.now();
  const trace = [];
  const logs = [];

  try {
    const code = await getProviderScript(providerId);
    if (!code) {
      throw new Error(`Provider script not cached: ${providerId}.js`);
    }

    const savedProviderSettings = getProviderSettingsSync();
    const effectiveSettings = settings || savedProviderSettings[providerId] || {};

    const { exports } = await executeProviderCode(providerId, code, {
      tmdbApiKey,
      settings: effectiveSettings,
      trace,
      logs,
      fetchTimeoutMs: Math.min(timeoutMs, 15000),
    });

    if (typeof exports?.getStreams !== 'function') {
      throw new Error(`Provider "${providerId}" does not export getStreams()`);
    }

    const parsedSeason = mediaType === 'tv' && season != null && season !== '' ? Number(season) : undefined;
    const parsedEpisode = mediaType === 'tv' && episode != null && episode !== '' ? Number(episode) : undefined;

    let timer;
    const result = await Promise.race([
      Promise.resolve(exports.getStreams(String(tmdbId), mediaType, parsedSeason, parsedEpisode)),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Provider timed out after ${timeoutMs}ms`)), timeoutMs);
      }),
    ]).finally(() => {
      if (timer) clearTimeout(timer);
    });

    const streams = Array.isArray(result) ? result : [];
    return {
      providerId,
      ok: true,
      durationMs: Date.now() - start,
      streamCount: streams.length,
      streams,
      trace,
      logs,
    };
  } catch (err) {
    return {
      providerId,
      ok: false,
      durationMs: Date.now() - start,
      streamCount: 0,
      streams: [],
      trace,
      logs,
      error: err?.message || String(err),
    };
  }
}

export async function probeStreamUrl(url, headers = {}, timeoutMs = 1800) {
  const cleanHeaders = {};
  if (headers && typeof headers === 'object') {
    for (const [k, v] of Object.entries(headers)) {
      if (typeof v !== 'string') continue;
      if (['host', 'content-length', 'connection'].includes(k.toLowerCase())) continue;
      cleanHeaders[k] = v;
    }
  }

  const isHlsUrl = /\.m3u8(\?|$)/i.test(url);
  const start = Date.now();
  try {
    let res;
    if (!isHlsUrl) {
      res = await nativeFetch(url, { method: 'HEAD', headers: cleanHeaders, timeoutMs });
      if (res.status === 405 || res.status === 501) {
        const rangeHeaders = { ...cleanHeaders };
        if (!Object.keys(rangeHeaders).some((k) => k.toLowerCase() === 'range')) {
          rangeHeaders.Range = 'bytes=0-511';
        }
        res = await nativeFetch(url, { headers: rangeHeaders, timeoutMs });
      }
    } else {
      const rangeHeaders = { ...cleanHeaders };
      if (!Object.keys(rangeHeaders).some((k) => k.toLowerCase() === 'range')) {
        rangeHeaders.Range = 'bytes=0-1023';
      }
      res = await nativeFetch(url, { headers: rangeHeaders, timeoutMs });
    }

    const contentType = res.headers?.get?.('content-type') || '';
    const isHls = /mpegurl/i.test(contentType) || isHlsUrl;
    const isHtmlCt = /text\/html/i.test(contentType);
    let preview = '';
    if (isHls || isHtmlCt) {
      preview = (await res.text()).slice(0, 600);
    }
    const durationMs = Math.max(1, Date.now() - start);
    const looksHtml = isHtmlCt || /^\s*(<!doctype html|<html)/i.test(preview);
    const validHls = !isHls || preview.includes('#EXTM3U');
    const ok = (res.ok || res.status === 206) && !looksHtml && validHls;
    return {
      ok,
      status: res.status,
      statusText: res.statusText || '',
      contentType,
      finalUrl: res.url || url,
      durationMs,
      preview: isHls || !ok ? preview : '',
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      durationMs: Math.max(1, Date.now() - start),
      error: err?.message || String(err),
    };
  }
}

function scoreStreamForLatency(stream, probe, providerDurationMs = 0) {
  const url = String(stream?.url || '').toLowerCase();
  const quality = String(stream?.quality || '').toLowerCase();
  const probeOk = probe ? probe.ok : null;

  let score = 0;
  if (probeOk === true) {
    score += 20000;
    const latencyMs = Math.min(6000, Math.max(1, Number(probe.durationMs) || 6000));
    score += 6000 - latencyMs;
  } else if (probeOk === false) {
    score -= 10000;
  }

  if (/\.m3u8(\?|$)/.test(url)) score += 320;
  else if (/\.mp4(\?|$)/.test(url)) score += 300;
  else if (/\.mkv(\?|$)/.test(url)) score -= 400;

  if (quality.includes('1080')) score += 80;
  else if (quality.includes('2160') || quality.includes('4k')) score += 65;
  else if (quality.includes('720')) score += 55;
  else if (quality.includes('480')) score += 25;

  if (providerDurationMs > 0) {
    score += Math.max(0, 400 - Math.min(400, providerDurationMs / 25));
  }
  return Math.round(score * 100) / 100;
}

async function probeAndRankResults(results, maxProbes = 8, deadlineMs = 1800) {
  const candidates = [];
  const seenUrls = new Set();

  for (const res of results) {
    for (const stream of res.streams || []) {
      const url = String(stream?.url || '').trim();
      if (!/^https?:\/\//i.test(url) || seenUrls.has(url)) continue;
      seenUrls.add(url);
      const isMkv = /\.mkv(\?|$)/i.test(url);
      candidates.push({ isMkv, order: candidates.length, stream });
    }
  }

  candidates.sort((a, b) => (a.isMkv === b.isMkv ? a.order - b.order : a.isMkv ? 1 : -1));
  const toProbe = candidates.slice(0, maxProbes);
  const probeByUrl = new Map();

  if (toProbe.length) {
    await Promise.all(
      toProbe.map(async (item) => {
        const probe = await probeStreamUrl(item.stream.url, item.stream.headers || {}, deadlineMs);
        probeByUrl.set(item.stream.url, probe);
      })
    );
  }

  const ranked = [];
  for (const res of results) {
    const pid = res.providerId;
    const pDur = Number(res.durationMs || 0);
    const enrichedList = (res.streams || []).map((stream) => {
      const url = String(stream?.url || '').trim();
      const probe = probeByUrl.get(url);
      const score = scoreStreamForLatency(stream, probe, pDur);
      const enriched = {
        ...stream,
        providerId: pid,
        providerDurationMs: pDur,
        rankScore: score,
      };
      if (probe) {
        enriched.probeOk = Boolean(probe.ok);
        enriched.latencyMs = probe.durationMs;
        enriched.probeStatus = probe.status;
      }
      ranked.push(enriched);
      return enriched;
    });
    enrichedList.sort((a, b) => (b.rankScore || 0) - (a.rankScore || 0));
    res.streams = enrichedList;
  }

  ranked.sort((a, b) => (b.rankScore || 0) - (a.rankScore || 0));
  return ranked;
}

async function runWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIdx = 0;
  async function next() {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await worker(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, items.length)) }, () => next()));
  return results;
}

export async function runProvidersBatch(payload = {}) {
  const providerIds = Array.isArray(payload.providerIds) ? payload.providerIds : [];
  const settingsByProvider = payload.settingsByProvider || {};
  const timeoutMs = Number(payload.timeoutMs) || 6500;
  const onProviderResult = typeof payload.onProviderResult === 'function' ? payload.onProviderResult : null;
  const startedAt = Date.now();

  const results = await runWithConcurrency(
    providerIds,
    Math.min(12, Math.max(1, providerIds.length)),
    async (providerId) => {
      const res = await runSingleProvider(providerId, {
        tmdbId: payload.tmdbId,
        mediaType: payload.mediaType || 'movie',
        season: payload.season,
        episode: payload.episode,
        tmdbApiKey: payload.tmdbApiKey || '',
        settings: settingsByProvider[providerId],
        timeoutMs,
      });
      if (onProviderResult && res.ok && res.streams?.length) {
        onProviderResult(res);
      }
      return res;
    }
  );

  const rankedStreams = payload.probeStreams ? await probeAndRankResults(results) : [];
  return {
    runId: Date.now(),
    totalDurationMs: Date.now() - startedAt,
    results,
    rankedStreams,
  };
}
