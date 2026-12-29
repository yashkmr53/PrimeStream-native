import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchOpenSubtitles,
  fetchSubtitleVtt,
  getCachedProviders,
  prefetchStreams,
  translateTexts,
} from '../api';
import { getDisabledProvidersSync } from '../native/storage';
import { getPlatform } from '../native/platform';
import {
  createCapacitorHlsLoader,
  hasCustomPlaybackHeaders,
  launchCapacitorNativePlayer,
  resolveAndroidProxyUrl,
  resolveDesktopPlaybackUrl,
} from '../native/streamPlayback';
import { setDesktopWindowFullscreen, setPlayerImmersive } from '../nativeImmersive';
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
  SunIcon,
  VolumeOffIcon,
  VolumeOnIcon,
  ZoomIcon,
} from './Icons';

const BLACK_VIDEO_POSTER =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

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

function getHlsLevelQualityLabel(lvl, idx) {
  const h = Number(lvl?.height) || 0;
  const w = Number(lvl?.width) || 0;
  if (h >= 2000 || w >= 3800) return '4K';
  if (h >= 1400 || w >= 2500) return '1440p';
  if (h >= 1000 || w >= 1900) return '1080p';
  if (h >= 680 || w >= 1200) return '720p';
  if (h >= 450 || w >= 800) return '480p';
  if (h >= 340) return '360p';
  if (h > 0) return `${h}p`;
  return `Level ${idx + 1}`;
}

function qualityRank(label) {
  if (/^auto$/i.test(label)) return 1000;
  if (/2160|4k/i.test(label)) return 700;
  if (/1440/i.test(label)) return 600;
  if (/1080/i.test(label)) return 500;
  if (/720/i.test(label)) return 400;
  if (/480/i.test(label)) return 300;
  if (/360/i.test(label)) return 200;
  const match = String(label || '').match(/(\d+)\s*p/i);
  if (match) return Math.min(199, parseInt(match[1], 10));
  return 0;
}

function hasBufferedAhead(v) {
  if (!v) return false;
  if (v.readyState >= 3) return true;
  const t = v.currentTime || 0;
  for (let i = 0; i < (v.buffered?.length || 0); i++) {
    if (v.buffered.start(i) <= t + 0.1 && v.buffered.end(i) > t + 0.75) {
      return true;
    }
  }
  return false;
}

function estimateConnectionBps() {
  const conn =
    typeof navigator !== 'undefined'
      ? navigator.connection || navigator.mozConnection || navigator.webkitConnection
      : null;
  if (!conn) return 3500000;
  if (conn.saveData) return 1200000;
  const eff = String(conn.effectiveType || '').toLowerCase();
  const downlinkMbps = Number(conn.downlink) || 0;
  if (eff === '2g' || eff === 'slow-2g') return 450000;
  if (eff === '3g') return 1600000;
  if (downlinkMbps > 0) {
    return Math.min(18000000, Math.max(500000, Math.round(downlinkMbps * 850000)));
  }
  return 3500000;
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

const CAPTION_LANGUAGES = [
  { code: 'en', label: 'English' },
  { code: 'hi', label: 'Hindi' },
  { code: 'es', label: 'Spanish' },
  { code: 'fr', label: 'French' },
  { code: 'de', label: 'German' },
  { code: 'pt', label: 'Portuguese' },
  { code: 'it', label: 'Italian' },
  { code: 'ar', label: 'Arabic' },
  { code: 'bn', label: 'Bengali' },
  { code: 'ta', label: 'Tamil' },
  { code: 'te', label: 'Telugu' },
  { code: 'mr', label: 'Marathi' },
  { code: 'ja', label: 'Japanese' },
  { code: 'ko', label: 'Korean' },
  { code: 'ru', label: 'Russian' },
  { code: 'zh', label: 'Chinese' },
  { code: 'id', label: 'Indonesian' },
  { code: 'tr', label: 'Turkish' },
  { code: 'nl', label: 'Dutch' },
  { code: 'pl', label: 'Polish' },
  { code: 'uk', label: 'Ukrainian' },
  { code: 'th', label: 'Thai' },
  { code: 'vi', label: 'Vietnamese' },
];

const SUB_CODE_MAP = {
  en: ['English', 'en'], eng: ['English', 'en'],
  hi: ['Hindi', 'hi'], hin: ['Hindi', 'hi'],
  es: ['Spanish', 'es'], spa: ['Spanish', 'es'],
  fr: ['French', 'fr'], fre: ['French', 'fr'], fra: ['French', 'fr'],
  de: ['German', 'de'], ger: ['German', 'de'], deu: ['German', 'de'],
  it: ['Italian', 'it'], ita: ['Italian', 'it'],
  pt: ['Portuguese', 'pt'], por: ['Portuguese', 'pt'], pob: ['Portuguese (Brazil)', 'pt'],
  ja: ['Japanese', 'ja'], jpn: ['Japanese', 'ja'],
  ko: ['Korean', 'ko'], kor: ['Korean', 'ko'],
  ar: ['Arabic', 'ar'], ara: ['Arabic', 'ar'],
  ru: ['Russian', 'ru'], rus: ['Russian', 'ru'],
  bn: ['Bengali', 'bn'], ben: ['Bengali', 'bn'],
  ta: ['Tamil', 'ta'], tam: ['Tamil', 'ta'],
  te: ['Telugu', 'te'], tel: ['Telugu', 'te'],
  zh: ['Chinese', 'zh'], chi: ['Chinese', 'zh'], zho: ['Chinese', 'zh'],
  tr: ['Turkish', 'tr'], tur: ['Turkish', 'tr'],
  id: ['Indonesian', 'id'], ind: ['Indonesian', 'id'],
  nl: ['Dutch', 'nl'], dut: ['Dutch', 'nl'], nld: ['Dutch', 'nl'],
  pl: ['Polish', 'pl'], pol: ['Polish', 'pl'],
  uk: ['Ukrainian', 'uk'], ukr: ['Ukrainian', 'uk'],
  el: ['Greek', 'el'], ell: ['Greek', 'el'], gre: ['Greek', 'el'],
  sq: ['Albanian', 'sq'], sqi: ['Albanian', 'sq'], alb: ['Albanian', 'sq'],
  cs: ['Czech', 'cs'], ces: ['Czech', 'cs'], cze: ['Czech', 'cs'],
  sv: ['Swedish', 'sv'], swe: ['Swedish', 'sv'],
  no: ['Norwegian', 'no'], nor: ['Norwegian', 'no'], nob: ['Norwegian', 'no'], nno: ['Norwegian', 'no'],
  da: ['Danish', 'da'], dan: ['Danish', 'da'],
  fi: ['Finnish', 'fi'], fin: ['Finnish', 'fi'],
  hu: ['Hungarian', 'hu'], hun: ['Hungarian', 'hu'],
  ro: ['Romanian', 'ro'], ron: ['Romanian', 'ro'], rum: ['Romanian', 'ro'],
  bg: ['Bulgarian', 'bg'], bul: ['Bulgarian', 'bg'],
  hr: ['Croatian', 'hr'], hrv: ['Croatian', 'hr'],
  sr: ['Serbian', 'sr'], srp: ['Serbian', 'sr'],
  sk: ['Slovak', 'sk'], slk: ['Slovak', 'sk'], slo: ['Slovak', 'sk'],
  sl: ['Slovenian', 'sl'], slv: ['Slovenian', 'sl'],
  vi: ['Vietnamese', 'vi'], vie: ['Vietnamese', 'vi'],
  th: ['Thai', 'th'], tha: ['Thai', 'th'],
  ms: ['Malay', 'ms'], may: ['Malay', 'ms'], msa: ['Malay', 'ms'],
  fa: ['Persian', 'fa'], fas: ['Persian', 'fa'], per: ['Persian', 'fa'],
  he: ['Hebrew', 'he'], heb: ['Hebrew', 'he'],
  ur: ['Urdu', 'ur'], urd: ['Urdu', 'ur'],
};

function resolveSubtitleMeta(rawLabel, explicitIso2 = '') {
  const clean = String(rawLabel || '').trim();
  const key = clean.toLowerCase().replace(/\s*\(\d+\)$/, '');
  if (SUB_CODE_MAP[key]) {
    const [name, iso2] = SUB_CODE_MAP[key];
    return { name, iso2 };
  }
  if (explicitIso2 && SUB_CODE_MAP[explicitIso2.toLowerCase()]) {
    const [name, iso2] = SUB_CODE_MAP[explicitIso2.toLowerCase()];
    return { name: clean || name, iso2 };
  }
  try {
    if (typeof Intl !== 'undefined' && Intl.DisplayNames && /^[a-z]{2,3}$/i.test(key)) {
      const display = new Intl.DisplayNames(['en'], { type: 'language' }).of(key);
      if (display && display.toLowerCase() !== key) {
        return { name: display, iso2: key.slice(0, 2) };
      }
    }
  } catch {
    // Fallback below
  }
  const titled = clean
    ? clean.charAt(0).toUpperCase() + clean.slice(1)
    : 'Subtitle';
  return { name: titled, iso2: explicitIso2 || (key.length >= 2 ? key.slice(0, 2) : 'en') };
}

function parseVttTimestamp(raw) {
  const parts = raw.trim().replace(',', '.').split(':');
  if (parts.length === 3) {
    return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
  }
  if (parts.length === 2) {
    return Number(parts[0]) * 60 + Number(parts[1]);
  }
  return NaN;
}

function parseVttCues(vttText) {
  const lines = String(vttText || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n');
  const cues = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i].trim();
    if (line.includes('-->')) {
      const [rawStart, rawEndRest] = line.split('-->');
      const rawEnd = (rawEndRest || '').trim().split(/\s+/)[0];
      const start = parseVttTimestamp(rawStart);
      const end = parseVttTimestamp(rawEnd);
      i += 1;
      const textLines = [];
      while (i < lines.length && lines[i].trim() !== '') {
        textLines.push(lines[i].replace(/<[^>]+>/g, '').trim());
        i += 1;
      }
      const text = textLines.filter(Boolean).join('\n');
      if (Number.isFinite(start) && Number.isFinite(end) && text) {
        cues.push({ start, end, text });
      }
    } else {
      i += 1;
    }
  }
  return cues;
}

