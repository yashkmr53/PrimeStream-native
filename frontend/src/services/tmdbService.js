import { nativeFetch } from '../native/httpClient';
import { getAppSettingsSync } from '../native/storage';

const TMDB_BASE_URL = 'https://api.themoviedb.org/3';
const HOME_FEED_TTL_MS = 600_000;
const SUBTITLES_TTL_MS = 1_800_000;

const homeFeedCache = new Map();
const imdbIdCache = new Map();
const subtitlesCache = new Map();
const translateCache = new Map();

const LANG_META_MAP = {
  eng: ['English', 'en'], en: ['English', 'en'],
  hin: ['Hindi', 'hi'], hi: ['Hindi', 'hi'],
  spa: ['Spanish', 'es'], es: ['Spanish', 'es'],
  fre: ['French', 'fr'], fra: ['French', 'fr'], fr: ['French', 'fr'],
  ger: ['German', 'de'], deu: ['German', 'de'], de: ['German', 'de'],
  ita: ['Italian', 'it'], it: ['Italian', 'it'],
  por: ['Portuguese', 'pt'], pt: ['Portuguese', 'pt'],
  pob: ['Portuguese (Brazil)', 'pt'], 'pt-br': ['Portuguese (Brazil)', 'pt'],
  jpn: ['Japanese', 'ja'], ja: ['Japanese', 'ja'],
  kor: ['Korean', 'ko'], ko: ['Korean', 'ko'],
  ara: ['Arabic', 'ar'], ar: ['Arabic', 'ar'],
  rus: ['Russian', 'ru'], ru: ['Russian', 'ru'],
  ben: ['Bengali', 'bn'], bn: ['Bengali', 'bn'],
  tam: ['Tamil', 'ta'], ta: ['Tamil', 'ta'],
  tel: ['Telugu', 'te'], te: ['Telugu', 'te'],
  chi: ['Chinese', 'zh'], zho: ['Chinese', 'zh'], zh: ['Chinese', 'zh'],
  tur: ['Turkish', 'tr'], tr: ['Turkish', 'tr'],
  ind: ['Indonesian', 'id'], id: ['Indonesian', 'id'],
  dut: ['Dutch', 'nl'], nld: ['Dutch', 'nl'], nl: ['Dutch', 'nl'],
  pol: ['Polish', 'pl'], pl: ['Polish', 'pl'],
  ukr: ['Ukrainian', 'uk'], uk: ['Ukrainian', 'uk'],
  ell: ['Greek', 'el'], gre: ['Greek', 'el'], el: ['Greek', 'el'],
  sqi: ['Albanian', 'sq'], alb: ['Albanian', 'sq'], sq: ['Albanian', 'sq'],
  ces: ['Czech', 'cs'], cze: ['Czech', 'cs'], cs: ['Czech', 'cs'],
  swe: ['Swedish', 'sv'], sv: ['Swedish', 'sv'],
  nor: ['Norwegian', 'no'], nob: ['Norwegian', 'no'], nno: ['Norwegian', 'no'], no: ['Norwegian', 'no'],
  dan: ['Danish', 'da'], da: ['Danish', 'da'],
  fin: ['Finnish', 'fi'], fi: ['Finnish', 'fi'],
  hun: ['Hungarian', 'hu'], hu: ['Hungarian', 'hu'],
  ron: ['Romanian', 'ro'], rum: ['Romanian', 'ro'], ro: ['Romanian', 'ro'],
  bul: ['Bulgarian', 'bg'], bg: ['Bulgarian', 'bg'],
  hrv: ['Croatian', 'hr'], hr: ['Croatian', 'hr'],
  srp: ['Serbian', 'sr'], sr: ['Serbian', 'sr'],
  slk: ['Slovak', 'sk'], slo: ['Slovak', 'sk'], sk: ['Slovak', 'sk'],
  slv: ['Slovenian', 'sl'], sl: ['Slovenian', 'sl'],
  vie: ['Vietnamese', 'vi'], vi: ['Vietnamese', 'vi'],
  tha: ['Thai', 'th'], th: ['Thai', 'th'],
  may: ['Malay', 'ms'], msa: ['Malay', 'ms'], ms: ['Malay', 'ms'],
  fas: ['Persian', 'fa'], per: ['Persian', 'fa'], fa: ['Persian', 'fa'],
  heb: ['Hebrew', 'he'], he: ['Hebrew', 'he'],
  urd: ['Urdu', 'ur'], ur: ['Urdu', 'ur'],
  mar: ['Marathi', 'mr'], mr: ['Marathi', 'mr'],
  mal: ['Malayalam', 'ml'], ml: ['Malayalam', 'ml'],
  kan: ['Kannada', 'kn'], kn: ['Kannada', 'kn'],
  pan: ['Punjabi', 'pa'], pa: ['Punjabi', 'pa'],
  guj: ['Gujarati', 'gu'], gu: ['Gujarati', 'gu'],
  est: ['Estonian', 'et'], et: ['Estonian', 'et'],
  lav: ['Latvian', 'lv'], lv: ['Latvian', 'lv'],
  lit: ['Lithuanian', 'lt'], lt: ['Lithuanian', 'lt'],
  bos: ['Bosnian', 'bs'], bs: ['Bosnian', 'bs'],
  mkd: ['Macedonian', 'mk'], mac: ['Macedonian', 'mk'], mk: ['Macedonian', 'mk'],
  cat: ['Catalan', 'ca'], ca: ['Catalan', 'ca'],
  tgl: ['Filipino', 'tl'], fil: ['Filipino', 'tl'], tl: ['Filipino', 'tl'],
};

