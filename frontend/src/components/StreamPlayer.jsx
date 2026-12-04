import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  ArrowLeftIcon,
  CaptionsIcon,
  EpisodesIcon,
  ExitFullscreenIcon,
  ForwardIcon,
  FullscreenIcon,
  GlobeIcon,
  LayersIcon,
  NextTrackIcon,
  PauseIcon,
  PipIcon,
  PlayIcon,
  RewindIcon,
  SlidersIcon,
  SpeedIcon,
  VolumeOffIcon,
  VolumeOnIcon,
  ZoomIcon,
} from './Icons';

const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2];
const ZOOM_MODES = [
  { id: 'fill', label: 'Fill' },
  { id: 'fit', label: 'Fit' },
  { id: 'zoom', label: '1.25x' },
];
const MIN_DURATION_SEC = 300; // 5 minutes

const LANG_PATTERNS = [
  ['English', /\b(english|eng)\b/i],
  ['Hindi', /\b(hindi|hin)\b/i],
  ['Bengali', /\b(bengali|bangla|ben)\b/i],
  ['Tamil', /\b(tamil|tam)\b/i],
  ['Telugu', /\b(telugu|tel)\b/i],
  ['Japanese', /\b(japanese|jap|jpn|sub|dub)\b/i],
  ['Korean', /\b(korean|kor)\b/i],
  ['French', /\b(french|fre|fra)\b/i],
  ['Spanish', /\b(spanish|spa|esp)\b/i],
  ['Italian', /\b(italian|ita)\b/i],
  ['Portuguese', /\b(portuguese|por)\b/i],
  ['Arabic', /\b(arabic|ara)\b/i],
  ['Multi Audio', /\b(multi[\s-]?lang|multi[\s-]?dub|dual[\s-]?audio)\b/i],
];

function normalizeQualityLabel(rawQuality) {
  const q = String(rawQuality || '').trim();
  if (!q) return 'Auto';
  if (/2160|4k|uhd/i.test(q)) return '4K';
  if (/1440/i.test(q)) return '1440p';
  if (/1080/i.test(q)) return '1080p';
  if (/720/i.test(q)) return '720p';
  if (/480/i.test(q)) return '480p';
  if (/360/i.test(q)) return '360p';
  return q;
}

function qualityRank(label) {
  if (/2160|4k/i.test(label)) return 5;
  if (/1440/i.test(label)) return 4;
  if (/1080/i.test(label)) return 3;
  if (/720/i.test(label)) return 2;
  if (/480/i.test(label)) return 1;
  return 0;
}

function detectStreamLanguage(stream) {
  const explicit = stream.language || stream.lang || stream.audio;
  const haystack = `${explicit || ''} ${stream.name || ''} ${stream.title || ''}`;
  for (const [label, regex] of LANG_PATTERNS) {
    if (regex.test(haystack)) return label;
  }
  return explicit ? String(explicit) : 'Original';
}

function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

function srtToVtt(text) {
  const clean = text.replace(/^\uFEFF/, '');
  if (clean.trimStart().startsWith('WEBVTT')) return clean;
  const converted = clean.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
  return `WEBVTT\n\n${converted}`;
}

