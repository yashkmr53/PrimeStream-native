import { nativeFetch } from './httpClient';
import { getPlatform, isAndroid } from './platform';

let cachedTauriPort = null;
let portPromise = null;
let cachedAndroidProxyPort = null;
let androidPortPromise = null;

export async function getAndroidProxyPort() {
  if (getPlatform() !== 'capacitor' || !isAndroid()) return null;
  if (cachedAndroidProxyPort) return cachedAndroidProxyPort;
  if (!androidPortPromise) {
    androidPortPromise = import('@capacitor/core')
      .then(({ registerPlugin }) => {
        const LocalStreamProxy = registerPlugin('LocalStreamProxy');
        return LocalStreamProxy.getProxyPort();
      })
      .then((res) => {
        cachedAndroidProxyPort = Number(res?.port) || null;
        return cachedAndroidProxyPort;
      })
      .catch(() => null);
  }
  return androidPortPromise;
}

export async function resolveAndroidProxyUrl(stream) {
  if (!stream?.url) return '';
  const port = await getAndroidProxyPort();
  if (!port) return '';
  const params = new URLSearchParams({ url: stream.url });
  if (hasCustomPlaybackHeaders(stream)) {
    params.set('headers', JSON.stringify(stream.headers));
  }
  return `http://127.0.0.1:${port}/proxy?${params.toString()}`;
}

export async function getTauriProxyPort() {
  if (getPlatform() !== 'tauri') return null;
  if (cachedTauriPort) return cachedTauriPort;
  if (!portPromise) {
    portPromise = import('@tauri-apps/api/core')
      .then(({ invoke }) => invoke('get_proxy_port'))
      .then((port) => {
        cachedTauriPort = Number(port) || null;
        return cachedTauriPort;
      })
      .catch(() => null);
  }
  return portPromise;
}

export function hasCustomPlaybackHeaders(stream) {
  const headers = stream?.headers;
  if (!headers || typeof headers !== 'object') return false;
  return Object.entries(headers).some(
    ([k, v]) => k && typeof v === 'string' && v.trim().length > 0
  );
}

export async function resolveDesktopPlaybackUrl(stream) {
  if (!stream?.url) return '';
  if (getPlatform() !== 'tauri') return stream.url;
  const needsHeaders = hasCustomPlaybackHeaders(stream);
  const isHls = /\.m3u8(\?|$)/i.test(stream.url);
  if (!needsHeaders && !isHls) return stream.url;

  const port = await getTauriProxyPort();
  if (!port) return stream.url;

  const params = new URLSearchParams({ url: stream.url });
  if (needsHeaders) {
    params.set('headers', JSON.stringify(stream.headers));
  }
  return `http://127.0.0.1:${port}/proxy?${params.toString()}`;
}

export async function launchCapacitorNativePlayer(stream, options = {}) {
  const { title = '', subtitle = '', startAtSec = 0, onTimeUpdate, onExit } = options;
  const { CapacitorVideoPlayer } = await import('@capgo/capacitor-video-player');
  const playerId = 'primestream-native-player';

  const listeners = [];
  const cleanup = async () => {
    for (const handle of listeners) {
      try {
        await handle.remove();
      } catch {
        // Ignore
      }
    }
  };

  if (CapacitorVideoPlayer.addListener) {
    listeners.push(
      await CapacitorVideoPlayer.addListener('jeepCapVideoPlayerExit', async (info) => {
        if (typeof info?.currentTime === 'number' && onTimeUpdate) {
          onTimeUpdate(info.currentTime);
        }
        await cleanup();
        if (onExit) onExit(info);
      })
    );
    listeners.push(
      await CapacitorVideoPlayer.addListener('jeepCapVideoPlayerEnded', async (info) => {
        await cleanup();
        if (onExit) onExit(info);
      })
    );
  }

  const res = await CapacitorVideoPlayer.initPlayer({
    mode: 'fullscreen',
    url: stream.url,
    playerId,
    componentTag: 'div',
    title,
    subtitle,
    headers: stream.headers || {},
    chromecast: false,
    exitOnEnd: true,
    pipEnabled: true,
    bkmodeEnabled: false,
    showControls: true,
    ...(startAtSec > 5 ? { seektime: Math.floor(startAtSec) } : {}),
  });
  if (res && res.result === false) {
    await cleanup();
    throw new Error(res.message || 'Native player failed to initialize');
  }
}

/**
 * Custom hls.js loader backed by nativeFetch (CapacitorHttp) so Android/iOS
 * bypass WebView CORS and send custom Referer/Origin/User-Agent headers.
 */
export function createCapacitorHlsLoader(customHeaders = {}) {
  return class CapacitorHlsLoader {
    constructor() {
      this.aborted = false;
      this.stats = {
        aborted: false,
        loaded: 0,
        retry: 0,
        total: 0,
        chunkCount: 0,
        bwEstimate: 0,
        loading: { start: 0, first: 0, end: 0 },
        parsing: { start: 0, end: 0 },
        buffering: { start: 0, first: 0, end: 0 },
      };
    }

    destroy() {
      this.aborted = true;
    }

    abort() {
      this.aborted = true;
      this.stats.aborted = true;
    }

    async load(context, config, callbacks) {
      this.aborted = false;
      const now = performance.now();
      this.stats.loading = { start: now, first: 0, end: 0 };

      const headers = { ...(customHeaders || {}) };
      if (context.rangeStart !== undefined && context.rangeEnd !== undefined) {
        headers.Range = `bytes=${context.rangeStart}-${context.rangeEnd - 1}`;
      }

      const isBinary = context.responseType === 'arraybuffer';
      try {
        const res = await nativeFetch(context.url, {
          headers,
          responseType: isBinary ? 'arraybuffer' : undefined,
          timeoutMs: config?.fragLoadPolicy?.default?.maxTimeToFirstByteMs || 15000,
        });
        if (this.aborted) return;

        if (!res.ok && res.status !== 206) {
          callbacks.onError({ code: res.status, text: res.statusText || `HTTP ${res.status}` }, context, res);
          return;
        }

        const firstAt = performance.now();
        const data = isBinary ? await res.arrayBuffer() : await res.text();
        if (this.aborted) return;

        const endAt = performance.now();
        const size = data instanceof ArrayBuffer ? data.byteLength : String(data).length;
        this.stats.loading.first = firstAt;
        this.stats.loading.end = endAt;
        this.stats.loaded = size;
        this.stats.total = size;

        callbacks.onSuccess({ url: res.url || context.url, data }, this.stats, context, res);
      } catch (err) {
        if (this.aborted) return;
        callbacks.onError({ code: 0, text: err?.message || 'Network error' }, context, null);
      }
    }
  };
}