export function resolveTmdbApiKey(overrideKey = '') {
  const explicit = String(overrideKey || '').trim();
  if (explicit) return explicit;
  const fromSettings = getAppSettingsSync().tmdbApiKey;
  if (fromSettings) return fromSettings;
  const fromEnv = String(import.meta.env.VITE_TMDB_API_KEY || '').trim();
  if (fromEnv) return fromEnv;
  throw new Error('TMDB API Key is not configured. Add it in Settings or .env.local.');
}

async function tmdbGet(path, params = {}, apiKeyOverride = '') {
  const key = resolveTmdbApiKey(apiKeyOverride);
  const qs = new URLSearchParams({ api_key: key, ...params });
  const res = await nativeFetch(`${TMDB_BASE_URL}/${path}?${qs.toString()}`, { timeoutMs: 12000 });
  if (!res.ok) {
    throw new Error(`TMDB request failed (${res.status})`);
  }
  return res.json();
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function isReleased(rawDate) {
  if (!rawDate || rawDate.length < 10) return false;
  return rawDate.slice(0, 10) <= todayIso();
}

function formatTmdbItem(item, forcedType = null) {
  const itemType = forcedType || item?.media_type;
  if (itemType !== 'movie' && itemType !== 'tv') return null;
  const date = itemType === 'tv' ? item.first_air_date : item.release_date;
  if (!isReleased(date)) return null;
  const title = itemType === 'tv'
    ? (item.name || item.original_name)
    : (item.title || item.original_title);
  const poster = item.poster_path;
  const backdrop = item.backdrop_path;
  const vote = item.vote_average;
  return {
    id: item.id,
    mediaType: itemType,
    title: title || 'Untitled',
    year: date ? date.slice(0, 4) : '',
    releaseDate: date ? date.slice(0, 10) : '',
    overview: item.overview || '',
    posterUrl: poster ? `https://image.tmdb.org/t/p/w342${poster}` : null,
    backdropUrl: backdrop ? `https://image.tmdb.org/t/p/w1280${backdrop}` : null,
    rating: typeof vote === 'number' && vote > 0 ? Math.round(vote * 10) / 10 : null,
  };
}

function pickYoutubeTrailer(videoResults = []) {
  const videos = (videoResults || []).filter(
    (v) => v?.site === 'YouTube' && v?.key && (v.type === 'Trailer' || v.type === 'Teaser')
  );
  if (!videos.length) return null;
  videos.sort((a, b) => {
    const typeDiff = (a.type === 'Trailer' ? 0 : 1) - (b.type === 'Trailer' ? 0 : 1);
    if (typeDiff !== 0) return typeDiff;
    return (a.official ? 0 : 1) - (b.official ? 0 : 1);
  });
  return videos[0].key || null;
}

async function fetchTrailerKey(item, apiKey) {
  const kind = item?.mediaType === 'tv' ? 'tv' : 'movie';
  try {
    const key = resolveTmdbApiKey(apiKey);
    const qs = new URLSearchParams({ api_key: key, language: 'en-US' });
    const res = await nativeFetch(`${TMDB_BASE_URL}/${kind}/${item.id}/videos?${qs.toString()}`, {
      timeoutMs: 4000,
    });
    if (!res.ok) return null;
    const data = await res.json();
    return pickYoutubeTrailer(data?.results || []);
  } catch {
    return null;
  }
}

export async function getTmdbHomeFeed(apiKey = '') {
  const key = resolveTmdbApiKey(apiKey);
  const cacheKey = `${key}:${todayIso()}:v2`;
  const now = Date.now();
  const cached = homeFeedCache.get(cacheKey);
  if (cached && now - cached.ts < HOME_FEED_TTL_MS) {
    return cached.data;
  }

  const endpoints = [
    ['trending', 'trending/all/week', null],
    ['latestMovies', 'movie/now_playing', 'movie'],
    ['latestSeries', 'tv/on_the_air', 'tv'],
    ['popularMovies', 'movie/popular', 'movie'],
    ['popularSeries', 'tv/popular', 'tv'],
  ];

  const entries = await Promise.all(
    endpoints.map(async ([slot, path, forced]) => {
      const data = await tmdbGet(path, { language: 'en-US', page: '1' }, key);
      const items = [];
      for (const raw of data?.results || []) {
        const formatted = formatTmdbItem(raw, forced);
        if (formatted && (formatted.posterUrl || formatted.backdropUrl)) {
          items.push(formatted);
        }
        if (items.length >= 16) break;
      }
      return [slot, items];
    })
  );

  const sections = Object.fromEntries(entries);
  const featured = (sections.trending || [])
    .filter((item) => item.backdropUrl && item.overview)
    .slice(0, 8);

  if (featured.length) {
    // Only await the first slide's trailer so the home feed renders immediately;
    // fetch remaining featured trailers in the background.
    featured[0].trailerKey = await fetchTrailerKey(featured[0], key);
    if (featured.length > 1) {
      Promise.all(
        featured.slice(1).map(async (it) => {
          it.trailerKey = await fetchTrailerKey(it, key);
        })
      ).catch(() => {});
    }
  }

  const payload = {
    featured,
    shelves: [
      { id: 'trending', title: 'Trending This Week', items: sections.trending || [] },
      { id: 'latestMovies', title: 'Latest Movie Releases', items: sections.latestMovies || [] },
      { id: 'latestSeries', title: 'Latest Series & Shows', items: sections.latestSeries || [] },
      { id: 'popularMovies', title: 'Popular Movies', items: sections.popularMovies || [] },
      { id: 'popularSeries', title: 'Top TV Series', items: sections.popularSeries || [] },
    ],
  };
  homeFeedCache.set(cacheKey, { ts: now, data: payload });
  return payload;
}

export async function searchTmdbItems(query, mediaType = 'multi', apiKey = '') {
  const endpoint = mediaType === 'movie' || mediaType === 'tv' ? `search/${mediaType}` : 'search/multi';
  const data = await tmdbGet(endpoint, { query, include_adult: 'false' }, apiKey);
  const forced = mediaType === 'movie' || mediaType === 'tv' ? mediaType : null;
  const results = [];
  for (const item of data?.results || []) {
    const formatted = formatTmdbItem(item, forced);
    if (!formatted) continue;
    results.push(formatted);
    if (results.length >= 15) break;
  }
  return results;
}

function pickLogoUrl(imagesObj) {
  const logos = imagesObj?.logos || [];
  if (!logos.length) return null;
  const ranked = [...logos].sort((a, b) => {
    const enDiff = (a.iso_639_1 === 'en' ? 0 : 1) - (b.iso_639_1 === 'en' ? 0 : 1);
    if (enDiff !== 0) return enDiff;
    const voteDiff = (b.vote_average || 0) - (a.vote_average || 0);
    if (voteDiff !== 0) return voteDiff;
    return (b.width || 0) - (a.width || 0);
  });
  const path = ranked[0]?.file_path;
  if (!path) return null;
  const size = path.toLowerCase().endsWith('.svg') ? 'original' : 'w500';
  return `https://image.tmdb.org/t/p/${size}${path}`;
}

export async function getTmdbDetails(tmdbId, mediaType = 'movie', apiKey = '') {
  const kind = mediaType === 'tv' ? 'tv' : 'movie';
  const data = await tmdbGet(
    `${kind}/${tmdbId}`,
    {
      append_to_response: 'images,videos,credits,recommendations,similar',
      include_image_language: 'en,null',
    },
    apiKey
  );

  const seasons = (data.seasons || [])
    .filter((s) => (s.season_number || 0) > 0)
    .map((s) => ({
      seasonNumber: s.season_number,
      name: s.name,
      episodeCount: s.episode_count || 1,
    }));

  const cast = ((data.credits || {}).cast || [])
    .filter((c) => c.name)
    .slice(0, 16)
    .map((c) => ({
      id: c.id,
      name: c.name || '',
      character: c.character || '',
      profileUrl: c.profile_path ? `https://image.tmdb.org/t/p/w185${c.profile_path}` : null,
    }));

  const recommendations = [];
  const seenRecIds = new Set([String(data.id)]);
  const rawRecPool = [
    ...((data.recommendations || {}).results || []),
    ...((data.similar || {}).results || []),
  ];
  for (const rec of rawRecPool) {
    const formatted = formatTmdbItem(rec, kind);
    if (!formatted || !formatted.posterUrl) continue;
    const recKey = String(formatted.id);
    if (seenRecIds.has(recKey)) continue;
    seenRecIds.add(recKey);
    recommendations.push(formatted);
    if (recommendations.length >= 16) break;
  }

  const poster = data.poster_path;
  const backdrop = data.backdrop_path;
  const date = data.release_date || data.first_air_date || '';
  const vote = data.vote_average;
  const runtime = data.runtime || (data.episode_run_time || [])[0] || null;
  const genres = (data.genres || []).map((g) => g.name).filter(Boolean);

  return {
    id: data.id,
    mediaType: kind,
    title: kind === 'tv' ? data.name : data.title,
    year: date.slice(0, 4),
    releaseDate: date.slice(0, 10),
    overview: data.overview || '',
    posterUrl: poster ? `https://image.tmdb.org/t/p/w500${poster}` : null,
    backdropUrl: backdrop ? `https://image.tmdb.org/t/p/w1280${backdrop}` : null,
    logoUrl: pickLogoUrl(data.images || {}),
    trailerKey: pickYoutubeTrailer((data.videos || {}).results || []),
    rating: typeof vote === 'number' && vote > 0 ? Math.round(vote * 10) / 10 : null,
    runtime,
    genres,
    cast,
    seasons,
    recommendations,
  };
}

export async function getTmdbSeasonEpisodes(tmdbId, seasonNumber, apiKey = '') {
  const data = await tmdbGet(`tv/${tmdbId}/season/${seasonNumber}`, {}, apiKey);
  return (data.episodes || []).map((ep) => ({
    episodeNumber: ep.episode_number,
    name: ep.name || `Episode ${ep.episode_number}`,
    overview: ep.overview || '',
    stillUrl: ep.still_path ? `https://image.tmdb.org/t/p/w300${ep.still_path}` : null,
    runtime: ep.runtime,
  }));
}

export async function getTmdbImdbId(tmdbId, mediaType = 'movie', apiKey = '') {
  const kind = mediaType === 'tv' ? 'tv' : 'movie';
  const cacheKey = `${kind}:${tmdbId}`;
  if (imdbIdCache.has(cacheKey)) return imdbIdCache.get(cacheKey);
  const data = await tmdbGet(`${kind}/${tmdbId}/external_ids`, {}, apiKey);
  const imdbId = String(data?.imdb_id || '').trim();
  if (imdbId) imdbIdCache.set(cacheKey, imdbId);
  return imdbId;
}

export async function fetchOpenSubtitlesData({
  tmdbId,
  mediaType = 'movie',
  season,
  episode,
  imdbId = '',
  apiKey = '',
}) {
  const resolvedImdb = String(imdbId || '').trim() || (await getTmdbImdbId(tmdbId, mediaType, apiKey));
  if (!resolvedImdb) return { imdbId: '', subtitles: [] };

  const stremioType = mediaType === 'tv' ? 'series' : 'movie';
  const videoId = stremioType === 'series'
    ? `${resolvedImdb}:${Number(season || 1)}:${Number(episode || 1)}`
    : resolvedImdb;

  const cacheKey = `${stremioType}:${videoId}:v2`;
  const now = Date.now();
  const cached = subtitlesCache.get(cacheKey);
  if (cached && now - cached.ts < SUBTITLES_TTL_MS) {
    return cached.data;
  }

  const res = await nativeFetch(
    `https://opensubtitles-v3.strem.io/subtitles/${stremioType}/${videoId}.json`,
    { headers: { 'User-Agent': 'PrimeStream/1.0' }, timeoutMs: 10000 }
  );
  if (!res.ok) throw new Error(`OpenSubtitles failed (${res.status})`);
  const json = await res.json();
  const rawSubs = json?.subtitles || [];

  const priorityLangs = [
    'eng', 'en', 'hin', 'hi', 'spa', 'es', 'fre', 'fra', 'fr',
    'por', 'pob', 'ger', 'deu', 'ara', 'jpn', 'kor', 'ita', 'rus', 'tur',
  ];
  const priorityRank = new Map(priorityLangs.map((c, idx) => [c, idx]));

  const releaseScore = (item) => {
    const name = `${item.movieReleaseName || ''} ${item.subtitleFileName || ''} ${item.releaseFormat || ''}`.toLowerCase();
    if (name.includes('bluray') || name.includes('bdrip')) return 0;
    if (name.includes('web-dl') || name.includes('webrip') || name.includes('web')) return 1;
    if (name.includes('hdtv')) return 2;
    return 3;
  };

  const detectBadge = (item) => {
    const text = `${item.movieReleaseName || ''} ${item.subtitleFileName || ''} ${item.releaseFormat || ''}`.toLowerCase();
    if (text.includes('bluray') || text.includes('bdrip')) return 'BluRay';
    if (text.includes('web-dl') || text.includes('webrip')) return 'WEB-DL';
    if (text.includes('hdtv')) return 'HDTV';
    if (text.includes('dvd')) return 'DVD';
    return 'OpenSubtitles';
  };

  const orderedRaw = [...rawSubs].sort((a, b) => {
    const rankA = priorityRank.get(String(a.lang || '').toLowerCase()) ?? 999;
    const rankB = priorityRank.get(String(b.lang || '').toLowerCase()) ?? 999;
    if (rankA !== rankB) return rankA - rankB;
    return releaseScore(a) - releaseScore(b);
  });

  const seenLanguages = new Set();
  const selected = [];
  for (const item of orderedRaw) {
    const url = String(item.url || '').trim();
    if (!/^https?:\/\//i.test(url)) continue;
    const langCode = String(item.lang || 'und').toLowerCase();
    const [langName, iso2] = LANG_META_MAP[langCode] || [langCode.toUpperCase(), langCode.slice(0, 2) || 'en'];
    if (seenLanguages.has(langName)) continue;
    seenLanguages.add(langName);

    selected.push({
      id: String(item.id || `${langCode}-${selected.length}`),
      lang: langCode,
      iso2,
      languageName: langName,
      label: langName,
      badge: detectBadge(item),
      releaseName: item.movieReleaseName || item.subtitleFileName || '',
      url,
      source: 'OpenSubtitles',
    });
    if (selected.length >= 35) break;
  }

  const result = { imdbId: resolvedImdb, subtitles: selected };
  subtitlesCache.set(cacheKey, { ts: now, data: result });
  return result;
}

function isUsableTranslation(text) {
  if (!text) return false;
  const upper = String(text).toUpperCase();
  return !upper.includes('MYMEMORY WARNING') && !upper.includes('QUERY LENGTH LIMIT');
}

async function translateSingleLine(text, src, tgt) {
  try {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(src)}&tl=${encodeURIComponent(tgt)}&dt=t&q=${encodeURIComponent(text)}`;
    const res = await nativeFetch(url, { timeoutMs: 5000 });
    if (res.ok) {
      const payload = await res.json();
      if (Array.isArray(payload) && Array.isArray(payload[0])) {
        const translated = payload[0].map((seg) => (seg && seg[0]) || '').join('').trim();
        if (isUsableTranslation(translated)) return translated;
      }
    }
  } catch {
    // Fallback below
  }

  try {
    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=${encodeURIComponent(`${src}|${tgt}`)}`;
    const res = await nativeFetch(url, { timeoutMs: 5000 });
    if (res.ok) {
      const payload = await res.json();
      const translated = String(payload?.responseData?.translatedText || '').trim();
      if (isUsableTranslation(translated)) return translated;
    }
  } catch {
    // Ignore
  }
  return '';
}

export async function translateCueTexts({ texts, sourceLang = 'en', targetLang = 'hi' }) {
  const src = (LANG_META_MAP[String(sourceLang).toLowerCase()] || [null, String(sourceLang).slice(0, 2) || 'en'])[1];
  const tgt = (LANG_META_MAP[String(targetLang).toLowerCase()] || [null, String(targetLang).slice(0, 2) || 'en'])[1];
  if (!Array.isArray(texts) || !texts.length || src === tgt) {
    return Array.isArray(texts) ? texts : [];
  }

  const output = new Array(texts.length).fill('');
  const missingIndices = [];
  const missingLines = {};

  texts.forEach((txt, idx) => {
    const clean = String(txt || '').replace(/\n/g, ' ').trim();
    if (!clean) return;
    const cached = translateCache.get(`${src}|${tgt}|${clean}`);
    if (cached) {
      output[idx] = cached;
    } else {
      missingIndices.push(idx);
      missingLines[idx] = clean;
    }
  });

  let pos = 0;
  while (pos < missingIndices.length) {
    const batchIndices = [];
    const batchLines = [];
    let charLen = 0;
    while (pos < missingIndices.length) {
      const idx = missingIndices[pos];
      const line = missingLines[idx];
      if (batchLines.length && (charLen + line.length + 5 > 380 || batchLines.length >= 6)) break;
      batchIndices.push(idx);
      batchLines.push(line);
      charLen += line.length + 5;
      pos += 1;
    }

    let resolved = false;
    try {
      const joinedGtx = batchLines.join('\n');
      const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(src)}&tl=${encodeURIComponent(tgt)}&dt=t&q=${encodeURIComponent(joinedGtx)}`;
      const res = await nativeFetch(url, { timeoutMs: 5000 });
      if (res.ok) {
        const payload = await res.json();
        if (Array.isArray(payload) && Array.isArray(payload[0])) {
          const blob = payload[0].map((seg) => (seg && seg[0]) || '').join('');
          const parts = blob.split(/\r?\n/).map((p) => p.trim());
          if (parts.length === batchIndices.length && parts.every(isUsableTranslation)) {
            batchIndices.forEach((idx, i) => {
              translateCache.set(`${src}|${tgt}|${batchLines[i]}`, parts[i]);
              output[idx] = parts[i];
            });
            resolved = true;
          }
        }
      }
    } catch {
      // Fallback below
    }

    if (!resolved) {
      try {
        const joinedMm = batchLines.join(' ||| ');
        const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(joinedMm)}&langpair=${encodeURIComponent(`${src}|${tgt}`)}`;
        const res = await nativeFetch(url, { timeoutMs: 6000 });
        if (res.ok) {
          const payload = await res.json();
          const blob = String(payload?.responseData?.translatedText || '').trim();
          const parts = blob.split('|||').map((p) => p.trim());
          if (parts.length === batchIndices.length && parts.every(isUsableTranslation)) {
            batchIndices.forEach((idx, i) => {
              translateCache.set(`${src}|${tgt}|${batchLines[i]}`, parts[i]);
              output[idx] = parts[i];
            });
            resolved = true;
          }
        }
      } catch {
        // Fallback per-line below
      }
    }

    if (!resolved) {
      const results = await Promise.all(batchLines.map((line) => translateSingleLine(line, src, tgt)));
      batchIndices.forEach((idx, i) => {
        if (results[i]) {
          translateCache.set(`${src}|${tgt}|${batchLines[i]}`, results[i]);
          output[idx] = results[i];
        }
      });
    }
  }

  return output;
}