export default function StreamPlayer({
  title,
  subtitle,
  logoUrl,
  mediaType,
  season,
  episode,
  episodes = [],
  onSelectEpisode,
  streams,
  activeIndex,
  onSelectIndex,
  loadingStreams,
  streamError,
  onLoadMoreSources,
  hasMoreSources,
  onClose,
}) {
  const overlayRef = useRef(null);
  const videoRef = useRef(null);
  const hlsRef = useRef(null);
  const subtitleFileRef = useRef(null);
  const hideHudTimerRef = useRef(null);

  const [logoBroken, setLogoBroken] = useState(false);
  const [zoomIndex, setZoomIndex] = useState(0); // 0 = 'fill' default
  const [speed, setSpeed] = useState(1);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedPct, setBufferedPct] = useState(0);
  const [hoverSeek, setHoverSeek] = useState(null); // { pct, time }
  const [hoverThumbUrl, setHoverThumbUrl] = useState('');
  const seekBarRef = useRef(null);
  const volBarRef = useRef(null);
  const thumbVideoRef = useRef(null);
  const thumbCanvasRef = useRef(null);
  const thumbCacheRef = useRef(new Map());
  const thumbPendingBucketRef = useRef(null);
  const thumbThrottleRef = useRef(0);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [isPip, setIsPip] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [hudVisible, setHudVisible] = useState(true);
  const [viewportInfo, setViewportInfo] = useState(() => ({
    isMobile: typeof window !== 'undefined' ? window.innerWidth <= 767 : false,
    isPortrait: typeof window !== 'undefined' ? window.innerHeight > window.innerWidth : false,
  }));
  const forceLandscape = viewportInfo.isMobile && viewportInfo.isPortrait;
  const swipeStartRef = useRef(null);

  const [openMenu, setOpenMenu] = useState(null);
  const [activeSubKey, setActiveSubKey] = useState('off');
  const [customSubTrack, setCustomSubTrack] = useState(null);

  const [hlsLevels, setHlsLevels] = useState([]);
  const [activeHlsLevel, setActiveHlsLevel] = useState(-1);
  const [hlsAudioTracks, setHlsAudioTracks] = useState([]);
  const [activeHlsAudio, setActiveHlsAudio] = useState(-1);

  const [unavailableMap, setUnavailableMap] = useState({});
  const unavailableRef = useRef({});
  const [playbackError, setPlaybackError] = useState('');

  const activeStream = streams[activeIndex] || null;
  const isCurrentUnavailable = Boolean(unavailableMap[activeIndex]);
  const zoomMode = ZOOM_MODES[zoomIndex];

  useEffect(() => {
    const prevHtmlOverflow = document.documentElement.style.overflow;
    const prevBodyOverflow = document.body.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';

    function updateViewport() {
      setViewportInfo({
        isMobile: window.innerWidth <= 767,
        isPortrait: window.innerHeight > window.innerWidth,
      });
    }
    window.addEventListener('resize', updateViewport);
    window.addEventListener('orientationchange', updateViewport);

    if (window.innerWidth <= 767) {
      screen.orientation?.lock?.('landscape').catch(() => {});
    }

    return () => {
      document.documentElement.style.overflow = prevHtmlOverflow;
      document.body.style.overflow = prevBodyOverflow;
      window.removeEventListener('resize', updateViewport);
      window.removeEventListener('orientationchange', updateViewport);
      screen.orientation?.unlock?.();
    };
  }, []);

  useEffect(() => {
    setLogoBroken(false);
  }, [logoUrl]);

  useEffect(() => {
    unavailableRef.current = {};
    setUnavailableMap({});
    setPlaybackError('');
    setActiveSubKey('off');
    setOpenMenu(null);
    thumbCacheRef.current.clear();
    setHoverThumbUrl('');
  }, [title, subtitle]);

  const enrichedStreams = useMemo(
    () =>
      streams.map((s, idx) => ({
        ...s,
        idx,
        qualityLabel: normalizeQualityLabel(s.quality),
        languageLabel: detectStreamLanguage(s),
      })),
    [streams]
  );

  const availableResolutions = useMemo(() => {
    const unique = new Set(
      enrichedStreams.filter((s) => !unavailableMap[s.idx]).map((s) => s.qualityLabel)
    );
    return Array.from(unique).sort((a, b) => qualityRank(b) - qualityRank(a));
  }, [enrichedStreams, unavailableMap]);

  const availableLanguages = useMemo(() => {
    const unique = new Set(
      enrichedStreams.filter((s) => !unavailableMap[s.idx]).map((s) => s.languageLabel)
    );
    return Array.from(unique);
  }, [enrichedStreams, unavailableMap]);

  const nextEpisodes = useMemo(() => {
    if (mediaType !== 'tv' || !episodes.length) return [];
    const curEp = Number(episode) || 1;
    return episodes.filter((ep) => Number(ep.episodeNumber) > curEp);
  }, [mediaType, episodes, episode]);

  const nextEpisode = nextEpisodes[0] || null;

  const streamTracks = useMemo(() => {
    if (!activeStream || !Array.isArray(activeStream.subtitles)) return [];
    return activeStream.subtitles
      .filter((s) => s && typeof s.url === 'string' && s.url.startsWith('http'))
      .map((s, idx) => {
        const params = new URLSearchParams({ url: s.url, vtt: '1' });
        if (activeStream.headers && Object.keys(activeStream.headers).length) {
          params.set('headers', JSON.stringify(activeStream.headers));
        }
        return {
          key: `remote-${idx}`,
          label: s.language || s.name || s.label || `Track ${idx + 1}`,
          src: `/api/proxy/?${params.toString()}`,
        };
      });
  }, [activeStream]);

  const allSubTracks = useMemo(() => {
    const list = [...streamTracks];
    if (customSubTrack) list.push(customSubTrack);
    return list;
  }, [streamTracks, customSubTrack]);

  useEffect(() => {
    return () => {
      if (customSubTrack?.blobUrl) {
        URL.revokeObjectURL(customSubTrack.blobUrl);
      }
    };
  }, [customSubTrack]);

  const playbackUrl = useMemo(() => {
    if (!activeStream) return '';
    const params = new URLSearchParams({ url: activeStream.url });
    if (activeStream.headers && Object.keys(activeStream.headers).length) {
      params.set('headers', JSON.stringify(activeStream.headers));
    }
    return `/api/proxy/?${params.toString()}`;
  }, [activeStream]);

  const bumpHud = useCallback(() => {
    setHudVisible(true);
    if (hideHudTimerRef.current) clearTimeout(hideHudTimerRef.current);
    hideHudTimerRef.current = setTimeout(() => {
      if (!openMenu) {
        setHudVisible(false);
      }
    }, 3500);
  }, [openMenu]);

  useEffect(() => {
    bumpHud();
    return () => {
      if (hideHudTimerRef.current) clearTimeout(hideHudTimerRef.current);
    };
  }, [bumpHud]);

  const markUnavailableAndAdvance = useCallback(
    (failedIdx, reason) => {
      if (unavailableRef.current[failedIdx]) return;
      const nextMap = { ...unavailableRef.current, [failedIdx]: reason };
      unavailableRef.current = nextMap;
      setUnavailableMap(nextMap);

      const failedStream = streams[failedIdx];
      let nextIdx = streams.findIndex(
        (s, i) => !nextMap[i] && failedStream && s.providerId !== failedStream.providerId
      );
      if (nextIdx === -1) {
        nextIdx = streams.findIndex((_, i) => !nextMap[i]);
      }

      if (nextIdx !== -1) {
        onSelectIndex(nextIdx);
      } else if (hasMoreSources && !loadingStreams) {
        onLoadMoreSources();
      } else {
        setPlaybackError('No playable streams found.');
      }
    },
    [streams, hasMoreSources, loadingStreams, onSelectIndex, onLoadMoreSources]
  );

  useEffect(() => {
    if (!streams.length) return;
    if (unavailableMap[activeIndex]) {
      const nextValid = streams.findIndex((_, i) => !unavailableMap[i]);
      if (nextValid !== -1) {
        onSelectIndex(nextValid);
      }
    }
  }, [streams, activeIndex, unavailableMap, onSelectIndex]);

  useEffect(() => {
    if (!activeStream || !videoRef.current || isCurrentUnavailable) return undefined;
    const video = videoRef.current;
    let hls = null;
    hlsRef.current = null;
    setHlsLevels([]);
    setActiveHlsLevel(-1);
    setHlsAudioTracks([]);
    setActiveHlsAudio(-1);
    setPlaybackError('');
    setCurrentTime(0);
    setDuration(0);
    setBufferedPct(0);
    thumbCacheRef.current.clear();
    thumbPendingBucketRef.current = null;
    setHoverThumbUrl('');

    const isHls = /\.m3u8(\?|$)/i.test(activeStream.url);
    if (isHls && Hls.isSupported()) {
      hls = new Hls();
      hlsRef.current = hls;
      hls.loadSource(playbackUrl);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, (_, data) => {
        setHlsLevels(data.levels || []);
        setActiveHlsLevel(hls.currentLevel);
        setHlsAudioTracks(hls.audioTracks || []);
        setActiveHlsAudio(hls.audioTrack);
        video.playbackRate = speed;
        video.play().catch(() => {});
      });
      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => {
        setHlsAudioTracks(hls.audioTracks || []);
        setActiveHlsAudio(hls.audioTrack);
      });
      hls.on(Hls.Events.ERROR, (_, data) => {
        if (data.fatal) {
          markUnavailableAndAdvance(activeIndex, 'Stream error');
        }
      });
    } else {
      video.src = playbackUrl;
      video.playbackRate = speed;
      video.play().catch(() => {});
    }

    return () => {
      if (hls) hls.destroy();
      hlsRef.current = null;
      video.pause();
      video.removeAttribute('src');
    };
  }, [activeStream, playbackUrl, activeIndex, isCurrentUnavailable]);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = speed;
    }
  }, [speed]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !video.textTracks) return;
    for (let i = 0; i < video.textTracks.length; i++) {
      const track = video.textTracks[i];
      track.mode = track.id === activeSubKey ? 'showing' : 'disabled';
    }
  }, [activeSubKey, allSubTracks]);

  useEffect(() => {
    function onPipChange() {
      setIsPip(document.pictureInPictureElement === videoRef.current);
    }
    function onFsChange() {
      setIsFullscreen(Boolean(document.fullscreenElement));
    }
    document.addEventListener('enterpictureinpicture', onPipChange);
    document.addEventListener('leavepictureinpicture', onPipChange);
    document.addEventListener('fullscreenchange', onFsChange);
    return () => {
      document.removeEventListener('enterpictureinpicture', onPipChange);
      document.removeEventListener('leavepictureinpicture', onPipChange);
      document.removeEventListener('fullscreenchange', onFsChange);
    };
  }, []);

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) video.play().catch(() => {});
    else video.pause();
    bumpHud();
  }, [bumpHud]);

  const seekBy = useCallback(
    (delta) => {
      const video = videoRef.current;
      if (!video) return;
      const target = Math.max(0, Math.min(video.duration || Infinity, video.currentTime + delta));
      if (Number.isFinite(target)) video.currentTime = target;
      bumpHud();
    },
    [bumpHud]
  );

  const toggleFullscreen = useCallback(() => {
    const el = overlayRef.current;
    if (!el) return;
    if (!document.fullscreenElement) {
      el.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  }, []);

  useEffect(() => {
    function handleKey(e) {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
      if (e.key === ' ') {
        e.preventDefault();
        togglePlay();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        seekBy(10);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        seekBy(-10);
      } else if (e.key === 'f' || e.key === 'F') {
        toggleFullscreen();
      } else if (e.key === 'Escape' && !document.fullscreenElement) {
        onClose();
      }
    }
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [togglePlay, seekBy, toggleFullscreen, onClose]);

  async function togglePip() {
    const video = videoRef.current;
    if (!video) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if (document.pictureInPictureEnabled && video.requestPictureInPicture) {
        await video.requestPictureInPicture();
      } else if (typeof video.webkitSetPresentationMode === 'function') {
        const nextMode =
          video.webkitPresentationMode === 'picture-in-picture' ? 'inline' : 'picture-in-picture';
        video.webkitSetPresentationMode(nextMode);
      }
    } catch {
      // Ignore PiP rejection
    }
  }

  function handleSubtitleUpload(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const vttText = srtToVtt(String(reader.result || ''));
      const blob = new Blob([vttText], { type: 'text/vtt' });
      const blobUrl = URL.createObjectURL(blob);
      setCustomSubTrack({
        key: 'local-file',
        label: file.name,
        src: blobUrl,
        blobUrl,
      });
      setActiveSubKey('local-file');
      setOpenMenu(null);
    };
    reader.readAsText(file);
  }

  function handleSelectQualityLabel(label) {
    const currentLang = enrichedStreams[activeIndex]?.languageLabel;
    const match =
      enrichedStreams.find(
        (s) => !unavailableMap[s.idx] && s.qualityLabel === label && s.languageLabel === currentLang
      ) || enrichedStreams.find((s) => !unavailableMap[s.idx] && s.qualityLabel === label);
    if (match) {
      onSelectIndex(match.idx);
    }
    setOpenMenu(null);
  }

  function handleSelectLanguageLabel(langLabel) {
    const currentQual = enrichedStreams[activeIndex]?.qualityLabel;
    const match =
      enrichedStreams.find(
        (s) => !unavailableMap[s.idx] && s.languageLabel === langLabel && s.qualityLabel === currentQual
      ) || enrichedStreams.find((s) => !unavailableMap[s.idx] && s.languageLabel === langLabel);
    if (match) {
      onSelectIndex(match.idx);
    }
    setOpenMenu(null);
  }

  function getRatioFromPointer(clientX, clientY, el) {
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    if (forceLandscape) {
      if (!rect.height) return 0;
      return Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    }
    if (!rect.width) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  }

  function handleSeekPointerDown(e) {
    e.preventDefault();
    const updateAt = (clientX, clientY) => {
      const ratio = getRatioFromPointer(clientX, clientY, seekBarRef.current);
      const nextTime = ratio * (duration || 0);
      if (videoRef.current && duration > 0) {
        videoRef.current.currentTime = nextTime;
      }
      setCurrentTime(nextTime);
    };
    updateAt(e.clientX, e.clientY);

    const onMove = (ev) => updateAt(ev.clientX, ev.clientY);
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  function handleVolumePointerDown(e) {
    e.preventDefault();
    const updateAt = (clientX, clientY) => {
      const val = getRatioFromPointer(clientX, clientY, volBarRef.current);
      setVolume(val);
      setMuted(val === 0);
      if (videoRef.current) {
        videoRef.current.volume = val;
        videoRef.current.muted = val === 0;
      }
    };
    updateAt(e.clientX, e.clientY);

    const onMove = (ev) => updateAt(ev.clientX, ev.clientY);
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  }

  function requestHoverThumb(hoverTime) {
    if (!duration || duration <= 0) return;
    const bucket = Math.max(0, Math.min(Math.floor(duration), Math.round(hoverTime / 5) * 5));
    const cached = thumbCacheRef.current.get(bucket);
    if (cached) {
      setHoverThumbUrl(cached);
      return;
    }
    const tv = thumbVideoRef.current;
    if (!tv || tv.readyState < 1) return;
    const now = Date.now();
    if (now - thumbThrottleRef.current < 140) return;
    thumbThrottleRef.current = now;
    thumbPendingBucketRef.current = bucket;
    try {
      tv.currentTime = bucket;
    } catch {
      // Ignore invalid seek on unready metadata
    }
  }

  function captureHoverThumb() {
    const tv = thumbVideoRef.current;
    const canvas = thumbCanvasRef.current;
    const bucket = thumbPendingBucketRef.current;
    if (!tv || !canvas || bucket == null) return;
    try {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(tv, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.65);
      if (thumbCacheRef.current.size > 80) {
        const firstKey = thumbCacheRef.current.keys().next().value;
        thumbCacheRef.current.delete(firstKey);
      }
      thumbCacheRef.current.set(bucket, dataUrl);
      setHoverThumbUrl(dataUrl);
    } catch {
      // Ignore tainted canvas if upstream rejects CORS
    }
  }

  const progressPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  const volumePct = muted ? 0 : Math.round(volume * 100);

  function handleOverlaySwipeStart(clientX, clientY, targetEl) {
    bumpHud();
    if (
      targetEl?.closest?.('.pv-modern-seek, .pv-modern-vol, .pv-floating-drawer, .pv-sub-popover')
    ) {
      swipeStartRef.current = null;
      return;
    }
    swipeStartRef.current = { x: clientX, y: clientY };
  }

  function handleOverlaySwipeEnd(clientX, clientY) {
    const start = swipeStartRef.current;
    swipeStartRef.current = null;
    if (!start || mediaType !== 'tv' || isFetchingInitial) return;

    const w = window.innerWidth || 1;
    const h = window.innerHeight || 1;
    let isFromBottom = false;
    let swipeUpDelta = 0;

    if (forceLandscape) {
      // Visual bottom is at screen left (x near 0); swiping up increases clientX
      isFromBottom = start.x <= w * 0.55;
      swipeUpDelta = clientX - start.x;
    } else {
      isFromBottom = start.y >= h * 0.55;
      swipeUpDelta = start.y - clientY;
    }

    if (isFromBottom && swipeUpDelta > 42) {
      setOpenMenu('episodes');
      setHudVisible(true);
    } else if (swipeUpDelta < -42 && openMenu === 'episodes') {
      setOpenMenu(null);
    }
  }

  const allFlagged =
    streams.length > 0 && streams.every((_, idx) => Boolean(unavailableMap[idx]));
  const isFetchingInitial = loadingStreams && (!activeStream || allFlagged);
  const currentMeta = enrichedStreams[activeIndex] || null;

  return (
    <div
      ref={overlayRef}
      className={`pv-player-overlay ${forceLandscape ? 'force-landscape' : ''}`}
      role="dialog"
      aria-label={`Playing ${title}`}
      onMouseMove={bumpHud}
      onTouchStart={(e) => {
        const t = e.touches[0];
        if (t) handleOverlaySwipeStart(t.clientX, t.clientY, e.target);
      }}
      onTouchEnd={(e) => {
        const t = e.changedTouches[0];
        if (t) handleOverlaySwipeEnd(t.clientX, t.clientY);
      }}
      onPointerDown={(e) => {
        if (e.pointerType !== 'mouse') {
          handleOverlaySwipeStart(e.clientX, e.clientY, e.target);
        }
      }}
      onPointerUp={(e) => {
        if (e.pointerType !== 'mouse') {
          handleOverlaySwipeEnd(e.clientX, e.clientY);
        }
      }}
    >
      <div className={`pv-player-topbar ${hudVisible || isFetchingInitial ? 'visible' : 'auto-hide'}`}>
        <div className="pv-player-left">
          <button type="button" className="pv-glass-btn" onClick={onClose}>
            <ArrowLeftIcon size={15} />
            <span>Back</span>
          </button>
          {subtitle && !isFetchingInitial && <div className="pv-player-subtitle">{subtitle}</div>}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {!isFetchingInitial && activeStream && !unavailableMap[activeIndex] && (
            <div className="pv-glass-pill">
              {currentMeta?.qualityLabel || 'Auto'} • {currentMeta?.languageLabel || 'Original'} •{' '}
              {activeStream.providerName || activeStream.providerId}
            </div>
          )}
        </div>
      </div>

      <div
        className="pv-player-stage"
        onClick={() => !isFetchingInitial && togglePlay()}
        onDoubleClick={toggleFullscreen}
      >
        <video
          ref={videoRef}
          className={`pv-video pv-zoom-${zoomMode.id}`}
          playsInline
          crossOrigin="anonymous"
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onTimeUpdate={(e) => {
            const v = e.currentTarget;
            setCurrentTime(v.currentTime);
            if (v.buffered?.length && v.duration > 0) {
              const end = v.buffered.end(v.buffered.length - 1);
              setBufferedPct(Math.min(100, (end / v.duration) * 100));
            }
          }}
          onProgress={(e) => {
            const v = e.currentTarget;
            if (v.buffered?.length && v.duration > 0) {
              const end = v.buffered.end(v.buffered.length - 1);
              setBufferedPct(Math.min(100, (end / v.duration) * 100));
            }
          }}
          onLoadedMetadata={(e) => {
            const dur = e.currentTarget.duration;
            setDuration(Number.isFinite(dur) ? dur : 0);
            if (Number.isFinite(dur) && dur > 0 && dur < MIN_DURATION_SEC) {
              markUnavailableAndAdvance(activeIndex, '< 5 min');
            }
          }}
          onEnded={() => {
            if (mediaType === 'tv' && nextEpisode && onSelectEpisode) {
              onSelectEpisode(nextEpisode);
            }
          }}
          onError={() => {
            if (activeStream && !unavailableMap[activeIndex]) {
              markUnavailableAndAdvance(activeIndex, 'Playback error');
            }
          }}
        >
          {allSubTracks.map((track) => (
            <track
              key={track.key}
              id={track.key}
              kind="subtitles"
              label={track.label}
              src={track.src}
            />
          ))}
        </video>

        {!isFetchingInitial && activeStream && !allFlagged && (
          <div
            className={`pv-mobile-center-controls ${hudVisible ? 'visible' : 'auto-hide'}`}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="pv-mobile-circle-btn"
              onClick={() => seekBy(-10)}
              aria-label="Mobile rewind 10 seconds"
            >
              <RewindIcon size={18} />
            </button>
            <button
              type="button"
              className="pv-mobile-circle-btn main"
              onClick={togglePlay}
              aria-label={playing ? 'Mobile pause' : 'Mobile play'}
            >
              {playing ? <PauseIcon size={24} /> : <PlayIcon size={24} />}
            </button>
            <button
              type="button"
              className="pv-mobile-circle-btn"
              onClick={() => seekBy(10)}
              aria-label="Mobile fast forward 10 seconds"
            >
              <ForwardIcon size={18} />
            </button>
          </div>
        )}

        {isFetchingInitial && (
          <div className="pv-crazy-loader" onClick={(e) => e.stopPropagation()}>
            <div className="pv-loader-aura" />
            <div className="pv-orbital-core">
              <div className="pv-ring pv-ring-1" />
              <div className="pv-ring pv-ring-2" />
              <div className="pv-ring pv-ring-3" />
              <div className="pv-loader-eq">
                <span />
                <span />
                <span />
                <span />
                <span />
              </div>
            </div>
            <div className="pv-loader-sub">Loading</div>
          </div>
        )}

        {!loadingStreams && (!activeStream || allFlagged) && (
          <div className="pv-player-status interactive" onClick={(e) => e.stopPropagation()}>
            <div className="pv-error-text">
              {playbackError || streamError || 'Stream unavailable.'}
            </div>
            {hasMoreSources && (
              <button type="button" className="pv-watch-btn" onClick={onLoadMoreSources}>
                Retry
              </button>
            )}
          </div>
        )}

        {activeStream && !/\.m3u8(\?|$)/i.test(activeStream.url) && (
          <video
            ref={thumbVideoRef}
            src={playbackUrl}
            preload="metadata"
            muted
            playsInline
            crossOrigin="anonymous"
            style={{ display: 'none' }}
            onSeeked={captureHoverThumb}
          />
        )}
        <canvas ref={thumbCanvasRef} width={160} height={90} style={{ display: 'none' }} />
      </div>

      {!isFetchingInitial && openMenu === 'sources' && (
        <div className="pv-floating-drawer mac-glass" onClick={(e) => e.stopPropagation()}>
          <div className="pv-sources-drawer-head">
            <strong>Switch Stream Source</strong>
            <div style={{ display: 'flex', gap: 8 }}>
              {hasMoreSources && !loadingStreams && (
                <button type="button" className="pv-ctrl-btn" onClick={onLoadMoreSources}>
                  + Scan More
                </button>
              )}
              <button type="button" className="pv-ctrl-btn" onClick={() => setOpenMenu(null)}>
                Done
              </button>
            </div>
          </div>
          <div className="pv-sources-strip">
            {enrichedStreams.map((s) => {
              const reason = unavailableMap[s.idx];
              return (
                <button
                  key={`${s.providerId}-${s.idx}`}
                  type="button"
                  disabled={Boolean(reason)}
                  className={`pv-source-pill ${s.idx === activeIndex && !reason ? 'active' : ''} ${
                    reason ? 'unavailable' : ''
                  }`}
                  onClick={() => {
                    onSelectIndex(s.idx);
                    setOpenMenu(null);
                  }}
                >
                  {s.qualityLabel} • {s.languageLabel} • {s.providerName || s.providerId}
                  {reason ? ` (${reason})` : ''}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {!isFetchingInitial && openMenu === 'episodes' && mediaType === 'tv' && (
        <div className="pv-floating-drawer mac-glass" onClick={(e) => e.stopPropagation()}>
          <div className="pv-sources-drawer-head">
            <strong>Next Episodes (Season {season})</strong>
            <button type="button" className="pv-ctrl-btn" onClick={() => setOpenMenu(null)}>
              Done
            </button>
          </div>
          {!nextEpisodes.length ? (
            <div className="pv-player-subtitle">
              You are watching the latest episode of Season {season}.
            </div>
          ) : (
            <div className="pv-next-ep-rail">
              {nextEpisodes.map((ep) => (
                <button
                  key={ep.episodeNumber}
                  type="button"
                  className="pv-next-ep-card"
                  onClick={() => {
                    setOpenMenu(null);
                    onSelectEpisode?.(ep);
                  }}
                >
                  <div className="pv-next-ep-media">
                    {ep.stillUrl ? (
                      <img src={ep.stillUrl} alt={ep.name} />
                    ) : (
                      <div className="pv-next-ep-placeholder">
                        S{season} E{ep.episodeNumber}
                      </div>
                    )}
                    <span className="pv-ep-num-badge">E{ep.episodeNumber}</span>
                    <span className="pv-ep-play-badge" aria-hidden="true">
                      <PlayIcon size={12} />
                    </span>
                  </div>
                  <div className="pv-next-ep-meta">
                    <div className="pv-next-ep-title">
                      {ep.episodeNumber}. {ep.name}
                    </div>
                    {ep.runtime && <div className="pv-next-ep-runtime">{ep.runtime} min</div>}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {!isFetchingInitial && openMenu === 'quality' && (
        <div className="pv-sub-popover mac-glass" onClick={(e) => e.stopPropagation()}>
          <div className="pv-sub-title">Resolution</div>
          {hlsLevels.length > 1 && (
            <>
              <button
                type="button"
                className={`pv-sub-item ${activeHlsLevel === -1 ? 'active' : ''}`}
                onClick={() => {
                  if (hlsRef.current) hlsRef.current.currentLevel = -1;
                  setActiveHlsLevel(-1);
                  setOpenMenu(null);
                }}
              >
                HLS Auto
              </button>
              {hlsLevels.map((lvl, idx) => (
                <button
                  key={`hls-q-${idx}`}
                  type="button"
                  className={`pv-sub-item ${activeHlsLevel === idx ? 'active' : ''}`}
                  onClick={() => {
                    if (hlsRef.current) hlsRef.current.currentLevel = idx;
                    setActiveHlsLevel(idx);
                    setOpenMenu(null);
                  }}
                >
                  {lvl.height ? `${lvl.height}p` : `Level ${idx + 1}`}
                </button>
              ))}
              <div className="pv-sub-divider" />
            </>
          )}
          {availableResolutions.map((qLabel) => (
            <button
              key={qLabel}
              type="button"
              className={`pv-sub-item ${currentMeta?.qualityLabel === qLabel ? 'active' : ''}`}
              onClick={() => handleSelectQualityLabel(qLabel)}
            >
              {qLabel}
            </button>
          ))}
        </div>
      )}

      {!isFetchingInitial && openMenu === 'language' && (
        <div className="pv-sub-popover mac-glass" onClick={(e) => e.stopPropagation()}>
          <div className="pv-sub-title">Audio Language</div>
          {hlsAudioTracks.length > 1 && (
            <>
              {hlsAudioTracks.map((trk, idx) => (
                <button
                  key={`hls-a-${idx}`}
                  type="button"
                  className={`pv-sub-item ${activeHlsAudio === idx ? 'active' : ''}`}
                  onClick={() => {
                    if (hlsRef.current) hlsRef.current.audioTrack = idx;
                    setActiveHlsAudio(idx);
                    setOpenMenu(null);
                  }}
                >
                  {trk.name || trk.lang || `Audio ${idx + 1}`}
                </button>
              ))}
              <div className="pv-sub-divider" />
            </>
          )}
          {availableLanguages.map((langLabel) => (
            <button
              key={langLabel}
              type="button"
              className={`pv-sub-item ${currentMeta?.languageLabel === langLabel ? 'active' : ''}`}
              onClick={() => handleSelectLanguageLabel(langLabel)}
            >
              {langLabel}
            </button>
          ))}
        </div>
      )}

      {!isFetchingInitial && openMenu === 'subtitles' && (
        <div className="pv-sub-popover mac-glass" onClick={(e) => e.stopPropagation()}>
          <div className="pv-sub-title">Subtitles</div>
          <button
            type="button"
            className={`pv-sub-item ${activeSubKey === 'off' ? 'active' : ''}`}
            onClick={() => {
              setActiveSubKey('off');
              setOpenMenu(null);
            }}
          >
            Off
          </button>
          {allSubTracks.map((t) => (
            <button
              key={t.key}
              type="button"
              className={`pv-sub-item ${activeSubKey === t.key ? 'active' : ''}`}
              onClick={() => {
                setActiveSubKey(t.key);
                setOpenMenu(null);
              }}
            >
              {t.label}
            </button>
          ))}
          <button
            type="button"
            className="pv-sub-item"
            onClick={() => subtitleFileRef.current?.click()}
          >
            Load .srt / .vtt file...
          </button>
          <input
            ref={subtitleFileRef}
            type="file"
            accept=".srt,.vtt"
            style={{ display: 'none' }}
            onChange={handleSubtitleUpload}
          />
        </div>
      )}

      {!isFetchingInitial && (
        <div
          className={`pv-player-hud ${hudVisible ? 'visible' : 'auto-hide'}`}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="pv-hud-logo-row">
            {logoUrl && !logoBroken ? (
              <img
                src={logoUrl}
                alt={title}
                className="pv-player-logo-bl"
                onError={() => setLogoBroken(true)}
              />
            ) : (
              <div className="pv-player-title-bl">{title}</div>
            )}
          </div>

          <div className="pv-seek-row">
            <span className="pv-time">{formatTime(currentTime)}</span>
            <div
              ref={seekBarRef}
              className="pv-modern-seek"
              role="slider"
              tabIndex={0}
              aria-label="Seek timeline"
              aria-valuemin={0}
              aria-valuemax={Math.floor(duration || 0)}
              aria-valuenow={Math.floor(currentTime)}
              onPointerDown={handleSeekPointerDown}
              onPointerMove={(e) => {
                const ratio = getRatioFromPointer(e.clientX, e.clientY, seekBarRef.current);
                const hoverTime = ratio * (duration || 0);
                setHoverSeek({ pct: ratio * 100, time: hoverTime });
                requestHoverThumb(hoverTime);
              }}
              onPointerLeave={() => {
                setHoverSeek(null);
              }}
            >
              <div className="pv-modern-track">
                <div className="pv-modern-buffered" style={{ width: `${bufferedPct}%` }} />
                <div className="pv-modern-fill" style={{ width: `${progressPct}%` }} />
              </div>
              {hoverSeek && duration > 0 && (
                <div
                  className="pv-seek-tooltip mac-glass"
                  style={{ left: `${Math.max(7, Math.min(93, hoverSeek.pct))}%` }}
                >
                  {hoverThumbUrl && (
                    <img
                      src={hoverThumbUrl}
                      alt=""
                      className="pv-seek-thumb-img"
                    />
                  )}
                  <span className="pv-seek-thumb-time">{formatTime(hoverSeek.time)}</span>
                </div>
              )}
            </div>
            <span className="pv-time">{formatTime(duration)}</span>
          </div>

          <div className="pv-glass-bar">
            <div className="pv-ctrl-group">
              <button
                type="button"
                className="pv-ctrl-btn primary"
                onClick={togglePlay}
                aria-label={playing ? 'Pause' : 'Play'}
                title={playing ? 'Pause' : 'Play'}
              >
                {playing ? <PauseIcon size={14} /> : <PlayIcon size={14} />}
              </button>
              <button
                type="button"
                className="pv-ctrl-btn"
                onClick={() => seekBy(-10)}
                aria-label="Rewind 10 seconds"
                title="Rewind 10s"
              >
                <RewindIcon size={13} />
                <span>10s</span>
              </button>
              <button
                type="button"
                className="pv-ctrl-btn"
                onClick={() => seekBy(10)}
                aria-label="Fast forward 10 seconds"
                title="Fast forward 10s"
              >
                <span>10s</span>
                <ForwardIcon size={13} />
              </button>
              <button
                type="button"
                className="pv-ctrl-btn"
                onClick={() => seekBy(30)}
                aria-label="Fast forward 30 seconds"
                title="Fast forward 30s"
              >
                <span>30s</span>
                <ForwardIcon size={13} />
              </button>

              <div className="pv-vol-wrap">
                <button
                  type="button"
                  className="pv-ctrl-btn"
                  onClick={() => {
                    const nextMuted = !muted;
                    setMuted(nextMuted);
                    if (videoRef.current) videoRef.current.muted = nextMuted;
                  }}
                  aria-label={muted ? 'Unmute' : 'Mute'}
                  title={muted ? 'Unmute' : 'Mute'}
                >
                  {muted || volume === 0 ? <VolumeOffIcon size={14} /> : <VolumeOnIcon size={14} />}
                </button>
                <div
                  ref={volBarRef}
                  className="pv-modern-vol"
                  role="slider"
                  tabIndex={0}
                  aria-label="Volume"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={volumePct}
                  onPointerDown={handleVolumePointerDown}
                >
                  <div className="pv-modern-track">
                    <div className="pv-modern-vol-fill" style={{ width: `${volumePct}%` }} />
                  </div>
                </div>
              </div>
            </div>

            <div className="pv-ctrl-group">
              {mediaType === 'tv' && (
                <>
                  <button
                    type="button"
                    className={`pv-ctrl-btn pv-episodes-ctrl-btn ${openMenu === 'episodes' ? 'active' : ''}`}
                    onClick={() =>
                      setOpenMenu((prev) => (prev === 'episodes' ? null : 'episodes'))
                    }
                    aria-label="Next episodes"
                    title="Next Episodes"
                  >
                    <EpisodesIcon size={14} />
                    <span>Ep ({nextEpisodes.length})</span>
                  </button>
                  {nextEpisode && (
                    <button
                      type="button"
                      className="pv-ctrl-btn"
                      onClick={() => onSelectEpisode?.(nextEpisode)}
                      aria-label="Play next episode"
                      title={`Next: E${nextEpisode.episodeNumber}`}
                    >
                      <span>E{nextEpisode.episodeNumber}</span>
                      <NextTrackIcon size={13} />
                    </button>
                  )}
                </>
              )}

              <button
                type="button"
                className={`pv-ctrl-btn ${openMenu === 'quality' ? 'active' : ''}`}
                onClick={() => setOpenMenu((prev) => (prev === 'quality' ? null : 'quality'))}
                aria-label="Resolution"
                title="Resolution"
              >
                <SlidersIcon size={13} />
                <span>{currentMeta?.qualityLabel || 'Auto'}</span>
              </button>

              <button
                type="button"
                className={`pv-ctrl-btn ${openMenu === 'language' ? 'active' : ''}`}
                onClick={() => setOpenMenu((prev) => (prev === 'language' ? null : 'language'))}
                aria-label="Audio language"
                title="Language"
              >
                <GlobeIcon size={13} />
                <span>{currentMeta?.languageLabel || 'Original'}</span>
              </button>

              <button
                type="button"
                className="pv-ctrl-btn"
                onClick={() => {
                  const idx = SPEED_OPTIONS.indexOf(speed);
                  setSpeed(SPEED_OPTIONS[(idx + 1) % SPEED_OPTIONS.length]);
                }}
                aria-label="Playback speed"
                title="Playback speed"
              >
                <SpeedIcon size={13} />
                <span>{speed}x</span>
              </button>

              <button
                type="button"
                className="pv-ctrl-btn"
                onClick={() => setZoomIndex((prev) => (prev + 1) % ZOOM_MODES.length)}
                aria-label="Video zoom mode"
                title={`Zoom: ${zoomMode.label}`}
              >
                <ZoomIcon size={13} />
                <span>{zoomMode.label}</span>
              </button>

              <button
                type="button"
                className={`pv-ctrl-btn ${
                  openMenu === 'subtitles' || activeSubKey !== 'off' ? 'active' : ''
                }`}
                onClick={() => setOpenMenu((prev) => (prev === 'subtitles' ? null : 'subtitles'))}
                aria-label="Subtitles"
                title="Subtitles"
              >
                <CaptionsIcon size={14} />
              </button>

              <button
                type="button"
                className={`pv-ctrl-btn ${isPip ? 'active' : ''}`}
                onClick={togglePip}
                aria-label="Picture in Picture"
                title="Picture in Picture"
              >
                <PipIcon size={14} />
              </button>

              <button
                type="button"
                className={`pv-ctrl-btn ${openMenu === 'sources' ? 'active' : ''}`}
                onClick={() => setOpenMenu((prev) => (prev === 'sources' ? null : 'sources'))}
                aria-label="Change stream"
                title="Change stream"
              >
                <LayersIcon size={13} />
                <span>{streams.length}</span>
              </button>

              <button
                type="button"
                className="pv-ctrl-btn"
                onClick={toggleFullscreen}
                aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
                title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
              >
                {isFullscreen ? <ExitFullscreenIcon size={14} /> : <FullscreenIcon size={14} />}
              </button>
            </div>
          </div>

          {mediaType === 'tv' && nextEpisodes.length > 0 && (
            <button
              type="button"
              className="pv-swipe-up-handle"
              onClick={() => setOpenMenu((prev) => (prev === 'episodes' ? null : 'episodes'))}
              aria-label="Swipe up for next episodes"
            >
              <span className="pv-swipe-up-pill" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
