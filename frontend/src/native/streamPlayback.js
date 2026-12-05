import { getPlatform } from './platform';

let cachedTauriPort = null;
let portPromise = null;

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
