import { getPlatform } from './apiConfig';

let immersivePluginPromise = null;

async function getCapacitorImmersiveTools() {
  if (!immersivePluginPromise) {
    immersivePluginPromise = import('@capacitor/core')
      .then((cap) => ({
        ImmersiveMode: cap.registerPlugin('ImmersiveMode'),
        SystemBars: cap.SystemBars,
        SystemBarsStyle: cap.SystemBarsStyle,
      }))
      .catch(() => null);
  }
  return immersivePluginPromise;
}

export async function setPlayerImmersive(enabled, { landscape = false } = {}) {
  const platform = getPlatform();
  const active = Boolean(enabled);

  if (platform === 'capacitor') {
    const tools = await getCapacitorImmersiveTools();
    const ops = [];

    if (tools?.ImmersiveMode?.setImmersive) {
      ops.push(
        tools.ImmersiveMode.setImmersive({
          enabled: active,
          landscape: Boolean(landscape),
        }).catch(() => {})
      );
    }

    if (tools?.SystemBars) {
      ops.push(
        (active ? tools.SystemBars.hide() : tools.SystemBars.show()).catch(() => {})
      );
      if (!active && tools.SystemBarsStyle) {
        ops.push(
          tools.SystemBars.setStyle({ style: tools.SystemBarsStyle.Dark }).catch(() => {})
        );
      }
    }

    if (active && landscape) {
      ops.push(window.screen?.orientation?.lock?.('landscape')?.catch?.(() => {}));
    } else if (!active) {
      try {
        window.screen?.orientation?.unlock?.();
      } catch {
        // Ignore unsupported orientation unlock
      }
    }

    await Promise.all(ops);
    return;
  }

  if (active && landscape) {
    window.screen?.orientation?.lock?.('landscape')?.catch?.(() => {});
  } else if (!active) {
    try {
      window.screen?.orientation?.unlock?.();
    } catch {
      // Ignore
    }
  }
}

export async function setDesktopWindowFullscreen(enabled) {
  if (getPlatform() !== 'tauri') return;
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().setFullscreen(Boolean(enabled));
  } catch {
    // Ignore outside Tauri desktop window
  }
}