export default function StreamPlayer({
  tmdbId,
  title,
  subtitle,
  logoUrl,
  mediaType,
  runtime = 0,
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
  pipMode = null,
  onEnterPip,
  onRestoreFromPip,
  initialTime = 0,
  onProgress,
  onClose,
}) {
  const overlayRef = useRef(null);
  const videoRef = useRef(null);
  const hlsRef = useRef(null);
  const hideHudTimerRef = useRef(null);
  const resumeAppliedRef = useRef(false);
  const lastProgressFlushRef = useRef(0);
  const onProgressRef = useRef(onProgress);
  onProgressRef.current = onProgress;

  const [logoBroken, setLogoBroken] = useState(false);
  const [zoomIndex, setZoomIndex] = useState(0); // 0 = 'fill' default
  const [speed, setSpeed] = useState(1);
  const [playing, setPlaying] = useState(false);
  const [videoReady, setVideoReady] = useState(false);
  const [videoBuffering, setVideoBuffering] = useState(true);
  const videoReadyRef = useRef(false);
  const videoBufferingRef = useRef(true);
  const lastTimeUpdateRef = useRef(0);
  videoReadyRef.current = videoReady;
  videoBufferingRef.current = videoBuffering;
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedPct, setBufferedPct] = useState(0);
  const [hoverSeek, setHoverSeek] = useState(null); // { pct, time }
  const [hoverThumbUrl, setHoverThumbUrl] = useState('');
  const [thumbArmed, setThumbArmed] = useState(false);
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
  const [pipPos, setPipPos] = useState(null);
  const pipDragRef = useRef(null);
  const suppressPipClickRef = useRef(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const preFsZoomRef = useRef(null);
  const wasDomFsRef = useRef(false);
  const [hudVisible, setHudVisible] = useState(true);
  const hudVisibleRef = useRef(true);
  hudVisibleRef.current = hudVisible;
  const lastUiTimeSyncRef = useRef(0);
  const lastBufferedPctRef = useRef(0);
  const [viewportInfo, setViewportInfo] = useState(() => {
    if (typeof window === 'undefined') return { isMobile: false, isPortrait: false };
    const w = window.innerWidth;
    const h = window.innerHeight;
    const coarse = window.matchMedia?.('(pointer: coarse)')?.matches || false;
    return {
      isMobile: w <= 767 || (coarse && Math.min(w, h) <= 767),
      isPortrait: h > w,
    };
  });
  const forceLandscape = viewportInfo.isMobile && viewportInfo.isPortrait;
  const swipeStartRef = useRef(null);
  const stageRef = useRef(null);
  const gestureRef = useRef(null);
  const tapStateRef = useRef({
    timerId: null,
    lastTapAt: 0,
    lastSide: null,
    accumDelta: 0,
    clearFeedbackTimer: null,
  });
  const [tapSeekFeedback, setTapSeekFeedback] = useState(null); // { side: 'left' | 'right', delta: number, key: number }
  const [scrubPreview, setScrubPreview] = useState(null); // { time: number, delta: number }
  const [brightness, setBrightness] = useState(1);
  const [gestureMeter, setGestureMeter] = useState(null); // { type: 'brightness' | 'volume', pct: number, hiding?: boolean }
  const meterClearTimerRef = useRef(null);
  const meterFadeTimerRef = useRef(null);

  const [openMenu, setOpenMenu] = useState(null);
  const [activeSubKey, setActiveSubKey] = useState('off');
  const activeSubKeyRef = useRef('off');
  activeSubKeyRef.current = activeSubKey;
  const [openSubtitles, setOpenSubtitles] = useState([]);
  const [loadingOpenSubs, setLoadingOpenSubs] = useState(false);
  const [subSearchQuery, setSubSearchQuery] = useState('');
  const [liveTranslateLang, setLiveTranslateLang] = useState('original');
  const [parsedCues, setParsedCues] = useState([]);
  const [translatedTick, setTranslatedTick] = useState(0);
  const translatedCacheRef = useRef(new Map());
  const translatingKeysRef = useRef(new Set());
  const translateGenRef = useRef(0);
  const currentTimeRef = useRef(0);
  currentTimeRef.current = currentTime;

  const [hlsLevels, setHlsLevels] = useState([]);
  const [activeHlsLevel, setActiveHlsLevel] = useState(-1);
  const [resolutionMode, setResolutionMode] = useState('auto'); // 'auto' | locked quality label
  const [autoCurrentQuality, setAutoCurrentQuality] = useState('');
  const [decodedQuality, setDecodedQuality] = useState('');
  const resolutionModeRef = useRef('auto');
  resolutionModeRef.current = resolutionMode;
  const seamlessSeekRef = useRef(0);
  const stallWindowRef = useRef({ count: 0, firstAt: 0 });
  const [hlsAudioTracks, setHlsAudioTracks] = useState([]);
  const [activeHlsAudio, setActiveHlsAudio] = useState(-1);

  const [unavailableMap, setUnavailableMap] = useState({});
  const unavailableRef = useRef({});
  const [playbackError, setPlaybackError] = useState('');

  const activeStream = streams[activeIndex] || null;
  const isCurrentUnavailable = Boolean(unavailableMap[activeIndex]);
  const zoomMode = ZOOM_MODES[zoomIndex];

  useEffect(() => {
    if (pipMode) return undefined;
    const prevHtmlOverflow = document.documentElement.style.overflow;
    const prevBodyOverflow = document.body.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';
    return () => {
      document.documentElement.style.overflow = prevHtmlOverflow;
      document.body.style.overflow = prevBodyOverflow;
    };
  }, [pipMode]);

  useEffect(() => {
    if (!pipMode) setPipPos(null);
  }, [pipMode]);

  useEffect(() => {
    function updateViewport() {
      const w = window.innerWidth;
      const h = window.innerHeight;
      const coarse = window.matchMedia?.('(pointer: coarse)')?.matches || false;
      setViewportInfo({
        isMobile: w <= 767 || (coarse && Math.min(w, h) <= 767),
        isPortrait: h > w,
      });
    }
    window.addEventListener('resize', updateViewport);
    window.addEventListener('orientationchange', updateViewport);

    return () => {
      window.removeEventListener('resize', updateViewport);
      window.removeEventListener('orientationchange', updateViewport);
      if (tapStateRef.current.timerId) clearTimeout(tapStateRef.current.timerId);
      if (tapStateRef.current.clearFeedbackTimer) clearTimeout(tapStateRef.current.clearFeedbackTimer);
      if (meterClearTimerRef.current) clearTimeout(meterClearTimerRef.current);
      if (meterFadeTimerRef.current) clearTimeout(meterFadeTimerRef.current);
      setPlayerImmersive(false);
      setDesktopWindowFullscreen(false);
    };
  }, []);

  useEffect(() => {
    if (pipMode) {
      setPlayerImmersive(false);
      return;
    }
    const w = window.innerWidth;
    const h = window.innerHeight;
    const coarse = window.matchMedia?.('(pointer: coarse)')?.matches || false;
    const lockLandscape = w <= 767 || (coarse && Math.min(w, h) <= 767);
    setPlayerImmersive(true, { landscape: lockLandscape });
  }, [pipMode]);

  useEffect(() => {
    setLogoBroken(false);
  }, [logoUrl]);

  const flushProgress = useCallback((force = false) => {
    const v = videoRef.current;
    if (!v || !onProgressRef.current) return;
    const dur = v.duration;
    if (!Number.isFinite(dur) || dur < MIN_DURATION_SEC) return;
    const now = Date.now();
    if (!force && now - lastProgressFlushRef.current < 5000) return;
    lastProgressFlushRef.current = now;
    onProgressRef.current({
      currentTime: Number.isFinite(v.currentTime) ? v.currentTime : 0,
      duration: dur,
    });
  }, []);

  useEffect(() => {
    function handleBackEvent(e) {
      if (openMenu) {
        setOpenMenu(null);
        e.preventDefault();
      }
    }
    window.addEventListener('primestream:back', handleBackEvent);
    return () => window.removeEventListener('primestream:back', handleBackEvent);
  }, [openMenu]);

  useEffect(() => {
    resumeAppliedRef.current = false;
    lastProgressFlushRef.current = 0;
    seamlessSeekRef.current = 0;
    stallWindowRef.current = { count: 0, firstAt: 0 };
    unavailableRef.current = {};
    setUnavailableMap({});
    setPlaybackError('');
    setVideoReady(false);
    setVideoBuffering(true);
    setResolutionMode('auto');
    setAutoCurrentQuality('');
    setActiveSubKey('off');
    setLiveTranslateLang('original');
    setSubSearchQuery('');
    setOpenMenu(null);
    thumbCacheRef.current.clear();
    setHoverThumbUrl('');
    return () => {
      flushProgress(true);
    };
  }, [title, subtitle, flushProgress]);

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
  const enrichedStreamsRef = useRef(enrichedStreams);
  enrichedStreamsRef.current = enrichedStreams;

  const findLowerBandwidthStream = useCallback((list, currentIdx) => {
    const cur = list[currentIdx];
    if (!cur?.providerId) return null;
    const curRank = qualityRank(cur?.qualityLabel || '');
    if (curRank <= 0) return null;
    const isMatch = (s) =>
      s.idx !== currentIdx &&
      s.providerId === cur.providerId &&
      !unavailableRef.current[s.idx] &&
      qualityRank(s.qualityLabel) > 0 &&
      qualityRank(s.qualityLabel) < curRank;
    return (
      list.find((s) => s.languageLabel === cur?.languageLabel && isMatch(s)) ||
      list.find(isMatch) ||
      null
    );
  }, []);

  const hlsLevelMap = useMemo(() => {
    const map = new Map();
    if (hlsLevels.length <= 1) return map;
    hlsLevels.forEach((lvl, idx) => {
      const label = getHlsLevelQualityLabel(lvl, idx);
      const bitrate = Number(lvl?.bitrate) || 0;
      const existing = map.get(label);
      if (!existing || bitrate >= existing.bitrate) {
        map.set(label, { hlsIndex: idx, bitrate });
      }
    });
    return map;
  }, [hlsLevels]);

  const streamQualityMap = useMemo(() => {
    const map = new Map();
    const cur = enrichedStreams[activeIndex];
    enrichedStreams.forEach((s) => {
      if (unavailableMap[s.idx]) return;
      const label = s.qualityLabel;
      if (!label || label === 'Auto') return;
      const sameProvider = cur?.providerId && s.providerId === cur.providerId ? 2 : 0;
      const sameLang = cur?.languageLabel && s.languageLabel === cur.languageLabel ? 1 : 0;
      const isHls = /\.m3u8(\?|$)/i.test(s.url || '') ? 1 : 0;
      const rank = sameProvider * 100 + sameLang * 10 + isHls;
      const existing = map.get(label);
      if (!existing || rank > existing.rank) {
        map.set(label, { idx: s.idx, rank });
      }
    });
    return map;
  }, [enrichedStreams, activeIndex, unavailableMap]);

  const resolutionOptions = useMemo(() => {
    const labels = new Set();
    for (const k of hlsLevelMap.keys()) {
      if (k && k !== 'Auto') labels.add(k);
    }
    for (const k of streamQualityMap.keys()) {
      if (k && k !== 'Auto') labels.add(k);
    }
    if (labels.size > 0) {
      const sorted = Array.from(labels).sort((a, b) => qualityRank(b) - qualityRank(a));
      sorted.unshift('Auto');
      return sorted;
    }
    const q = enrichedStreams[activeIndex]?.qualityLabel;
    return q && q !== 'Auto' ? ['Auto', q] : ['Auto'];
  }, [hlsLevelMap, streamQualityMap, enrichedStreams, activeIndex]);

  const liveAutoQuality = useMemo(() => {
    if (hlsLevels.length > 1) {
      if (autoCurrentQuality && autoCurrentQuality !== 'Auto') return autoCurrentQuality;
      if (activeHlsLevel >= 0 && hlsLevels[activeHlsLevel]) {
        return getHlsLevelQualityLabel(hlsLevels[activeHlsLevel], activeHlsLevel);
      }
    }
    if (decodedQuality) return decodedQuality;
    const q = enrichedStreams[activeIndex]?.qualityLabel;
    return q && q !== 'Auto' ? q : '';
  }, [hlsLevels, activeHlsLevel, autoCurrentQuality, decodedQuality, enrichedStreams, activeIndex]);

  const activeResolutionChoice = resolutionMode === 'auto' ? 'Auto' : resolutionMode;

  const activeResolutionLabel = useMemo(() => {
    if (resolutionMode === 'auto') {
      return liveAutoQuality ? `Auto (${liveAutoQuality})` : 'Auto';
    }
    return resolutionMode;
  }, [resolutionMode, liveAutoQuality]);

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
        const meta = resolveSubtitleMeta(s.language || s.name || s.label || `Track ${idx + 1}`);
        return {
          key: `remote-${idx}`,
          label: meta.name,
          iso2: meta.iso2,
          badge: 'Embedded',
          url: s.url,
          headers: activeStream.headers || {},
        };
      });
  }, [activeStream]);

  const nextEpisodePrefetchedRef = useRef('');
  useEffect(() => {
    nextEpisodePrefetchedRef.current = '';
  }, [tmdbId, season, episode]);

  useEffect(() => {
    if (!tmdbId) {
      setOpenSubtitles([]);
      return undefined;
    }
    let cancelled = false;
    setLoadingOpenSubs(true);
    fetchOpenSubtitles({ tmdbId, mediaType, season, episode })
      .then((data) => {
        if (!cancelled) {
          setOpenSubtitles(Array.isArray(data.subtitles) ? data.subtitles : []);
        }
      })
      .catch(() => {
        if (!cancelled) setOpenSubtitles([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingOpenSubs(false);
      });

    return () => {
      cancelled = true;
    };
  }, [tmdbId, mediaType, season, episode]);

  const openSubTracks = useMemo(() => {
    return openSubtitles.map((s, idx) => {
      const meta = resolveSubtitleMeta(s.languageName || s.label || s.lang, s.iso2);
      return {
        key: `os-${s.id || idx}`,
        label: meta.name,
        iso2: meta.iso2,
        badge: s.badge || 'OpenSubtitles',
        url: s.url,
        headers: {},
      };
    });
  }, [openSubtitles]);

  const allSubTracks = useMemo(() => {
    const deduped = [];
    const seen = new Set();
    for (const track of [...streamTracks, ...openSubTracks]) {
      const normKey = track.label.toLowerCase();
      if (seen.has(normKey)) continue;
      seen.add(normKey);
      deduped.push(track);
    }
    return deduped;
  }, [streamTracks, openSubTracks]);

  const captionOptions = useMemo(() => {
    const list = allSubTracks.map((t) => ({
      ...t,
      isNative: true,
    }));
    if (allSubTracks.length > 0) {
      const nativeIso = new Set(allSubTracks.map((t) => (t.iso2 || '').toLowerCase()));
      const nativeLabels = new Set(allSubTracks.map((t) => t.label.toLowerCase()));
      for (const lang of CAPTION_LANGUAGES) {
        if (nativeIso.has(lang.code) || nativeLabels.has(lang.label.toLowerCase())) continue;
        list.push({
          key: `translate-${lang.code}`,
          label: lang.label,
          iso2: lang.code,
          badge: 'Auto-Translate',
          isNative: false,
        });
      }
    }
    const priorityWeight = (item) => {
      const iso = (item.iso2 || '').toLowerCase();
      const lbl = item.label.toLowerCase();
      if (iso === 'en' || lbl === 'english') return 0;
      if (iso === 'hi' || lbl === 'hindi') return 1;
      return item.isNative ? 2 : 3;
    };
    return list.sort((a, b) => priorityWeight(a) - priorityWeight(b));
  }, [allSubTracks]);

  const filteredCaptionOptions = useMemo(() => {
    const q = subSearchQuery.trim().toLowerCase();
    if (!q) return captionOptions;
    return captionOptions.filter(
      (t) =>
        t.label.toLowerCase().includes(q) ||
        (t.badge || '').toLowerCase().includes(q)
    );
  }, [captionOptions, subSearchQuery]);

  const prefetchedSubUrlRef = useRef('');
  useEffect(() => {
    if (!allSubTracks.length) return;
    let preferredIso = 'en';
    try {
      preferredIso = localStorage.getItem('primestream:preferred-sub-iso2') || 'en';
    } catch {
      // Ignore storage errors
    }
    const candidate =
      allSubTracks.find((t) => t.iso2 === preferredIso) ||
      allSubTracks.find((t) => t.iso2 === 'en') ||
      allSubTracks[0];
    if (candidate?.url && prefetchedSubUrlRef.current !== candidate.url) {
      prefetchedSubUrlRef.current = candidate.url;
      fetchSubtitleVtt(candidate.url, candidate.headers).catch(() => {});
    }
  }, [allSubTracks]);

  const activeTrack = useMemo(
    () => allSubTracks.find((t) => t.key === activeSubKey) || null,
    [allSubTracks, activeSubKey]
  );

  useEffect(() => {
    if (!activeTrack) {
      setParsedCues([]);
      return undefined;
    }
    try {
      if (activeTrack.iso2) {
        localStorage.setItem('primestream:preferred-sub-iso2', activeTrack.iso2);
      }
    } catch {
      // Ignore storage errors
    }
    let cancelled = false;
    fetchSubtitleVtt(activeTrack.url, activeTrack.headers)
      .then((vtt) => {
        if (!cancelled) setParsedCues(parseVttCues(vtt));
      })
      .catch(() => {
        if (!cancelled) setParsedCues([]);
      });
    return () => {
      cancelled = true;
    };
  }, [activeTrack]);

  const activeCueIndex = useMemo(() => {
    if (!parsedCues.length || activeSubKey === 'off') return -1;
    return parsedCues.findIndex((c) => currentTime >= c.start && currentTime <= c.end);
  }, [parsedCues, currentTime, activeSubKey]);

  const activeCue = activeCueIndex >= 0 ? parsedCues[activeCueIndex] : null;

  useEffect(() => {
    translateGenRef.current += 1;
  }, [activeTrack, parsedCues, liveTranslateLang]);

  useEffect(() => {
    if (
      !activeTrack ||
      !parsedCues.length ||
      liveTranslateLang === 'original' ||
      liveTranslateLang === activeTrack.iso2
    ) {
      return undefined;
    }

    // Find current or next upcoming cue index without tying cleanup to every timeupdate tick
    let startIdx = activeCueIndex;
    if (startIdx < 0) {
      startIdx = parsedCues.findIndex((c) => c.end >= currentTimeRef.current);
    }
    if (startIdx < 0) return undefined;

    const slice = parsedCues.slice(startIdx, startIdx + 24);
    const toFetch = [];
    for (const cue of slice) {
      const cacheKey = `${activeTrack.iso2}|${liveTranslateLang}|${cue.text}`;
      if (
        !translatedCacheRef.current.has(cacheKey) &&
        !translatingKeysRef.current.has(cacheKey)
      ) {
        toFetch.push({ cue, cacheKey });
      }
    }
    if (!toFetch.length) return undefined;

    for (const item of toFetch) translatingKeysRef.current.add(item.cacheKey);

    const requestGen = translateGenRef.current;
    translateTexts({
      texts: toFetch.map((x) => x.cue.text),
      sourceLang: activeTrack.iso2 || 'en',
      targetLang: liveTranslateLang,
    })
      .then((res) => {
        const list = res?.translations || [];
        toFetch.forEach((item, i) => {
          translatingKeysRef.current.delete(item.cacheKey);
          const val = typeof list[i] === 'string' ? list[i].trim() : '';
          if (val) {
            translatedCacheRef.current.set(item.cacheKey, val);
          }
        });
        if (requestGen === translateGenRef.current) {
          setTranslatedTick((t) => t + 1);
        }
      })
      .catch(() => {
        for (const item of toFetch) translatingKeysRef.current.delete(item.cacheKey);
      });

    return undefined;
  }, [activeTrack, parsedCues, activeCueIndex, liveTranslateLang]);

  const displayedCaption = useMemo(() => {
    if (!activeCue || activeSubKey === 'off') return '';
    if (
      !activeTrack ||
      liveTranslateLang === 'original' ||
      liveTranslateLang === activeTrack.iso2
    ) {
      return activeCue.text;
    }
    const key = `${activeTrack.iso2}|${liveTranslateLang}|${activeCue.text}`;
    return translatedCacheRef.current.get(key) || '';
  }, [activeCue, activeSubKey, activeTrack, liveTranslateLang, translatedTick]);

  const [playbackSource, setPlaybackSource] = useState({ forUrl: '', resolvedUrl: '' });
  const [nativePlayerActive, setNativePlayerActive] = useState(false);
  const activeStreamRef = useRef(activeStream);
  activeStreamRef.current = activeStream;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const titleRef = useRef(title);
  titleRef.current = title;
  const subtitleRef = useRef(subtitle);
  subtitleRef.current = subtitle;
  const initialTimeRef = useRef(initialTime);
  initialTimeRef.current = initialTime;

  const activeStreamUrl = activeStream?.url || '';
  const playbackUrl =
    playbackSource.forUrl === activeStreamUrl ? playbackSource.resolvedUrl : '';

  useEffect(() => {
    const stream = activeStreamRef.current;
    if (!activeStreamUrl || !stream) {
      setPlaybackSource({ forUrl: '', resolvedUrl: '' });
      setNativePlayerActive(false);
      return undefined;
    }

    let cancelled = false;
    const platform = getPlatform();
    const setResolvedUrl = (url) => {
      if (!cancelled) {
        setPlaybackSource({ forUrl: activeStreamUrl, resolvedUrl: url });
      }
    };

    if (platform === 'tauri') {
      resolveDesktopPlaybackUrl(stream).then((resolved) => {
        if (!cancelled) {
          setNativePlayerActive(false);
          setResolvedUrl(resolved || activeStreamUrl);
        }
      });
      return () => {
        cancelled = true;
      };
    }

    const isHlsStream =
      /\.m3u8(\?|$)/i.test(activeStreamUrl) ||
      /\/master\.txt(\?|$)/i.test(activeStreamUrl) ||
      /^(hls|m3u8)$/i.test(String(stream.type || stream.format || ''));
    if (platform === 'capacitor' && (isHlsStream || hasCustomPlaybackHeaders(stream))) {
      resolveAndroidProxyUrl(stream).then((proxyUrl) => {
        if (cancelled) return;
        if (proxyUrl) {
          setNativePlayerActive(false);
          setResolvedUrl(proxyUrl);
          return;
        }
        if (isHlsStream) {
          setNativePlayerActive(false);
          setResolvedUrl(activeStreamUrl);
          return;
        }
        setNativePlayerActive(true);
        setPlaybackSource({ forUrl: '', resolvedUrl: '' });
        launchCapacitorNativePlayer(stream, {
          title: titleRef.current || '',
          subtitle: subtitleRef.current || '',
          startAtSec: initialTimeRef.current || 0,
          onTimeUpdate: (sec) => {
            if (onProgressRef.current && Number.isFinite(sec)) {
              onProgressRef.current({ currentTime: sec, duration: 0 });
            }
          },
          onExit: () => {
            if (!cancelled) {
              setNativePlayerActive(false);
              onCloseRef.current?.();
            }
          },
        }).catch(() => {
          if (!cancelled) {
            setNativePlayerActive(false);
            setResolvedUrl(activeStreamUrl);
          }
        });
      });
      return () => {
        cancelled = true;
      };
    }

    setNativePlayerActive(false);
    setResolvedUrl(activeStreamUrl);
    return undefined;
  }, [activeStreamUrl]);

  const bumpHud = useCallback(() => {
    const v = videoRef.current;
    if (v) {
      if (Number.isFinite(v.currentTime)) {
        lastUiTimeSyncRef.current = performance.now();
        setCurrentTime(v.currentTime);
      }
      if (v.buffered?.length && v.duration > 0) {
        const end = v.buffered.end(v.buffered.length - 1);
        const pct = Math.min(100, (end / v.duration) * 100);
        lastBufferedPctRef.current = pct;
        setBufferedPct(pct);
      }
    }
    setHudVisible(true);
    if (hideHudTimerRef.current) clearTimeout(hideHudTimerRef.current);
    hideHudTimerRef.current = setTimeout(() => {
      if (!openMenu) {
        setHudVisible(false);
      }
    }, 3500);
  }, [openMenu]);

  const hideHud = useCallback(() => {
    if (hideHudTimerRef.current) clearTimeout(hideHudTimerRef.current);
    setOpenMenu(null);
    setHudVisible(false);
  }, []);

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
        const counts = {};
        for (const r of Object.values(nextMap)) {
          const key = String(r || 'Error');
          counts[key] = (counts[key] || 0) + 1;
        }
        const summary = Object.entries(counts)
          .map(([k, v]) => `${k}: ${v}`)
          .join(', ');
        setPlaybackError(
          summary ? `No playable streams found (${summary}).` : 'No playable streams found.'
        );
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
    if (!activeStream || !playbackUrl || nativePlayerActive || !videoRef.current || isCurrentUnavailable) return undefined;
    const video = videoRef.current;
    let hls = null;
    hlsRef.current = null;
    setHlsLevels([]);
    setActiveHlsLevel(-1);
    setAutoCurrentQuality('');
    setDecodedQuality('');
    setHlsAudioTracks([]);
    setActiveHlsAudio(-1);
    setPlaybackError('');
    setVideoReady(false);
    setVideoBuffering(true);
    setCurrentTime(0);
    setDuration(0);
    setBufferedPct(0);
    thumbCacheRef.current.clear();
    thumbPendingBucketRef.current = null;
    setHoverThumbUrl('');
    setThumbArmed(false);

    const isHls =
      /\.m3u8(\?|$)/i.test(activeStream.url) ||
      /\/master\.txt(\?|$)/i.test(activeStream.url) ||
      /^(hls|m3u8)$/i.test(String(activeStream.type || activeStream.format || ''));
    const isCapacitor = getPlatform() === 'capacitor';
    let cancelled = false;

    const fallbackDirectPlay = () => {
      if (cancelled) return;
      video.src = playbackUrl;
      video.playbackRate = speed;
      video.play().catch(() => {});
    };

    if (isHls) {
      import('hls.js')
        .then(({ default: Hls }) => {
          if (cancelled) return;
          if (!Hls.isSupported()) {
            fallbackDirectPlay();
            return;
          }
          const usingAndroidProxy =
            isCapacitor && String(playbackUrl).startsWith('http://127.0.0.1:');
          hls = new Hls({
            enableWorker: !isCapacitor || usingAndroidProxy,
            ...(isCapacitor && !usingAndroidProxy
              ? { loader: createCapacitorHlsLoader(activeStream.headers || {}) }
              : {}),
            startFragPrefetch: true,
            testBandwidth: false,
            lowLatencyMode: false,
            maxBufferLength: 24,
            maxMaxBufferLength: 60,
            maxBufferHole: 0.5,
            capLevelToPlayerSize: false,
            autoLevelCapping: -1,
            startLevel: 0,
            abrEwmaDefaultEstimate: estimateConnectionBps(),
            abrBandWidthFactor: 0.9,
            abrBandWidthUpFactor: 0.8,
          });
          hlsRef.current = hls;
          hls.loadSource(playbackUrl);
          hls.attachMedia(video);
          const syncHlsAudioTracks = () => {
            const tracks = hls.audioTracks || [];
            setHlsAudioTracks(tracks);
            if (tracks.length > 1) {
              const desiredLang = String(
                detectStreamLanguage(activeStreamRef.current || {}) || ''
              ).toLowerCase();
              if (desiredLang && desiredLang !== 'original' && desiredLang !== 'multi') {
                const curTrack = tracks[hls.audioTrack];
                const curText = `${curTrack?.name || ''} ${curTrack?.lang || ''}`.toLowerCase();
                if (!curText.includes(desiredLang)) {
                  const matchIdx = tracks.findIndex((t) =>
                    `${t?.name || ''} ${t?.lang || ''}`.toLowerCase().includes(desiredLang)
                  );
                  if (matchIdx !== -1 && matchIdx !== hls.audioTrack) {
                    hls.audioTrack = matchIdx;
                  }
                }
              }
            }
            setActiveHlsAudio(hls.audioTrack >= 0 ? hls.audioTrack : 0);
          };

          hls.on(Hls.Events.MANIFEST_PARSED, (_, data) => {
            const levels = data.levels || [];
            setHlsLevels(levels);
            const lockedMode = resolutionModeRef.current;
            if (lockedMode !== 'auto' && levels.length > 1) {
              const matchIdx = levels.findIndex(
                (lvl, idx) => getHlsLevelQualityLabel(lvl, idx) === lockedMode
              );
              if (matchIdx !== -1) {
                hls.currentLevel = matchIdx;
                setActiveHlsLevel(matchIdx);
              } else {
                hls.currentLevel = -1;
                setActiveHlsLevel(-1);
              }
            } else {
              if (levels.length > 1) {
                const estBps = estimateConnectionBps();
                const isWeakConn = estBps < 2500000;
                const targetMinHeight = estBps >= 4500000 ? 720 : 480;
                let lowestIdx = 0;
                let lowestScore = Infinity;
                let fastStartIdx = -1;
                let bestTargetScore = Infinity;
                levels.forEach((lvl, idx) => {
                  const h = Number(lvl?.height) || 0;
                  const br = Number(lvl?.bitrate) || 0;
                  const score = (h || 99999) * 1000000 + br;
                  if (score < lowestScore) {
                    lowestScore = score;
                    lowestIdx = idx;
                  }
                  if (h >= targetMinHeight && score < bestTargetScore) {
                    bestTargetScore = score;
                    fastStartIdx = idx;
                  }
                });
                const chosenStart = isWeakConn || fastStartIdx === -1 ? lowestIdx : fastStartIdx;
                hls.startLevel = chosenStart;
                hls.nextLoadLevel = chosenStart;
              }
              hls.currentLevel = -1;
              setActiveHlsLevel(-1);
            }
            syncHlsAudioTracks();
            video.playbackRate = speed;
            video.play().catch(() => {});
          });
          hls.on(Hls.Events.LEVEL_SWITCHED, (_, data) => {
            const levels = hls.levels || [];
            const lvl = levels[data.level];
            if (lvl) {
              setAutoCurrentQuality(getHlsLevelQualityLabel(lvl, data.level));
            }
          });
          hls.on(Hls.Events.FRAG_BUFFERED, () => {
            if (hasBufferedAhead(video) && (videoBufferingRef.current || !videoReadyRef.current)) {
              const dur = video.duration;
              if (!Number.isFinite(dur) || dur <= 0 || dur >= MIN_DURATION_SEC) {
                setVideoReady(true);
                setVideoBuffering(false);
              }
            }
          });
          hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => {
            syncHlsAudioTracks();
          });
          hls.on(Hls.Events.AUDIO_TRACK_SWITCHED, (_, data) => {
            if (typeof data?.id === 'number') {
              setActiveHlsAudio(data.id);
            }
          });
          let hlsRetries = 0;
          let mediaRetries = 0;
          let tauriProxyFallbackTried = false;
          hls.on(Hls.Events.ERROR, (_, data) => {
            if (data.fatal) {
              if (
                !tauriProxyFallbackTried &&
                data.type === Hls.ErrorTypes.NETWORK_ERROR &&
                getPlatform() === 'tauri' &&
                !String(playbackUrl).startsWith('http://127.0.0.1:')
              ) {
                tauriProxyFallbackTried = true;
                resolveDesktopPlaybackUrl(activeStreamRef.current, true).then((proxied) => {
                  if (!cancelled && proxied && proxied !== playbackUrl) {
                    setPlaybackSource({ forUrl: activeStreamUrl, resolvedUrl: proxied });
                  }
                });
                return;
              }
              if (data.type === Hls.ErrorTypes.NETWORK_ERROR && hlsRetries < 1) {
                hlsRetries += 1;
                hls.startLoad();
                return;
              }
              if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRetries < 1) {
                mediaRetries += 1;
                hls.recoverMediaError();
                return;
              }
              if (isCapacitor && hasCustomPlaybackHeaders(activeStreamRef.current)) {
                const curStream = activeStreamRef.current;
                setNativePlayerActive(true);
                launchCapacitorNativePlayer(curStream, {
                  title: titleRef.current || '',
                  subtitle: subtitleRef.current || '',
                  startAtSec: video.currentTime || initialTimeRef.current || 0,
                  onTimeUpdate: (sec) => {
                    if (onProgressRef.current && Number.isFinite(sec)) {
                      onProgressRef.current({ currentTime: sec, duration: 0 });
                    }
                  },
                  onExit: () => {
                    setNativePlayerActive(false);
                    onCloseRef.current?.();
                  },
                }).catch(() => {
                  setNativePlayerActive(false);
                  markUnavailableAndAdvance(activeIndex, 'Stream error');
                });
                return;
              }
              markUnavailableAndAdvance(activeIndex, 'Stream error');
            }
          });
        })
        .catch(() => {
          fallbackDirectPlay();
        });
    } else {
      fallbackDirectPlay();
    }

    const conn =
      typeof navigator !== 'undefined'
        ? navigator.connection || navigator.mozConnection || navigator.webkitConnection
        : null;
    function handleNetworkChange() {
      const nextBps = estimateConnectionBps();
      if (hlsRef.current?.config) {
        hlsRef.current.config.abrEwmaDefaultEstimate = nextBps;
      }
      if (
        resolutionModeRef.current === 'auto' &&
        (!hlsRef.current || (hlsRef.current.levels || []).length <= 1) &&
        nextBps < 3500000
      ) {
        const list = enrichedStreamsRef.current;
        const curRank = qualityRank(list[activeIndex]?.qualityLabel || '');
        if (curRank > qualityRank('720p')) {
          const better = findLowerBandwidthStream(list, activeIndex);
          if (better) {
            const pos = video.currentTime || 0;
            if (pos > 5) seamlessSeekRef.current = pos;
            onSelectIndex(better.idx);
          }
        }
      }
    }
    conn?.addEventListener?.('change', handleNetworkChange);

    return () => {
      cancelled = true;
      conn?.removeEventListener?.('change', handleNetworkChange);
      if (hls) hls.destroy();
      hlsRef.current = null;
      video.pause();
      video.removeAttribute('src');
    };
  }, [activeStreamUrl, playbackUrl, nativePlayerActive, activeIndex, isCurrentUnavailable]);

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
      track.mode = pipMode === 'native' && track.id === activeSubKey ? 'showing' : 'disabled';
    }
  }, [activeSubKey, allSubTracks, pipMode]);

  const pipModeRef = useRef(pipMode);
  pipModeRef.current = pipMode;

  useEffect(() => {
    function onEnterPipEvent() {
      setIsPip(true);
      const video = videoRef.current;
      if (video && video.paused) {
        video.play().catch(() => {});
      }
    }
    function onLeavePipEvent() {
      setIsPip(false);
      if (pipModeRef.current === 'native') {
        setTimeout(() => {
          const video = videoRef.current;
          if (video && !video.paused) {
            onRestoreFromPip?.();
          } else {
            onClose?.();
          }
        }, 90);
      }
    }
    function onFsChange() {
      const domFs = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
      if (domFs) {
        wasDomFsRef.current = true;
        setIsFullscreen(true);
      } else if (wasDomFsRef.current) {
        wasDomFsRef.current = false;
        setIsFullscreen(false);
        if (preFsZoomRef.current !== null) {
          setZoomIndex(preFsZoomRef.current);
          preFsZoomRef.current = null;
        }
      }
    }
    document.addEventListener('enterpictureinpicture', onEnterPipEvent);
    document.addEventListener('leavepictureinpicture', onLeavePipEvent);
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);
    return () => {
      document.removeEventListener('enterpictureinpicture', onEnterPipEvent);
      document.removeEventListener('leavepictureinpicture', onLeavePipEvent);
      document.removeEventListener('fullscreenchange', onFsChange);
      document.removeEventListener('webkitfullscreenchange', onFsChange);
    };
  }, [onClose, onRestoreFromPip]);

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) video.play().catch(() => {});
    else video.pause();
    bumpHud();
  }, [bumpHud]);

  const seekBy = useCallback(
    (delta, revealHud = true) => {
      const video = videoRef.current;
      if (!video) return;
      const target = Math.max(0, Math.min(video.duration || Infinity, video.currentTime + delta));
      if (Number.isFinite(target)) {
        video.currentTime = target;
        setCurrentTime(target);
      }
      if (revealHud) bumpHud();
    },
    [bumpHud]
  );

  const toggleFullscreen = useCallback(async () => {
    const platform = getPlatform();
    const el = overlayRef.current;
    const nextFs = !isFullscreen;

    if (nextFs) {
      if (zoomIndex !== 0) {
        preFsZoomRef.current = zoomIndex;
        setZoomIndex(0);
      }
      setIsFullscreen(true);
      setOpenMenu(null);
      setHudVisible(false);

      if (platform === 'capacitor') {
        await setPlayerImmersive(true, { landscape: true });
      } else if (platform === 'tauri') {
        await setDesktopWindowFullscreen(true);
      } else if (el) {
        try {
          const req = el.requestFullscreen || el.webkitRequestFullscreen;
          if (typeof req === 'function') {
            await req.call(el);
            wasDomFsRef.current = true;
          } else if (videoRef.current?.webkitEnterFullscreen) {
            videoRef.current.webkitEnterFullscreen();
          }
        } catch {
          // Keep full-viewport stream state even if browser rejects Fullscreen API
        }
      }
      return;
    }

    setIsFullscreen(false);
    if (preFsZoomRef.current !== null) {
      setZoomIndex(preFsZoomRef.current);
      preFsZoomRef.current = null;
    }
    bumpHud();

    if (platform === 'tauri') {
      await setDesktopWindowFullscreen(false);
    } else if (platform === 'capacitor') {
      await setPlayerImmersive(!pipMode, { landscape: viewportInfo.isMobile });
    } else if (document.fullscreenElement || document.webkitFullscreenElement) {
      try {
        const exit = document.exitFullscreen || document.webkitExitFullscreen;
        await exit?.call(document);
      } catch {
        // Ignore fullscreen exit errors
      }
      wasDomFsRef.current = false;
    }
  }, [isFullscreen, zoomIndex, pipMode, viewportInfo.isMobile, bumpHud]);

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
      } else if (e.key === 'Escape') {
        if (isFullscreen) {
          toggleFullscreen();
        } else if (!document.fullscreenElement && !document.webkitFullscreenElement) {
          onClose();
        }
      }
    }
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [togglePlay, seekBy, toggleFullscreen, isFullscreen, onClose]);

  async function togglePip() {
    setOpenMenu(null);
    if (pipMode === 'mini') {
      onRestoreFromPip?.();
      return;
    }
    const video = videoRef.current;
    if (!video) return;
    const wasPlaying = !video.paused;

    if (document.fullscreenElement) {
      await document.exitFullscreen?.().catch(() => {});
    }

    try {
      if (document.pictureInPictureElement === video) {
        await document.exitPictureInPicture();
        if (wasPlaying && video.paused) video.play().catch(() => {});
        return;
      }
      if (document.pictureInPictureEnabled && typeof video.requestPictureInPicture === 'function') {
        await video.requestPictureInPicture();
        if (wasPlaying || video.paused) {
          video.play().catch(() => {});
          setTimeout(() => {
            if (wasPlaying && videoRef.current?.paused) {
              videoRef.current.play().catch(() => {});
            }
          }, 90);
        }
        setIsPip(true);
        onEnterPip?.('native');
        return;
      }
      if (typeof video.webkitSetPresentationMode === 'function') {
        video.webkitSetPresentationMode('picture-in-picture');
        if (wasPlaying) video.play().catch(() => {});
        setIsPip(true);
        onEnterPip?.('native');
        return;
      }
    } catch {
      // Fall back to in-app floating Mini-PiP below
    }

    if (wasPlaying && video.paused) {
      video.play().catch(() => {});
    }
    onEnterPip?.('mini');
  }

  function handleSelectResolution(label) {
    if (label === 'Auto') {
      setResolutionMode('auto');
      if (hlsRef.current) {
        if (hlsRef.current.config) {
          hlsRef.current.config.abrEwmaDefaultEstimate = estimateConnectionBps();
        }
        hlsRef.current.currentLevel = -1;
      }
      setActiveHlsLevel(-1);
      setOpenMenu(null);
      return;
    }

    const hlsMatch = hlsLevels.length > 1 ? hlsLevelMap.get(label) : null;
    if (hlsMatch) {
      setResolutionMode(label);
      if (hlsRef.current) hlsRef.current.currentLevel = hlsMatch.hlsIndex;
      setActiveHlsLevel(hlsMatch.hlsIndex);
      setOpenMenu(null);
      return;
    }

    const streamMatch = streamQualityMap.get(label);
    if (streamMatch) {
      setResolutionMode(label);
      if (streamMatch.idx !== activeIndex) {
        const pos = videoRef.current?.currentTime || 0;
        if (pos > 5) seamlessSeekRef.current = pos;
        onSelectIndex(streamMatch.idx);
      }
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

  useEffect(() => {
    if (
      !thumbArmed ||
      pipMode ||
      viewportInfo.isMobile ||
      getPlatform() === 'capacitor' ||
      !activeStream ||
      !playbackUrl ||
      !thumbVideoRef.current
    ) {
      return undefined;
    }
    const tv = thumbVideoRef.current;
    const isHls =
      /\.m3u8(\?|$)/i.test(activeStream.url) ||
      /\/master\.txt(\?|$)/i.test(activeStream.url) ||
      /^(hls|m3u8)$/i.test(String(activeStream.type || activeStream.format || ''));
    const isCapacitor = getPlatform() === 'capacitor';
    let cancelled = false;
    let thumbHls = null;

    const seekPendingIfReady = () => {
      const pending = thumbPendingBucketRef.current;
      if (pending != null && tv.readyState >= 1) {
        try {
          tv.currentTime = pending;
        } catch {
          // Ignore seek errors before metadata is ready
        }
      }
    };

    tv.addEventListener('loadedmetadata', seekPendingIfReady);

    if (isHls) {
      import('hls.js')
        .then(({ default: Hls }) => {
          if (cancelled) return;
          if (!Hls.isSupported()) {
            tv.src = playbackUrl;
            return;
          }
          thumbHls = new Hls({
            enableWorker: !isCapacitor,
            ...(isCapacitor ? { loader: createCapacitorHlsLoader(activeStream.headers || {}) } : {}),
            startLevel: 0,
            autoLevelCapping: 0,
            maxBufferLength: 2,
            maxMaxBufferLength: 4,
            testBandwidth: false,
            lowLatencyMode: false,
          });
          thumbHls.loadSource(playbackUrl);
          thumbHls.attachMedia(tv);
          thumbHls.on(Hls.Events.MANIFEST_PARSED, () => {
            thumbHls.currentLevel = 0;
            seekPendingIfReady();
          });
        })
        .catch(() => {
          if (!cancelled) tv.src = playbackUrl;
        });
    } else {
      tv.src = playbackUrl;
    }

    return () => {
      cancelled = true;
      tv.removeEventListener('loadedmetadata', seekPendingIfReady);
      if (thumbHls) thumbHls.destroy();
      tv.pause();
      tv.removeAttribute('src');
    };
  }, [thumbArmed, pipMode, activeStreamUrl, playbackUrl]);

  function handleSeekPointerDown(e) {
    e.preventDefault();
    const updateAt = (clientX, clientY) => {
      const ratio = getRatioFromPointer(clientX, clientY, seekBarRef.current);
      const nextTime = ratio * (duration || 0);
      if (videoRef.current && duration > 0) {
        videoRef.current.currentTime = nextTime;
      }
      setCurrentTime(nextTime);
      setHoverSeek({ pct: ratio * 100, time: nextTime });
      requestHoverThumb(nextTime);
    };
    updateAt(e.clientX, e.clientY);

    const onMove = (ev) => updateAt(ev.clientX, ev.clientY);
    const onUp = () => {
      setHoverSeek(null);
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
    if (!thumbArmed) {
      thumbPendingBucketRef.current = bucket;
      setThumbArmed(true);
      return;
    }
    const tv = thumbVideoRef.current;
    if (!tv || tv.readyState < 1) {
      thumbPendingBucketRef.current = bucket;
      return;
    }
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

  function toStageVisualCoords(clientX, clientY) {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) {
      return {
        vx: clientX,
        vy: clientY,
        rx: 0.5,
        width: window.innerWidth || 1,
        height: window.innerHeight || 1,
      };
    }
    if (forceLandscape) {
      const width = rect.height || window.innerHeight || 1;
      const height = rect.width || window.innerWidth || 1;
      const rx = Math.max(0, Math.min(1, (clientY - rect.top) / width));
      return { vx: clientY, vy: -clientX, rx, width, height };
    }
    const width = rect.width || window.innerWidth || 1;
    const height = rect.height || window.innerHeight || 1;
    const rx = Math.max(0, Math.min(1, (clientX - rect.left) / width));
    return { vx: clientX, vy: clientY, rx, width, height };
  }

  function clearMeterTimers() {
    if (meterFadeTimerRef.current) {
      clearTimeout(meterFadeTimerRef.current);
      meterFadeTimerRef.current = null;
    }
    if (meterClearTimerRef.current) {
      clearTimeout(meterClearTimerRef.current);
      meterClearTimerRef.current = null;
    }
  }

  function scheduleMeterHide(delayMs = 1500) {
    clearMeterTimers();
    meterFadeTimerRef.current = setTimeout(() => {
      setGestureMeter((prev) => (prev ? { ...prev, hiding: true } : null));
    }, delayMs);
    meterClearTimerRef.current = setTimeout(() => {
      setGestureMeter(null);
    }, delayMs + 360);
  }

  function showGestureMeter(type, pct, autoHideMs = 0) {
    clearMeterTimers();
    setGestureMeter({ type, pct, hiding: false });
    if (autoHideMs > 0) {
      scheduleMeterHide(autoHideMs);
    }
  }

  function getVerticalMeterRatio(clientX, clientY, el) {
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    if (forceLandscape) {
      if (!rect.width) return 0;
      return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    }
    if (!rect.height) return 0;
    return Math.max(0, Math.min(1, (rect.bottom - clientY) / rect.height));
  }

  function handleMeterPointerDown(e, type) {
    e.preventDefault();
    e.stopPropagation();
    const trackEl = e.currentTarget;

    const applyAt = (clientX, clientY) => {
      const ratio = getVerticalMeterRatio(clientX, clientY, trackEl);
      if (type === 'brightness') {
        const nextB = 0.2 + ratio * 1.2;
        setBrightness(nextB);
        showGestureMeter('brightness', Math.round(ratio * 100));
      } else {
        setVolume(ratio);
        setMuted(ratio === 0);
        if (videoRef.current) {
          videoRef.current.volume = ratio;
          videoRef.current.muted = ratio === 0;
        }
        showGestureMeter('volume', Math.round(ratio * 100));
      }
    };

    applyAt(e.clientX, e.clientY);

    const onMove = (ev) => applyAt(ev.clientX, ev.clientY);
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      scheduleMeterHide(1500);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  function handleOverlaySwipeStart(clientX, clientY, targetEl) {
    if (
      targetEl?.closest?.(
        '.pv-modern-seek, .pv-modern-vol, .pv-floating-drawer, .pv-sub-popover, .pv-gesture-meter'
      )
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

  function triggerDoubleTapSeek(side) {
    const step = side === 'left' ? -10 : 10;
    seekBy(step, false);

    const prev = tapStateRef.current;
    const withinChain = prev.lastSide === side && Date.now() - prev.lastTapAt < 850;
    const accum = (withinChain ? prev.accumDelta : 0) + step;
    prev.accumDelta = accum;
    if (prev.clearFeedbackTimer) clearTimeout(prev.clearFeedbackTimer);
    setTapSeekFeedback({ side, delta: accum, key: Date.now() });
    prev.clearFeedbackTimer = setTimeout(() => {
      prev.accumDelta = 0;
      setTapSeekFeedback(null);
    }, 780);
  }

  function handleStagePointerDown(e) {
    if (pipMode || isFetchingInitial) return;
    if (!viewportInfo.isMobile && e.pointerType === 'mouse') return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (
      e.target?.closest?.(
        '.pv-mobile-center-controls, .pv-player-hud, .pv-player-topbar, .pv-floating-drawer, .pv-sub-popover, .pv-player-status, .pv-player-toast'
      )
    ) {
      return;
    }
    const { vx, vy, rx, width, height } = toStageVisualCoords(e.clientX, e.clientY);
    const startVideoTime = videoRef.current?.currentTime || currentTime || 0;
    gestureRef.current = {
      pointerId: e.pointerId,
      startVx: vx,
      startVy: vy,
      startRx: rx,
      width,
      height,
      mode: 'pending',
      startVideoTime,
      previewTime: startVideoTime,
      startBrightness: brightness,
      startVolume: muted ? 0 : volume,
    };
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // Ignore pointer capture errors
    }
  }

  function handleStagePointerMove(e) {
    const g = gestureRef.current;
    if (!g || g.pointerId !== e.pointerId) return;

    const { vx, vy } = toStageVisualCoords(e.clientX, e.clientY);
    const dvx = vx - g.startVx;
    const dvy = vy - g.startVy;

    if (g.mode === 'pending') {
      if (Math.hypot(dvx, dvy) < 12) return;
      if (Math.abs(dvx) >= Math.abs(dvy) * 1.15 && duration > 0) {
        g.mode = 'scrub';
        swipeStartRef.current = null;
        if (tapStateRef.current.timerId) {
          clearTimeout(tapStateRef.current.timerId);
          tapStateRef.current.timerId = null;
        }
      } else if (g.startRx < 0.35) {
        g.mode = 'brightness';
        swipeStartRef.current = null;
        if (tapStateRef.current.timerId) {
          clearTimeout(tapStateRef.current.timerId);
          tapStateRef.current.timerId = null;
        }
      } else if (g.startRx > 0.65) {
        g.mode = 'volume';
        swipeStartRef.current = null;
        if (tapStateRef.current.timerId) {
          clearTimeout(tapStateRef.current.timerId);
          tapStateRef.current.timerId = null;
        }
      } else {
        g.mode = 'vertical';
        return;
      }
    }

    if (g.mode === 'scrub' && duration > 0) {
      const scrubSpan = Math.max(60, Math.min(240, duration * 0.18));
      const deltaSec = (dvx / Math.max(200, g.width)) * scrubSpan;
      const target = Math.max(0, Math.min(duration, g.startVideoTime + deltaSec));
      g.previewTime = target;
      setScrubPreview({ time: target, delta: target - g.startVideoTime });
      requestHoverThumb(target);
      return;
    }

    if (g.mode === 'brightness') {
      const delta = (-dvy / Math.max(150, g.height * 0.65)) * 1.2;
      const nextBrightness = Math.max(0.2, Math.min(1.4, g.startBrightness + delta));
      setBrightness(nextBrightness);
      const pct = Math.round(((nextBrightness - 0.2) / 1.2) * 100);
      showGestureMeter('brightness', pct);
      return;
    }

    if (g.mode === 'volume') {
      const delta = -dvy / Math.max(150, g.height * 0.65);
      const nextVol = Math.max(0, Math.min(1, g.startVolume + delta));
      setVolume(nextVol);
      setMuted(nextVol === 0);
      if (videoRef.current) {
        videoRef.current.volume = nextVol;
        videoRef.current.muted = nextVol === 0;
      }
      showGestureMeter('volume', Math.round(nextVol * 100));
    }
  }

  function handleStagePointerUp(e) {
    const g = gestureRef.current;
    if (!g || g.pointerId !== e.pointerId) return;
    gestureRef.current = null;

    if (g.mode === 'scrub') {
      if (videoRef.current && duration > 0) {
        videoRef.current.currentTime = g.previewTime;
      }
      setCurrentTime(g.previewTime);
      setScrubPreview(null);
      bumpHud();
      return;
    }

    if (g.mode === 'brightness' || g.mode === 'volume') {
      scheduleMeterHide(1500);
      return;
    }

    if (g.mode === 'vertical') {
      return;
    }

    // Standard Android mobile tap behavior:
    // - Double tap left/right seeks -10s / +10s
    // - Single tap ONLY toggles HUD visibility (never plays/pauses)
    const { rx } = toStageVisualCoords(e.clientX, e.clientY);
    const side = rx < 0.4 ? 'left' : rx > 0.6 ? 'right' : 'center';
    const now = Date.now();
    const tapState = tapStateRef.current;

    if (
      (side === 'left' || side === 'right') &&
      tapState.lastSide === side &&
      now - tapState.lastTapAt < 320
    ) {
      if (tapState.timerId) {
        clearTimeout(tapState.timerId);
        tapState.timerId = null;
      }
      tapState.lastTapAt = now;
      tapState.lastSide = side;
      triggerDoubleTapSeek(side);
      return;
    }

    tapState.lastTapAt = now;
    tapState.lastSide = side;
    if (tapState.timerId) clearTimeout(tapState.timerId);
    tapState.timerId = setTimeout(() => {
      tapState.timerId = null;
      if (openMenu) {
        setOpenMenu(null);
      } else if (hudVisible) {
        hideHud();
      } else {
        bumpHud();
      }
    }, 230);
  }

  function handleStagePointerCancel(e) {
    const g = gestureRef.current;
    if (!g || g.pointerId !== e.pointerId) return;
    gestureRef.current = null;
    if (scrubPreview) setScrubPreview(null);
    if (gestureMeter) scheduleMeterHide(600);
  }

  function handleStageWheel(e) {
    if (pipMode || isFetchingInitial) return;
    // Ignore horizontal or predominantly horizontal trackpad swipes (e.g. browser back/forward)
    const absX = Math.abs(e.deltaX);
    const absY = Math.abs(e.deltaY);
    if (absY < 4 || absX >= absY * 0.75) return;
    const stepSign = e.deltaY < 0 ? 1 : -1;
    const { rx } = toStageVisualCoords(e.clientX, e.clientY);

    if (rx < 0.5) {
      const nextBrightness = Math.max(0.2, Math.min(1.4, brightness + stepSign * 0.06));
      setBrightness(nextBrightness);
      const pct = Math.round(((nextBrightness - 0.2) / 1.2) * 100);
      showGestureMeter('brightness', pct, 1500);
    } else {
      const curVol = muted ? 0 : volume;
      const nextVol = Math.max(0, Math.min(1, curVol + stepSign * 0.05));
      setVolume(nextVol);
      setMuted(nextVol === 0);
      if (videoRef.current) {
        videoRef.current.volume = nextVol;
        videoRef.current.muted = nextVol === 0;
      }
      showGestureMeter('volume', Math.round(nextVol * 100), 1500);
    }
  }

  const allFlagged =
    streams.length > 0 && streams.every((_, idx) => Boolean(unavailableMap[idx]));
  const isFetchingInitial = loadingStreams && (!activeStream || allFlagged);
  const showPlayerLoader =
    !playbackError &&
    (isFetchingInitial || (Boolean(activeStream) && !allFlagged && (!videoReady || videoBuffering)));
  const currentMeta = enrichedStreams[activeIndex] || null;

  const markVideoPlayable = useCallback(
    (videoEl) => {
      const dur = videoEl?.duration;
      if (Number.isFinite(dur) && dur > 0 && dur < MIN_DURATION_SEC) return;
      stallWindowRef.current = { count: 0, firstAt: 0 };
      setVideoReady(true);
      setVideoBuffering(false);
    },
    []
  );

  const handleDynamicStall = useCallback(
    (e) => {
      const v = e?.currentTarget || videoRef.current;
      // Ignore spurious stalled/waiting signals when future frames are already buffered
      if (hasBufferedAhead(v) || (e?.type === 'stalled' && v && !v.paused && v.readyState >= 2)) {
        if (videoBufferingRef.current) setVideoBuffering(false);
        return;
      }
      setVideoBuffering(true);
      if (
        e?.type !== 'stalled' ||
        resolutionModeRef.current !== 'auto' ||
        !videoReady ||
        hlsLevels.length > 1 ||
        enrichedStreams.length <= 1
      ) {
        return;
      }
      const now = Date.now();
      const w = stallWindowRef.current;
      if (!w.firstAt || now - w.firstAt > 14000) {
        stallWindowRef.current = { count: 1, firstAt: now };
        return;
      }
      w.count += 1;
      if (w.count < 2) return;

      const lower = findLowerBandwidthStream(enrichedStreams, activeIndex);

      if (lower) {
        const pos = videoRef.current?.currentTime || 0;
        if (pos > 5) seamlessSeekRef.current = pos;
        stallWindowRef.current = { count: 0, firstAt: 0 };
        onSelectIndex(lower.idx);
      }
    },
    [videoReady, hlsLevels.length, enrichedStreams, activeIndex, onSelectIndex, findLowerBandwidthStream]
  );

  const useForceLandscape = !pipMode && forceLandscape;
  const hideIdleCursor = !viewportInfo.isMobile && !pipMode && !hudVisible && !openMenu && (isFullscreen || playing);
  const stageClass = [
    'pv-player-overlay',
    viewportInfo.isMobile ? 'mobile-player' : '',
    useForceLandscape ? 'force-landscape' : '',
    isFullscreen && !pipMode ? 'is-fullscreen' : '',
    hideIdleCursor ? 'hide-cursor' : '',
    pipMode === 'native' ? 'pip-hidden' : '',
    pipMode === 'mini' ? 'mini-pip mac-glass' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      ref={overlayRef}
      className={stageClass}
      style={
        pipMode === 'mini' && pipPos
          ? { left: `${pipPos.x}px`, top: `${pipPos.y}px`, right: 'auto', bottom: 'auto' }
          : undefined
      }
      role="dialog"
      aria-label={`Playing ${title}`}
      onMouseMove={() => {
        if (!viewportInfo.isMobile && !pipMode) bumpHud();
      }}
      onPointerDown={(e) => {
        if (pipMode === 'mini' && !e.target.closest('.pv-mini-pip-btn')) {
          const rect = overlayRef.current?.getBoundingClientRect();
          if (rect) {
            pipDragRef.current = {
              pointerId: e.pointerId,
              startX: e.clientX,
              startY: e.clientY,
              origX: rect.left,
              origY: rect.top,
              width: rect.width,
              height: rect.height,
              moved: false,
            };
            suppressPipClickRef.current = false;
            try {
              overlayRef.current?.setPointerCapture?.(e.pointerId);
            } catch {
              // Ignore
            }
          }
          return;
        }
        if (!pipMode && (viewportInfo.isMobile || e.pointerType !== 'mouse')) {
          handleOverlaySwipeStart(e.clientX, e.clientY, e.target);
        }
      }}
      onPointerMove={(e) => {
        const drag = pipDragRef.current;
        if (!drag || pipMode !== 'mini') return;
        const dx = e.clientX - drag.startX;
        const dy = e.clientY - drag.startY;
        if (!drag.moved && Math.hypot(dx, dy) > 6) {
          drag.moved = true;
          suppressPipClickRef.current = true;
        }
        if (drag.moved) {
          const maxX = Math.max(8, window.innerWidth - drag.width - 8);
          const maxY = Math.max(8, window.innerHeight - drag.height - 8);
          setPipPos({
            x: Math.min(maxX, Math.max(8, Math.round(drag.origX + dx))),
            y: Math.min(maxY, Math.max(8, Math.round(drag.origY + dy))),
          });
        }
      }}
      onPointerUp={(e) => {
        if (pipDragRef.current) {
          try {
            overlayRef.current?.releasePointerCapture?.(e.pointerId);
          } catch {
            // Ignore
          }
          pipDragRef.current = null;
          return;
        }
        if (!pipMode && (viewportInfo.isMobile || e.pointerType !== 'mouse')) {
          handleOverlaySwipeEnd(e.clientX, e.clientY);
        }
      }}
      onPointerCancel={() => {
        pipDragRef.current = null;
      }}
    >
      {!pipMode && (
        <div className={`pv-player-topbar ${hudVisible || showPlayerLoader ? 'visible' : 'auto-hide'}`}>
          <div className="pv-player-left">
            <button type="button" className="pv-glass-btn" onClick={onClose}>
              <ArrowLeftIcon size={15} />
              <span>Back</span>
            </button>
            {subtitle && (
              <div className="pv-player-identity">
                <div className="pv-player-subtitle">{subtitle}</div>
              </div>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {!viewportInfo.isMobile &&
              !isFetchingInitial &&
              activeStream &&
              !unavailableMap[activeIndex] && (
                <div className="pv-glass-pill">
                  {activeResolutionLabel} • {currentMeta?.languageLabel || 'Original'} •{' '}
                  {activeStream.providerName || activeStream.providerId}
                </div>
              )}
          </div>
        </div>
      )}

      <div
        ref={stageRef}
        className="pv-player-stage"
        onClick={() => {
          if (pipMode === 'mini') {
            if (suppressPipClickRef.current) {
              suppressPipClickRef.current = false;
              return;
            }
            onRestoreFromPip?.();
            return;
          }
          if (viewportInfo.isMobile || isFetchingInitial) return;
          if (openMenu) {
            setOpenMenu(null);
            return;
          }
          if (!hudVisible) {
            bumpHud();
            return;
          }
          togglePlay();
        }}
        onDoubleClick={() => {
          if (!viewportInfo.isMobile && !pipMode) toggleFullscreen();
        }}
        onWheel={handleStageWheel}
        onPointerDown={handleStagePointerDown}
        onPointerMove={handleStagePointerMove}
        onPointerUp={handleStagePointerUp}
        onPointerCancel={handleStagePointerCancel}
      >
        <video
          ref={videoRef}
          className={`pv-video pv-zoom-${zoomMode.id}`}
          style={brightness !== 1 ? { filter: `brightness(${brightness.toFixed(2)})` } : undefined}
          poster={BLACK_VIDEO_POSTER}
          preload="auto"
          playsInline
          crossOrigin={
            getPlatform() === 'tauri' && playbackUrl.startsWith('http://127.0.0.1:')
              ? 'anonymous'
              : undefined
          }
          onLoadStart={() => {
            lastTimeUpdateRef.current = 0;
            setVideoReady(false);
            setVideoBuffering(true);
          }}
          onPlay={(e) => {
            setPlaying(true);
            if (hasBufferedAhead(e.currentTarget)) markVideoPlayable(e.currentTarget);
          }}
          onPlaying={(e) => {
            setPlaying(true);
            markVideoPlayable(e.currentTarget);
          }}
          onLoadedData={(e) => markVideoPlayable(e.currentTarget)}
          onCanPlay={(e) => markVideoPlayable(e.currentTarget)}
          onCanPlayThrough={(e) => markVideoPlayable(e.currentTarget)}
          onSeeked={(e) => {
            if (hasBufferedAhead(e.currentTarget)) markVideoPlayable(e.currentTarget);
          }}
          onWaiting={handleDynamicStall}
          onStalled={handleDynamicStall}
          onPause={() => {
            setPlaying(false);
            flushProgress(true);
          }}
          onTimeUpdate={(e) => {
            const v = e.currentTarget;
            const prevT = lastTimeUpdateRef.current;
            lastTimeUpdateRef.current = v.currentTime;
            currentTimeRef.current = v.currentTime;
            flushProgress(false);

            const nowPerf = performance.now();
            const needSubSync = activeSubKeyRef.current !== 'off';
            const minInterval = needSubSync ? 140 : 280;
            if (
              (needSubSync || hudVisibleRef.current) &&
              nowPerf - lastUiTimeSyncRef.current >= minInterval
            ) {
              lastUiTimeSyncRef.current = nowPerf;
              setCurrentTime(v.currentTime);
            }

            if (
              (!videoReadyRef.current || videoBufferingRef.current) &&
              (hasBufferedAhead(v) || (!v.paused && v.currentTime > prevT + 0.05))
            ) {
              markVideoPlayable(v);
            }
            if (
              mediaType === 'tv' &&
              nextEpisode &&
              v.duration > 60 &&
              (v.currentTime / v.duration >= 0.7 || v.duration - v.currentTime <= 300)
            ) {
              const nextS = nextEpisode.seasonNumber || season || 1;
              const nextE = nextEpisode.episodeNumber;
              const nextKey = `${tmdbId}:${nextS}:${nextE}`;
              if (nextEpisodePrefetchedRef.current !== nextKey) {
                nextEpisodePrefetchedRef.current = nextKey;
                const disabledSet = new Set(getDisabledProvidersSync());
                const priorityIds = [
                  'tyvrel',
                  'fendrix',
                  'karnis',
                  'maelith',
                  'nyxora',
                  'esvyl',
                  'fastrion',
                  'zevran',
                ];
                const available = getCachedProviders()
                  .filter(
                    (p) =>
                      !disabledSet.has(p.id) &&
                      p.id !== 'brellor' &&
                      (!p.supportedTypes?.length || p.supportedTypes.includes('tv'))
                  )
                  .map((p) => p.id);
                const targetIds = priorityIds.filter((id) => available.includes(id)).slice(0, 6);
                const finalIds = targetIds.length ? targetIds : available.slice(0, 6);
                if (finalIds.length) {
                  prefetchStreams({
                    providerIds: finalIds,
                    tmdbId: String(tmdbId),
                    mediaType: 'tv',
                    season: nextS,
                    episode: nextE,
                  }).catch(() => {});
                }
              }
            }
            if (hudVisibleRef.current && v.buffered?.length && v.duration > 0) {
              const end = v.buffered.end(v.buffered.length - 1);
              const pct = Math.min(100, (end / v.duration) * 100);
              if (Math.abs(pct - lastBufferedPctRef.current) >= 0.8) {
                lastBufferedPctRef.current = pct;
                setBufferedPct(pct);
              }
            }
          }}
          onProgress={(e) => {
            const v = e.currentTarget;
            if (videoBufferingRef.current && hasBufferedAhead(v) && !v.paused) {
              markVideoPlayable(v);
            }
            if (hudVisibleRef.current && v.buffered?.length && v.duration > 0) {
              const end = v.buffered.end(v.buffered.length - 1);
              const pct = Math.min(100, (end / v.duration) * 100);
              if (Math.abs(pct - lastBufferedPctRef.current) >= 0.8) {
                lastBufferedPctRef.current = pct;
                setBufferedPct(pct);
              }
            }
          }}
          onLoadedMetadata={(e) => {
            const v = e.currentTarget;
            const checkMismatch = (dur) => {
              if (!Number.isFinite(dur) || dur <= 0) return false;
              const remainingSources = streams.filter((_, i) => !unavailableRef.current[i]).length;
              const hasAlternatives = remainingSources > 1 || hasMoreSources || loadingStreams;
              if (dur < MIN_DURATION_SEC) {
                setVideoReady(false);
                setVideoBuffering(true);
                markUnavailableAndAdvance(activeIndex, '< 5 min');
                return true;
              }
              const maxAllowedSec = runtime > 20 ? Math.max(runtime * 60 * 2.2, 5 * 3600) : 5 * 3600;
              if (dur > maxAllowedSec && hasAlternatives) {
                setVideoReady(false);
                setVideoBuffering(true);
                markUnavailableAndAdvance(activeIndex, 'Duration mismatch');
                return true;
              }
              const minRuntimeForGuard = mediaType === 'tv' ? 20 : 45;
              if (runtime >= minRuntimeForGuard && dur > 60 && hasAlternatives) {
                const expectedSec = runtime * 60;
                if (Math.abs(dur - expectedSec) / expectedSec > 0.35) {
                  setVideoReady(false);
                  setVideoBuffering(true);
                  markUnavailableAndAdvance(activeIndex, 'Runtime mismatch');
                  return true;
                }
              }
              return false;
            };
            const dur = v.duration;
            setDuration(Number.isFinite(dur) ? dur : 0);
            if (v.videoHeight > 0) {
              setDecodedQuality(getHlsLevelQualityLabel({ width: v.videoWidth, height: v.videoHeight }, 0));
            }
            if (checkMismatch(dur)) return;
            if (seamlessSeekRef.current > 1 && (!Number.isFinite(dur) || dur <= 0 || seamlessSeekRef.current < dur - 5)) {
              const targetSeek = seamlessSeekRef.current;
              seamlessSeekRef.current = 0;
              v.currentTime = targetSeek;
              setCurrentTime(targetSeek);
              resumeAppliedRef.current = true;
              return;
            }
            if (
              !resumeAppliedRef.current &&
              initialTime >= 15 &&
              (!Number.isFinite(dur) || dur <= 0 || initialTime < dur * 0.92)
            ) {
              resumeAppliedRef.current = true;
              v.currentTime = initialTime;
              setCurrentTime(initialTime);
            }
          }}
          onDurationChange={(e) => {
            const v = e.currentTarget;
            const dur = v.duration;
            if (!Number.isFinite(dur) || dur <= 0) return;
            setDuration(dur);
            const remainingSources = streams.filter((_, i) => !unavailableRef.current[i]).length;
            const hasAlternatives = remainingSources > 1 || hasMoreSources || loadingStreams;
            const minRuntimeForGuard = mediaType === 'tv' ? 20 : 45;
            if (runtime >= minRuntimeForGuard && dur > 60 && hasAlternatives) {
              const expectedSec = runtime * 60;
              if (Math.abs(dur - expectedSec) / expectedSec > 0.35) {
                setVideoReady(false);
                setVideoBuffering(true);
                markUnavailableAndAdvance(activeIndex, 'Runtime mismatch');
              }
            }
          }}
          onResize={(e) => {
            const v = e.currentTarget;
            if (v.videoHeight > 0) {
              setDecodedQuality(getHlsLevelQualityLabel({ width: v.videoWidth, height: v.videoHeight }, 0));
            }
          }}
          onEnded={() => {
            if (mediaType === 'tv' && nextEpisode && onSelectEpisode) {
              onSelectEpisode(nextEpisode);
            }
          }}
          onError={() => {
            if (activeStream && !unavailableMap[activeIndex]) {
              setVideoReady(false);
              setVideoBuffering(true);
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

        {!pipMode && !showPlayerLoader && activeStream && !allFlagged && (
          <div
            className={`pv-mobile-center-controls ${hudVisible ? 'visible' : 'auto-hide'}`}
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="pv-mobile-circle-btn main"
              onClick={togglePlay}
              aria-label={playing ? 'Mobile pause' : 'Mobile play'}
            >
              {playing ? <PauseIcon size={20} /> : <PlayIcon size={20} />}
            </button>
          </div>
        )}

        {pipMode === 'mini' && (
          <div
            className="pv-mini-pip-controls"
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="pv-mini-pip-btn"
              onClick={togglePlay}
              aria-label={playing ? 'Pause' : 'Play'}
            >
              {playing ? <PauseIcon size={13} /> : <PlayIcon size={13} />}
            </button>
            <button
              type="button"
              className="pv-mini-pip-btn"
              onClick={() => onRestoreFromPip?.()}
              aria-label="Expand player"
              title="Expand"
            >
              <FullscreenIcon size={13} />
            </button>
            <button
              type="button"
              className="pv-mini-pip-btn"
              onClick={onClose}
              aria-label="Close player"
              title="Close"
            >
              ×
            </button>
          </div>
        )}

        {!pipMode && viewportInfo.isMobile && tapSeekFeedback && (
          <div
            key={tapSeekFeedback.key}
            className={`pv-doubletap-ripple ${tapSeekFeedback.side}`}
            aria-live="polite"
          >
            <div className="pv-doubletap-pill mac-glass">
              {tapSeekFeedback.side === 'left' ? <RewindIcon size={18} /> : <ForwardIcon size={18} />}
              <span>
                {tapSeekFeedback.delta > 0 ? `+${tapSeekFeedback.delta}s` : `${tapSeekFeedback.delta}s`}
              </span>
            </div>
          </div>
        )}

        {!pipMode && viewportInfo.isMobile && scrubPreview && duration > 0 && (
          <div className="pv-scrub-overlay mac-glass" aria-live="polite">
            {hoverThumbUrl && (
              <img src={hoverThumbUrl} alt="" className="pv-scrub-thumb" />
            )}
            <div className="pv-scrub-time-row">
              <strong>{formatTime(scrubPreview.time)}</strong>
              <span>/ {formatTime(duration)}</span>
              <span className="pv-scrub-delta">
                ({scrubPreview.delta >= 0 ? '+' : '-'}
                {Math.round(Math.abs(scrubPreview.delta))}s)
              </span>
            </div>
            <div className="pv-scrub-bar">
              <div
                className="pv-scrub-bar-fill"
                style={{ width: `${Math.min(100, (scrubPreview.time / duration) * 100)}%` }}
              />
            </div>
          </div>
        )}

        {!pipMode && gestureMeter && (
          <div
            className={`pv-gesture-meter mac-glass ${gestureMeter.type} ${
              gestureMeter.hiding ? 'hiding' : ''
            }`}
            aria-live="polite"
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
          >
            {gestureMeter.type === 'brightness' ? (
              <SunIcon size={16} />
            ) : gestureMeter.pct === 0 ? (
              <VolumeOffIcon size={16} />
            ) : (
              <VolumeOnIcon size={16} />
            )}
            <div
              className="pv-gesture-meter-hit"
              role="slider"
              aria-label={gestureMeter.type === 'brightness' ? 'Brightness' : 'Volume'}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={gestureMeter.pct}
              onPointerDown={(e) => handleMeterPointerDown(e, gestureMeter.type)}
            >
              <div className="pv-gesture-meter-track">
                <div
                  className="pv-gesture-meter-fill"
                  style={{ height: `${gestureMeter.pct}%` }}
                />
              </div>
            </div>
            <span className="pv-gesture-meter-val">{gestureMeter.pct}%</span>
          </div>
        )}

        {!pipMode && displayedCaption && (
          <div
            className={`pv-caption-overlay ${hudVisible ? 'hud-open' : ''}`}
            aria-live="polite"
          >
            <div className="pv-caption-pill">
              {displayedCaption.split('\n').map((line, i) => (
                <div key={i}>{line}</div>
              ))}
            </div>
          </div>
        )}

        {showPlayerLoader && (
          <div className="pv-glass-loader" onClick={(e) => e.stopPropagation()}>
            <div className="pv-glass-spinner" />
            <div className="pv-glass-loader-text">Loading</div>
          </div>
        )}

        {!loadingStreams && (!activeStream || allFlagged) && (
          <div className="pv-player-status interactive mac-glass" onClick={(e) => e.stopPropagation()}>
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

        {!pipMode && activeStream && playbackUrl && thumbArmed && (
          <video
            ref={thumbVideoRef}
            poster={BLACK_VIDEO_POSTER}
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
        <div className="pv-sub-popover pv-sub-popover-lg mac-glass" onClick={(e) => e.stopPropagation()}>
          <div className="pv-sub-title">Stream Sources</div>
          <div className="pv-sub-scroll">
            {enrichedStreams
              .filter((s) => !unavailableMap[s.idx])
              .map((s) => (
                <button
                  key={`${s.providerId}-${s.idx}`}
                  type="button"
                  className={`pv-sub-item pv-sub-row ${s.idx === activeIndex ? 'active' : ''}`}
                  onClick={() => {
                    const pos = videoRef.current?.currentTime || 0;
                    if (pos > 5) seamlessSeekRef.current = pos;
                    onSelectIndex(s.idx);
                    setOpenMenu(null);
                  }}
                >
                  <span>{s.providerName || s.providerId}</span>
                  <span className="pv-sub-badge">
                    {s.qualityLabel} • {s.languageLabel}
                    {s.latencyMs != null && s.probeOk ? ` • ${s.latencyMs}ms` : ''}
                  </span>
                </button>
              ))}
          </div>
          {hasMoreSources && (
            <>
              <div className="pv-sub-divider" />
              <button
                type="button"
                className="pv-sub-item pv-sub-row"
                disabled={loadingStreams}
                onClick={onLoadMoreSources}
              >
                <span>{loadingStreams ? 'Scanning more sources...' : '+ Scan More Sources'}</span>
              </button>
            </>
          )}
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
          {resolutionOptions.map((qLabel) => (
            <button
              key={qLabel}
              type="button"
              className={`pv-sub-item pv-sub-row ${activeResolutionChoice === qLabel ? 'active' : ''}`}
              onClick={() => handleSelectResolution(qLabel)}
            >
              <span>{qLabel}</span>
              {qLabel === 'Auto' && liveAutoQuality && (
                <span className="pv-sub-badge">{liveAutoQuality}</span>
              )}
            </button>
          ))}
        </div>
      )}

      {!isFetchingInitial && openMenu === 'language' && (
        <div className="pv-sub-popover mac-glass" onClick={(e) => e.stopPropagation()}>
          <div className="pv-sub-title">Audio Language</div>
          {hlsAudioTracks.length > 1 ? (
            hlsAudioTracks.map((trk, idx) => (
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
            ))
          ) : (
            <button
              type="button"
              className="pv-sub-item active"
              onClick={() => setOpenMenu(null)}
            >
              {hlsAudioTracks[0]?.name || hlsAudioTracks[0]?.lang || currentMeta?.languageLabel || 'Original'}
            </button>
          )}
        </div>
      )}

      {!pipMode && !isFetchingInitial && openMenu === 'subtitles' && (
        <div className="pv-sub-popover pv-sub-popover-lg mac-glass" onClick={(e) => e.stopPropagation()}>
          <div className="pv-sub-title">Captions &amp; Subtitles</div>

          {captionOptions.length > 5 && (
            <input
              type="text"
              className="pv-sub-search"
              value={subSearchQuery}
              onChange={(e) => setSubSearchQuery(e.target.value)}
              placeholder="Search language..."
              aria-label="Filter subtitle languages"
            />
          )}

          <div className="pv-sub-scroll">
            <button
              type="button"
              className={`pv-sub-item pv-sub-row ${activeSubKey === 'off' ? 'active' : ''}`}
              onClick={() => {
                setActiveSubKey('off');
                setLiveTranslateLang('original');
                setOpenMenu(null);
              }}
            >
              <span>Off</span>
            </button>
            {loadingOpenSubs && !allSubTracks.length && (
              <div className="pv-player-subtitle" style={{ padding: '6px 10px' }}>
                Finding subtitles...
              </div>
            )}
            {!loadingOpenSubs && !allSubTracks.length && (
              <div className="pv-player-subtitle" style={{ padding: '6px 10px' }}>
                Not available
              </div>
            )}
            {filteredCaptionOptions.map((opt) => {
              const isSelected =
                activeSubKey !== 'off' &&
                (liveTranslateLang !== 'original'
                  ? !opt.isNative && opt.iso2 === liveTranslateLang
                  : opt.isNative && opt.key === activeSubKey);
              return (
                <button
                  key={opt.key}
                  type="button"
                  className={`pv-sub-item pv-sub-row ${isSelected ? 'active' : ''}`}
                  onClick={() => {
                    if (opt.isNative) {
                      setActiveSubKey(opt.key);
                      setLiveTranslateLang('original');
                    } else {
                      const baseTrack =
                        allSubTracks.find((t) => t.iso2 === 'en') || allSubTracks[0];
                      if (baseTrack) {
                        setActiveSubKey(baseTrack.key);
                        setLiveTranslateLang(opt.iso2);
                      }
                    }
                    setOpenMenu(null);
                  }}
                >
                  <span className="pv-sub-lang-name">{opt.label}</span>
                  {opt.badge && <span className="pv-sub-badge">{opt.badge}</span>}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {!pipMode && !isFetchingInitial && (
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
            <span className="pv-time">
              {formatTime(scrubPreview ? scrubPreview.time : currentTime)}
            </span>
            <div
              ref={seekBarRef}
              className="pv-modern-seek"
              role="slider"
              tabIndex={0}
              aria-label="Seek timeline"
              aria-valuemin={0}
              aria-valuemax={Math.floor(duration || 0)}
              aria-valuenow={Math.floor(scrubPreview ? scrubPreview.time : currentTime)}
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
                <div
                  className="pv-modern-fill"
                  style={{
                    width: `${
                      scrubPreview && duration > 0
                        ? Math.min(100, (scrubPreview.time / duration) * 100)
                        : progressPct
                    }%`,
                  }}
                />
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
            <div className="pv-ctrl-group pv-mobile-hide-ctrl">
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
                <span>{activeResolutionLabel}</span>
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
                className="pv-ctrl-btn pv-mobile-hide-ctrl"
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
                className={`pv-ctrl-btn ${isPip || pipMode ? 'active' : ''}`}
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
                <span>{enrichedStreams.filter((s) => !unavailableMap[s.idx]).length}</span>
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
