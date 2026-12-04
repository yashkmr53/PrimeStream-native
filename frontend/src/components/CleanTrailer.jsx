import { useEffect, useRef } from 'react';

export default function CleanTrailer({ trailerKey, title, muted, onReadyChange }) {
  const iframeRef = useRef(null);
  const revealedRef = useRef(false);
  const connectedRef = useRef(false);

  const sendCommand = (func, args = []) => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    win.postMessage(
      JSON.stringify({ event: 'command', func, args }),
      'https://www.youtube.com'
    );
  };

  useEffect(() => {
    revealedRef.current = false;
    connectedRef.current = false;
    onReadyChange?.(false);
  }, [trailerKey, onReadyChange]);

  useEffect(() => {
    sendCommand(muted ? 'mute' : 'unMute');
  }, [muted]);

  useEffect(() => {
    let revealTimer = null;
    let handshakeTimer = null;
    let attempts = 0;

    function reveal() {
      if (revealedRef.current) return;
      revealedRef.current = true;
      if (revealTimer) clearTimeout(revealTimer);
      onReadyChange?.(true);
    }

    function nudgePlayback() {
      const win = iframeRef.current?.contentWindow;
      if (!win) return;
      win.postMessage(
        JSON.stringify({ event: 'listening', id: 1, channel: 'widget' }),
        'https://www.youtube.com'
      );
      if (muted) sendCommand('mute');
      sendCommand('playVideo');
    }

    // Retry YouTube widget handshake on slower mobile networks until messages arrive
    handshakeTimer = setInterval(() => {
      if (connectedRef.current || attempts >= 12) {
        clearInterval(handshakeTimer);
        handshakeTimer = null;
        return;
      }
      attempts += 1;
      nudgePlayback();
    }, 350);

    // If mobile browser OS paused un-interacted autoplay, kick playback on first user touch/scroll
    function onFirstGesture() {
      if (!revealedRef.current) {
        nudgePlayback();
      }
    }
    window.addEventListener('touchstart', onFirstGesture, { passive: true });
    window.addEventListener('pointerdown', onFirstGesture, { passive: true });

    function handleMessage(event) {
      if (!event.origin.includes('youtube.com')) return;
      if (event.source !== iframeRef.current?.contentWindow) return;
      connectedRef.current = true;

      let msg;
      try {
        msg = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
      } catch {
        return;
      }

      const playerState =
        msg?.event === 'onStateChange'
          ? msg.info
          : msg?.event === 'infoDelivery' && typeof msg?.info?.playerState === 'number'
          ? msg.info.playerState
          : null;

      const curTime =
        msg?.event === 'infoDelivery' && typeof msg?.info?.currentTime === 'number'
          ? msg.info.currentTime
          : null;

      if (msg?.event === 'onReady' || playerState === -1 || playerState === 2 || playerState === 5) {
        if (muted) sendCommand('mute');
        sendCommand('playVideo');
      }

      if (curTime !== null && curTime >= 3.0) {
        reveal();
      } else if (playerState === 1 && !revealedRef.current && !revealTimer) {
        revealTimer = setTimeout(reveal, 3400);
      } else if (playerState === 0) {
        sendCommand('seekTo', [0, true]);
        sendCommand('playVideo');
      }
    }

    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      window.removeEventListener('touchstart', onFirstGesture);
      window.removeEventListener('pointerdown', onFirstGesture);
      if (revealTimer) clearTimeout(revealTimer);
      if (handshakeTimer) clearInterval(handshakeTimer);
    };
  }, [trailerKey, muted, onReadyChange]);

  if (!trailerKey) return null;

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const src = `https://www.youtube.com/embed/${encodeURIComponent(
    trailerKey
  )}?autoplay=1&mute=1&controls=0&rel=0&modestbranding=1&iv_load_policy=3&disablekb=1&fs=0&cc_load_policy=0&playsinline=1&enablejsapi=1&origin=${encodeURIComponent(
    origin
  )}`;

  return (
    <iframe
      ref={iframeRef}
      key={trailerKey}
      className="atv-hero-trailer"
      src={src}
      title={`${title} trailer`}
      allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
      tabIndex={-1}
      onLoad={() => {
        const win = iframeRef.current?.contentWindow;
        if (!win) return;
        win.postMessage(
          JSON.stringify({ event: 'listening', id: 1, channel: 'widget' }),
          'https://www.youtube.com'
        );
        sendCommand(muted ? 'mute' : 'unMute');
        sendCommand('playVideo');
      }}
    />
  );
}
