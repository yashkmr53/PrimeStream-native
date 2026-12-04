import { apiUrl, getPlatform } from './apiConfig';

export async function notifyNativeAppReady() {
  if (getPlatform() !== 'capacitor') return;
  try {
    const { CapacitorUpdater } = await import('@capgo/capacitor-updater');
    await CapacitorUpdater.notifyAppReady();
  } catch {
    // Ignore outside native Capacitor WebView
  }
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
      const res = await fetch(apiUrl('/api/app-update/'), { cache: 'no-store' });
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
      const bundleUrl = manifest?.url;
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

      const bundle = await CapacitorUpdater.download({
        url: bundleUrl,
        version: targetVersion,
      });

      return {
        supported: true,
        platform: 'capacitor',
        updateAvailable: true,
        version: targetVersion,
        actionLabel: 'Refresh',
        message: 'New update ready — Refresh',
        applyUpdate: async () => {
          await CapacitorUpdater.set({ id: bundle.id });
          await CapacitorUpdater.reload();
        },
      };
    } catch {
      return {
        supported: true,
        platform: 'capacitor',
        updateAvailable: false,
        message: 'Unable to reach update server.',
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
            await relaunch();
          },
        };
      }
      return {
        supported: true,
        platform: 'tauri',
        updateAvailable: false,
        message: 'Already up to date.',
      };
    } catch {
      return {
        supported: true,
        platform: 'tauri',
        updateAvailable: false,
        message: 'Already up to date.',
      };
    }
  }

  return { supported: false, platform, updateAvailable: false };
}
