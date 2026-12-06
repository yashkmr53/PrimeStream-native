import { nativeFetch } from './native/httpClient';
import { getPlatform } from './native/platform';

const MOBILE_OTA_MANIFEST_URL =
  'https://github.com/yashkmr53/PrimeStream-native/releases/download/ota-latest/mobile-ota.json';

export async function notifyNativeAppReady() {
  if (getPlatform() !== 'capacitor') return;
  try {
    const { CapacitorUpdater } = await import('@capgo/capacitor-updater');
    await CapacitorUpdater.notifyAppReady();
  } catch {
    // Ignore outside native Capacitor WebView
  }
}

export async function getAppVersionLabel() {
  const platform = getPlatform();
  if (platform === 'capacitor') {
    try {
      const { CapacitorUpdater } = await import('@capgo/capacitor-updater');
      const cur = await CapacitorUpdater.current().catch(() => null);
      if (cur?.bundle?.version) return cur.bundle.version;
    } catch {
      // Ignore
    }
    try {
      const { App } = await import('@capacitor/app');
      const info = await App.getInfo();
      return info?.version || '1.0.0';
    } catch {
      return '1.0.0';
    }
  }
  if (platform === 'tauri') {
    try {
      const { getVersion } = await import('@tauri-apps/api/app');
      return await getVersion();
    } catch {
      return '0.1.0';
    }
  }
  return 'web';
}

async function fetchManifestWithRetry(url, maxAttempts = 2) {
  let lastError;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      const res = await nativeFetch(url, {
        headers: { 'Cache-Control': 'no-cache' },
        timeoutMs: 15000,
      });
      if ([502, 503, 504].includes(res.status) && attempt < maxAttempts - 1) {
        await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
        continue;
      }
      return res;
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts - 1) {
        await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
      }
    }
  }
  throw lastError || new Error('Network request failed');
}

export async function checkForAppUpdate() {
  const platform = getPlatform();
  if (platform === 'web') {
    return {
      supported: false,
      platform: 'web',
      updateAvailable: false,
      message: 'Web app always serves the latest release.',
    };
  }

  if (platform === 'capacitor') {
    try {
      const res = await fetchManifestWithRetry(`${MOBILE_OTA_MANIFEST_URL}?t=${Date.now()}`);
      if (!res.ok) {
        return {
          supported: true,
          platform: 'capacitor',
          updateAvailable: false,
          message: 'Already up to date.',
        };
      }
      const manifest = await res.json();
      const targetVersion = String(manifest?.version || '').trim();
      const bundleUrl = String(manifest?.url || '').trim();
      const checksum = String(manifest?.sha256 || '').trim();
      if (!targetVersion || !bundleUrl) {
        return {
          supported: true,
          platform: 'capacitor',
          updateAvailable: false,
          message: 'Already up to date.',
        };
      }

      const { CapacitorUpdater } = await import('@capgo/capacitor-updater');
      const cur = await CapacitorUpdater.current().catch(() => null);
      const activeVersion = String(cur?.bundle?.version || '').trim();

      if (activeVersion === targetVersion) {
        return {
          supported: true,
          platform: 'capacitor',
          updateAvailable: false,
          version: activeVersion,
          message: 'Already up to date.',
        };
      }

      const downloadOptions = { url: bundleUrl, version: targetVersion };
      if (checksum) downloadOptions.checksum = checksum;
      const bundle = await CapacitorUpdater.download(downloadOptions);

      return {
        supported: true,
        platform: 'capacitor',
        updateAvailable: true,
        version: targetVersion,
        actionLabel: 'Refresh',
        message: 'New update ready — Refresh',
        applyUpdate: async () => {
          await CapacitorUpdater.set({ id: bundle.id });
          if (typeof CapacitorUpdater.reload === 'function') {
            await CapacitorUpdater.reload();
          }
        },
      };
    } catch (err) {
      const detail = String(err?.message || '').trim();
      return {
        supported: true,
        platform: 'capacitor',
        updateAvailable: false,
        message: detail ? `Unable to reach update server (${detail})` : 'Unable to reach update server.',
      };
    }
  }

  if (platform === 'tauri') {
    try {
      const [{ check }, { relaunch }] = await Promise.all([
        import('@tauri-apps/plugin-updater'),
        import('@tauri-apps/plugin-process'),
      ]);
      const update = await check();
      if (update?.available) {
        return {
          supported: true,
          platform: 'tauri',
          updateAvailable: true,
          version: update.version || 'latest',
          actionLabel: 'Restart',
          message: 'New update ready — Restart',
          applyUpdate: async () => {
            await update.downloadAndInstall();
            // On Windows, NSIS/MSI installers already exit and relaunch the app;
            // calling relaunch() immediately races the installer or reopens the old binary.
            const isWindows =
              typeof navigator !== 'undefined' && /win/i.test(navigator.userAgent || '');
            if (!isWindows) {
              await relaunch();
            }
          },
        };
      }
      return {
        supported: true,
        platform: 'tauri',
        updateAvailable: false,
        message: 'Already up to date.',
      };
    } catch (err) {
      const detail = String(err?.message || err || '').trim();
      return {
        supported: true,
        platform: 'tauri',
        updateAvailable: false,
        message: detail
          ? `Unable to check for updates (${detail})`
          : 'Unable to reach update server.',
      };
    }
  }

  return { supported: false, platform, updateAvailable: false };
}
