import { useEffect, useRef, useState } from 'react';
import { getPlatform } from '../native/platform';
import { getTauriProxyPort } from '../native/streamPlayback';

const EMBED_HOST = 'https://www.youtube-nocookie.com';

export default function CleanTrailer({ trailerKey, title, muted, onReadyChange }) {
  const iframeRef = useRef(null);
  const [tauriPort, setTauriPort] = useState(null);
  const isTauri = getPlatform() === 'tauri';
  const revealedRef = useRef(false);
  const connectedRef = useRef(false);
  const durationRef = useRef(0);
  const loopingRef = useRef(false);
  const afterLoopRef = useRef(false);
  const isPlayingRef = useRef(false);
  const erroredRef = useRef(false);
  const fallbackTimerRef = useRef(null);
  const mutedRef = useRef(muted);
  const onReadyChangeRef = useRef(onReadyChange);

  mutedRef.current = muted;
  onReadyChangeRef.current = onReadyChange;

  const sendCommand = (func, args = []) => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    win.postMessage(
      JSON.stringify({ event: 'command', func, args }),
      '*'
    );
  };

  const disableCaptions = () => {
    sendCommand('unloadModule', ['captions']);
    sendCommand('unloadModule', ['cc']);
    sendCommand('setOption', ['captions', 'track', {}]);
    sendCommand('setOption', ['cc', 'track', {}]);
  };

  useEffect(() => {
    if (!isTauri) return undefined;
    let active = true;
    getTauriProxyPort().then((port) => {
      if (active && port) setTauriPort(port);
    });
    return () => {
      active = false;
    };
  }, [isTauri]);

  useEffect(() => {
    sendCommand(muted ? 'mute' : 'unMute');
  }, [muted]);

  useEffect(() => {
    revealedRef.current = false;
    connectedRef.current = false;
    durationRef.current = 0;
    loopingRef.current = false;
    afterLoopRef.current = false;
    isPlayingRef.current = false;
    erroredRef.current = false;
    if (fallbackTimerRef.current) {
      clearTimeout(fallbackTimerRef.current);
      fallbackTimerRef.current = null;
    }
    onReadyChangeRef.current?.(false);

    let revealTimer = null;
    let handshakeTimer = null;
    let loopDelayTimer = null;
    let attempts = 0;

    function clearRevealTimer() {
      if (revealTimer) {
        clearTimeout(revealTimer);
        revealTimer = null;
      }
    }

    function reveal() {
      if (revealedRef.current || loopingRef.current) return;
      revealedRef.current = true;
      clearRevealTimer();
      onReadyChangeRef.current?.(true);
    }

    function nudgePlayback() {
      const win = iframeRef.current?.contentWindow;
      if (!win) return;
      win.postMessage(
        JSON.stringify({ event: 'listening', id: 1, channel: 'widget' }),
        '*'
      );
      if (mutedRef.current) sendCommand('mute');
      disableCaptions();
      if (!isPlayingRef.current) {
        sendCommand('playVideo');
      }
    }

    function scheduleDelayedRepeat() {
      if (loopingRef.current) return;
      loopingRef.current = true;
      afterLoopRef.current = true;
      revealedRef.current = false;
      isPlayingRef.current = false;
      clearRevealTimer();
      // Immediately cover with crisp backdrop so YouTube's replay button never appears
      onReadyChangeRef.current?.(false);
      sendCommand('pauseVideo');

      loopDelayTimer = setTimeout(() => {
        loopDelayTimer = null;
        loopingRef.current = false;
        sendCommand('seekTo', [0, true]);
        if (mutedRef.current) sendCommand('mute');
        disableCaptions();
        sendCommand('playVideo');
      }, 2200);
    }

    handshakeTimer = setInterval(() => {
      if (connectedRef.current || attempts >= 12) {
        clearInterval(handshakeTimer);
        handshakeTimer = null;
        return;
      }
      attempts += 1;
      nudgePlayback();
    }, 350);

    function onFirstGesture() {
      if (!revealedRef.current && !loopingRef.current && !isPlayingRef.current) {
        nudgePlayback();
      }
    }
    window.addEventListener('touchstart', onFirstGesture, { passive: true });
    window.addEventListener('pointerdown', onFirstGesture, { passive: true });

    function handleMessage(event) {
      const origin = event.origin || '';
      const isYoutubeOrigin = origin.includes('youtube.com') || origin.includes('youtube-nocookie.com');
      const isTauriProxyOrigin = isTauri && origin.startsWith('http://127.0.0.1:');
      if (!isYoutubeOrigin && !isTauriProxyOrigin) return;
      if (event.source !== iframeRef.current?.contentWindow) return;
      connectedRef.current = true;

      let msg;
      try {
        msg = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
      } catch {
        return;
      }

      if (msg?.event === 'onError') {
        erroredRef.current = true;
        clearRevealTimer();
        if (fallbackTimerRef.current) {
          clearTimeout(fallbackTimerRef.current);
          fallbackTimerRef.current = null;
        }
        onReadyChangeRef.current?.(false);
        return;
      }

      if (msg?.event === 'infoDelivery' && typeof msg?.info?.duration === 'number' && msg.info.duration > 5) {
        durationRef.current = msg.info.duration;
      }

      const playerState =
        msg?.event === 'onStateChange'
          ? msg.info
          : msg?.event === 'infoDelivery' && typeof msg?.info?.playerState === 'number'
          ? msg.info.playerState
          : null;

      if (playerState !== null) {
        isPlayingRef.current = playerState === 1;
        if (playerState !== 1) {
          clearRevealTimer();
        }
      }

      const curTime =
        msg?.event === 'infoDelivery' && typeof msg?.info?.currentTime === 'number'
          ? msg.info.currentTime
          : null;

      if (loopingRef.current) {
        if (playerState === 1 && curTime !== null && curTime < 3) {
          sendCommand('pauseVideo');
        }
        return;
      }

      if (
        durationRef.current > 8 &&
        curTime !== null &&
        curTime >= durationRef.current - 1.6
      ) {
        scheduleDelayedRepeat();
        return;
      }

      if (playerState === 0) {
        scheduleDelayedRepeat();
        return;
      }

      if (msg?.event === 'onReady' || msg?.event === 'onApiChange' || playerState === 1 || playerState === 5) {
        disableCaptions();
      }

      if (msg?.event === 'onReady' || playerState === -1 || playerState === 2 || playerState === 5) {
        if (mutedRef.current) sendCommand('mute');
        if (!isPlayingRef.current) sendCommand('playVideo');
      }

      // Wait until YouTube's initial play/title/bezel UI has completely faded out before showing the iframe
      const minRevealTime = afterLoopRef.current ? 1.8 : 4.2;
      if (
        isPlayingRef.current &&
        curTime !== null &&
        curTime >= minRevealTime &&
        curTime < Math.max(minRevealTime + 1, durationRef.current - 2)
      ) {
        reveal();
      } else if (playerState === 1 && !revealedRef.current && !revealTimer) {
        revealTimer = setTimeout(reveal, afterLoopRef.current ? 2200 : 4600);
      }
    }

    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      window.removeEventListener('touchstart', onFirstGesture);
      window.removeEventListener('pointerdown', onFirstGesture);
      clearRevealTimer();
      if (handshakeTimer) clearInterval(handshakeTimer);
      if (loopDelayTimer) clearTimeout(loopDelayTimer);
      if (fallbackTimerRef.current) {
        clearTimeout(fallbackTimerRef.current);
        fallbackTimerRef.current = null;
      }
    };
  }, [trailerKey]);

  if (!trailerKey) return null;
  if (isTauri && !tauriPort) return null;

  const rawOrigin = typeof window !== 'undefined' ? window.location.origin : '';
  const isAllowedOrigin =
    /^https?:\/\/(?!127\.0\.0\.1\b|tauri\.localhost\b)/i.test(rawOrigin);
  const originParam = isAllowedOrigin ? `&origin=${encodeURIComponent(rawOrigin)}` : '';
  const encodedKey = encodeURIComponent(trailerKey);
  const src = isTauri
    ? `http://127.0.0.1:${tauriPort}/trailer?v=${encodedKey}`
    : `${EMBED_HOST}/embed/${encodedKey}?autoplay=1&mute=1&controls=0&rel=0&modestbranding=1&iv_load_policy=3&disablekb=1&fs=0&cc_load_policy=0&playsinline=1&loop=1&playlist=${encodedKey}&enablejsapi=1${originParam}`;

  return (
    <iframe
      ref={iframeRef}
      key={trailerKey}
      className="atv-hero-trailer"
      src={src}
      title={`${title} trailer`}
      referrerPolicy="no-referrer-when-downgrade"
      allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
      tabIndex={-1}
      onLoad={() => {
        const win = iframeRef.current?.contentWindow;
        if (!win) return;
        win.postMessage(
          JSON.stringify({ event: 'listening', id: 1, channel: 'widget' }),
          '*'
        );
        sendCommand(mutedRef.current ? 'mute' : 'unMute');
        disableCaptions();
        if (!connectedRef.current && !fallbackTimerRef.current && !erroredRef.current) {
          fallbackTimerRef.current = setTimeout(() => {
            fallbackTimerRef.current = null;
            if (!revealedRef.current && !loopingRef.current && !erroredRef.current) {
              revealedRef.current = true;
              onReadyChangeRef.current?.(true);
            }
          }, 4200);
        }
      }}
    />
  );
}
