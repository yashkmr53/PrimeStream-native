import { useEffect, useRef, useState } from 'react';

export default function CleanTrailer({ trailerKey, title, muted }) {
  const iframeRef = useRef(null);
  const [readyToShow, setReadyToShow] = useState(false);

  useEffect(() => {
    setReadyToShow(false);
  }, [trailerKey]);

  useEffect(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    win.postMessage(
      JSON.stringify({ event: 'command', func: muted ? 'mute' : 'unMute', args: [] }),
      'https://www.youtube.com'
    );
  }, [muted]);

  useEffect(() => {
    let revealTimer = null;
    let revealed = false;

    function reveal() {
      if (revealed) return;
      revealed = true;
      if (revealTimer) clearTimeout(revealTimer);
      setReadyToShow(true);
    }

    function handleMessage(event) {
      if (!event.origin.includes('youtube.com')) return;
      if (event.source !== iframeRef.current?.contentWindow) return;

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

      if (curTime !== null && curTime >= 4.5) {
        reveal();
      } else if (playerState === 1 && !revealed && !revealTimer) {
        revealTimer = setTimeout(reveal, 4800);
      } else if (playerState === 0) {
        const win = iframeRef.current?.contentWindow;
        if (win) {
          win.postMessage(
            JSON.stringify({ event: 'command', func: 'seekTo', args: [0, true] }),
            'https://www.youtube.com'
          );
          win.postMessage(
            JSON.stringify({ event: 'command', func: 'playVideo', args: [] }),
            'https://www.youtube.com'
          );
        }
      }
    }

    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      if (revealTimer) clearTimeout(revealTimer);
    };
  }, [trailerKey]);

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
      className={`atv-hero-trailer ${readyToShow ? 'ready' : ''}`}
      src={src}
      title={`${title} trailer`}
      allow="autoplay; encrypted-media; picture-in-picture"
      tabIndex={-1}
      onLoad={() => {
        const win = iframeRef.current?.contentWindow;
        if (!win) return;
        win.postMessage(
          JSON.stringify({ event: 'listening', id: 1, channel: 'widget' }),
          'https://www.youtube.com'
        );
        if (!muted) {
          win.postMessage(
            JSON.stringify({ event: 'command', func: 'unMute', args: [] }),
            'https://www.youtube.com'
          );
        }
      }}
    />
  );
}
