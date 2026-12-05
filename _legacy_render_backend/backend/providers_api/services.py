import json
import os
import re
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
from pathlib import Path
from urllib.parse import urlencode, urljoin, urlparse

import requests
from django.conf import settings

NODE_RUNNER_SCRIPT = Path(settings.BASE_DIR) / 'node_runner' / 'runner.js'
TMDB_BASE_URL = 'https://api.themoviedb.org/3'

_PROVIDERS_CACHE = None
_HOME_FEED_CACHE = {}
_HOME_FEED_TTL_SEC = 600
_IMDB_ID_CACHE = {}
_SUBTITLES_CACHE = {}
_SUBTITLES_TTL_SEC = 1800
_TRANSLATE_CACHE = {}

_LANG_META_MAP = {
    'eng': ('English', 'en'), 'en': ('English', 'en'),
    'hin': ('Hindi', 'hi'), 'hi': ('Hindi', 'hi'),
    'spa': ('Spanish', 'es'), 'es': ('Spanish', 'es'),
    'fre': ('French', 'fr'), 'fra': ('French', 'fr'), 'fr': ('French', 'fr'),
    'ger': ('German', 'de'), 'deu': ('German', 'de'), 'de': ('German', 'de'),
    'ita': ('Italian', 'it'), 'it': ('Italian', 'it'),
    'por': ('Portuguese', 'pt'), 'pt': ('Portuguese', 'pt'),
    'pob': ('Portuguese (Brazil)', 'pt'), 'pt-br': ('Portuguese (Brazil)', 'pt'),
    'jpn': ('Japanese', 'ja'), 'ja': ('Japanese', 'ja'),
    'kor': ('Korean', 'ko'), 'ko': ('Korean', 'ko'),
    'ara': ('Arabic', 'ar'), 'ar': ('Arabic', 'ar'),
    'rus': ('Russian', 'ru'), 'ru': ('Russian', 'ru'),
    'ben': ('Bengali', 'bn'), 'bn': ('Bengali', 'bn'),
    'tam': ('Tamil', 'ta'), 'ta': ('Tamil', 'ta'),
    'tel': ('Telugu', 'te'), 'te': ('Telugu', 'te'),
    'chi': ('Chinese', 'zh'), 'zho': ('Chinese', 'zh'), 'zh': ('Chinese', 'zh'),
    'tur': ('Turkish', 'tr'), 'tr': ('Turkish', 'tr'),
    'ind': ('Indonesian', 'id'), 'id': ('Indonesian', 'id'),
    'dut': ('Dutch', 'nl'), 'nld': ('Dutch', 'nl'), 'nl': ('Dutch', 'nl'),
    'pol': ('Polish', 'pl'), 'pl': ('Polish', 'pl'),
    'ukr': ('Ukrainian', 'uk'), 'uk': ('Ukrainian', 'uk'),
    'ell': ('Greek', 'el'), 'gre': ('Greek', 'el'), 'el': ('Greek', 'el'),
    'sqi': ('Albanian', 'sq'), 'alb': ('Albanian', 'sq'), 'sq': ('Albanian', 'sq'),
    'ces': ('Czech', 'cs'), 'cze': ('Czech', 'cs'), 'cs': ('Czech', 'cs'),
    'swe': ('Swedish', 'sv'), 'sv': ('Swedish', 'sv'),
    'nor': ('Norwegian', 'no'), 'nob': ('Norwegian', 'no'), 'nno': ('Norwegian', 'no'), 'no': ('Norwegian', 'no'),
    'dan': ('Danish', 'da'), 'da': ('Danish', 'da'),
    'fin': ('Finnish', 'fi'), 'fi': ('Finnish', 'fi'),
    'hun': ('Hungarian', 'hu'), 'hu': ('Hungarian', 'hu'),
    'ron': ('Romanian', 'ro'), 'rum': ('Romanian', 'ro'), 'ro': ('Romanian', 'ro'),
    'bul': ('Bulgarian', 'bg'), 'bg': ('Bulgarian', 'bg'),
    'hrv': ('Croatian', 'hr'), 'hr': ('Croatian', 'hr'),
    'srp': ('Serbian', 'sr'), 'sr': ('Serbian', 'sr'),
    'slk': ('Slovak', 'sk'), 'slo': ('Slovak', 'sk'), 'sk': ('Slovak', 'sk'),
    'slv': ('Slovenian', 'sl'), 'sl': ('Slovenian', 'sl'),
    'vie': ('Vietnamese', 'vi'), 'vi': ('Vietnamese', 'vi'),
    'tha': ('Thai', 'th'), 'th': ('Thai', 'th'),
    'may': ('Malay', 'ms'), 'msa': ('Malay', 'ms'), 'ms': ('Malay', 'ms'),
    'fas': ('Persian', 'fa'), 'per': ('Persian', 'fa'), 'fa': ('Persian', 'fa'),
    'heb': ('Hebrew', 'he'), 'he': ('Hebrew', 'he'),
    'urd': ('Urdu', 'ur'), 'ur': ('Urdu', 'ur'),
    'mar': ('Marathi', 'mr'), 'mr': ('Marathi', 'mr'),
    'mal': ('Malayalam', 'ml'), 'ml': ('Malayalam', 'ml'),
    'kan': ('Kannada', 'kn'), 'kn': ('Kannada', 'kn'),
    'pan': ('Punjabi', 'pa'), 'pa': ('Punjabi', 'pa'),
    'guj': ('Gujarati', 'gu'), 'gu': ('Gujarati', 'gu'),
    'est': ('Estonian', 'et'), 'et': ('Estonian', 'et'),
    'lav': ('Latvian', 'lv'), 'lv': ('Latvian', 'lv'),
    'lit': ('Lithuanian', 'lt'), 'lt': ('Lithuanian', 'lt'),
    'bos': ('Bosnian', 'bs'), 'bs': ('Bosnian', 'bs'),
    'mkd': ('Macedonian', 'mk'), 'mac': ('Macedonian', 'mk'), 'mk': ('Macedonian', 'mk'),
    'cat': ('Catalan', 'ca'), 'ca': ('Catalan', 'ca'),
    'tgl': ('Filipino', 'tl'), 'fil': ('Filipino', 'tl'), 'tl': ('Filipino', 'tl'),
}


def _get_tmdb_key(api_key: str = '') -> str:
    key = (api_key or '').strip() or getattr(settings, 'TMDB_API_KEY', '').strip() or os.environ.get('TMDB_API_KEY', '').strip()
    if not key:
        raise ValueError('TMDB_API_KEY is not configured in environment or .env file.')
    return key


def invoke_node_runner(payload: dict, timeout_sec: int = 90) -> dict:
    """Execute the Node.js sandbox runner with JSON stdin/stdout."""
    proc = subprocess.run(
        ['node', str(NODE_RUNNER_SCRIPT)],
        input=json.dumps(payload),
        text=True,
        capture_output=True,
        timeout=timeout_sec,
        check=False,
    )
    if proc.returncode != 0:
        err_msg = proc.stderr.strip() or proc.stdout.strip() or f'Node runner exited with {proc.returncode}'
        raise RuntimeError(err_msg)
    return json.loads(proc.stdout)


def get_providers(refresh: bool = False) -> list:
    global _PROVIDERS_CACHE
    if _PROVIDERS_CACHE is None or refresh:
        data = invoke_node_runner({'command': 'list'}, timeout_sec=30)
        _PROVIDERS_CACHE = data.get('providers', [])
    return _PROVIDERS_CACHE


def _is_released(raw_date: str | None) -> bool:
    if not raw_date or len(raw_date) < 10:
        return False
    today_iso = datetime.now().strftime('%Y-%m-%d')
    return raw_date[:10] <= today_iso


def _format_tmdb_item(item: dict, forced_type: str | None = None) -> dict | None:
    item_type = forced_type or item.get('media_type')
    if item_type not in ('movie', 'tv'):
        return None
    date = item.get('first_air_date') if item_type == 'tv' else item.get('release_date')
    if not _is_released(date):
        return None
    title = (
        item.get('name') or item.get('original_name')
        if item_type == 'tv'
        else item.get('title') or item.get('original_title')
    )
    poster = item.get('poster_path')
    backdrop = item.get('backdrop_path')
    vote = item.get('vote_average')
    return {
        'id': item.get('id'),
        'mediaType': item_type,
        'title': title or 'Untitled',
        'year': date[:4] if date else '',
        'releaseDate': date[:10] if date else '',
        'overview': item.get('overview', ''),
        'posterUrl': f'https://image.tmdb.org/t/p/w342{poster}' if poster else None,
        'backdropUrl': f'https://image.tmdb.org/t/p/w1280{backdrop}' if backdrop else None,
        'rating': round(vote, 1) if isinstance(vote, (int, float)) and vote > 0 else None,
    }


def search_tmdb(query: str, media_type: str = 'multi', api_key: str = '') -> list:
    key = _get_tmdb_key(api_key)
    endpoint = f'search/{media_type}' if media_type in ('movie', 'tv') else 'search/multi'
    resp = requests.get(
        f'{TMDB_BASE_URL}/{endpoint}',
        params={'api_key': key, 'query': query, 'include_adult': 'false'},
        timeout=12,
    )
    resp.raise_for_status()
    data = resp.json()

    results = []
    forced = media_type if media_type in ('movie', 'tv') else None
    for item in data.get('results', []):
        formatted = _format_tmdb_item(item, forced_type=forced)
        if not formatted:
            continue
        results.append(formatted)
        if len(results) >= 15:
            break
    return results


def _pick_youtube_trailer(video_results: list) -> str | None:
    videos = [
        v for v in (video_results or [])
        if v.get('site') == 'YouTube' and v.get('key') and v.get('type') in ('Trailer', 'Teaser')
    ]
    if not videos:
        return None
    videos.sort(
        key=lambda v: (
            0 if v.get('type') == 'Trailer' else 1,
            0 if v.get('official') else 1,
        )
    )
    return videos[0].get('key')


def _fetch_trailer_key(item: dict, api_key: str) -> str | None:
    kind = 'tv' if item.get('mediaType') == 'tv' else 'movie'
    try:
        resp = requests.get(
            f"{TMDB_BASE_URL}/{kind}/{item['id']}/videos",
            params={'api_key': api_key, 'language': 'en-US'},
            timeout=8,
        )
        if not resp.ok:
            return None
        return _pick_youtube_trailer(resp.json().get('results', []))
    except Exception:
        return None


def get_tmdb_home_feed(api_key: str = '') -> dict:
    key = _get_tmdb_key(api_key)
    today_iso = datetime.now().strftime('%Y-%m-%d')
    cache_key = f'{key}:{today_iso}:v2'
    now = time.monotonic()
    cached = _HOME_FEED_CACHE.get(cache_key)
    if cached and (now - cached['ts'] < _HOME_FEED_TTL_SEC):
        return cached['data']

    endpoints = [
        ('trending', 'trending/all/week', None),
        ('latestMovies', 'movie/now_playing', 'movie'),
        ('latestSeries', 'tv/on_the_air', 'tv'),
        ('popularMovies', 'movie/popular', 'movie'),
        ('popularSeries', 'tv/popular', 'tv'),
    ]

    def fetch_one(spec):
        slot, path, forced = spec
        resp = requests.get(
            f'{TMDB_BASE_URL}/{path}',
            params={'api_key': key, 'language': 'en-US', 'page': 1},
            timeout=12,
        )
        resp.raise_for_status()
        items = []
        for raw in resp.json().get('results', []):
            formatted = _format_tmdb_item(raw, forced_type=forced)
            if formatted and (formatted['posterUrl'] or formatted['backdropUrl']):
                items.append(formatted)
            if len(items) >= 16:
                break
        return slot, items

    sections = {}
    with ThreadPoolExecutor(max_workers=5) as pool:
        for slot, items in pool.map(fetch_one, endpoints):
            sections[slot] = items

    featured = [
        item for item in sections.get('trending', [])
        if item.get('backdropUrl') and item.get('overview')
    ][:8]

    if featured:
        with ThreadPoolExecutor(max_workers=len(featured)) as pool:
            trailer_keys = list(pool.map(lambda it: _fetch_trailer_key(it, key), featured))
        for item, t_key in zip(featured, trailer_keys):
            item['trailerKey'] = t_key

    payload = {
        'featured': featured,
        'shelves': [
            {'id': 'trending', 'title': 'Trending This Week', 'items': sections.get('trending', [])},
            {'id': 'latestMovies', 'title': 'Latest Movie Releases', 'items': sections.get('latestMovies', [])},
            {'id': 'latestSeries', 'title': 'Latest Series & Shows', 'items': sections.get('latestSeries', [])},
            {'id': 'popularMovies', 'title': 'Popular Movies', 'items': sections.get('popularMovies', [])},
            {'id': 'popularSeries', 'title': 'Top TV Series', 'items': sections.get('popularSeries', [])},
        ],
    }
    _HOME_FEED_CACHE[cache_key] = {'ts': now, 'data': payload}
    return payload


def _pick_logo_url(images_obj: dict) -> str | None:
    logos = images_obj.get('logos') or []
    if not logos:
        return None
    ranked = sorted(
        logos,
        key=lambda l: (
            0 if l.get('iso_639_1') == 'en' else 1,
            -(l.get('vote_average') or 0),
            -(l.get('width') or 0),
        ),
    )
    path = ranked[0].get('file_path')
    if not path:
        return None
    size = 'original' if path.lower().endswith('.svg') else 'w500'
    return f'https://image.tmdb.org/t/p/{size}{path}'


def get_tmdb_details(tmdb_id: str, media_type: str = 'movie', api_key: str = '') -> dict:
    key = _get_tmdb_key(api_key)
    kind = 'tv' if media_type == 'tv' else 'movie'
    resp = requests.get(
        f'{TMDB_BASE_URL}/{kind}/{tmdb_id}',
        params={
            'api_key': key,
            'append_to_response': 'images,videos,credits,recommendations,similar',
            'include_image_language': 'en,null',
        },
        timeout=12,
    )
    resp.raise_for_status()
    data = resp.json()

    seasons = [
        {
            'seasonNumber': s.get('season_number'),
            'name': s.get('name'),
            'episodeCount': s.get('episode_count') or 1,
        }
        for s in data.get('seasons', [])
        if (s.get('season_number') or 0) > 0
    ]

    cast = [
        {
            'id': c.get('id'),
            'name': c.get('name') or '',
            'character': c.get('character') or '',
            'profileUrl': f"https://image.tmdb.org/t/p/w185{c['profile_path']}" if c.get('profile_path') else None,
        }
        for c in (data.get('credits') or {}).get('cast', [])[:16]
        if c.get('name')
    ]

    recommendations = []
    seen_rec_ids = {str(data.get('id'))}
    raw_rec_pool = [
        *((data.get('recommendations') or {}).get('results', []) or []),
        *((data.get('similar') or {}).get('results', []) or []),
    ]
    for rec in raw_rec_pool:
        formatted = _format_tmdb_item(rec, forced_type=kind)
        if not formatted or not formatted.get('posterUrl'):
            continue
        rec_key = str(formatted.get('id'))
        if rec_key in seen_rec_ids:
            continue
        seen_rec_ids.add(rec_key)
        recommendations.append(formatted)
        if len(recommendations) >= 16:
            break

    poster = data.get('poster_path')
    backdrop = data.get('backdrop_path')
    date = data.get('release_date') or data.get('first_air_date') or ''
    vote = data.get('vote_average')
    runtime = data.get('runtime') or (data.get('episode_run_time') or [None])[0]
    genres = [g.get('name') for g in data.get('genres', []) if g.get('name')]
    return {
        'id': data.get('id'),
        'mediaType': kind,
        'title': data.get('name') if kind == 'tv' else data.get('title'),
        'year': date[:4],
        'releaseDate': date[:10],
        'overview': data.get('overview', ''),
        'posterUrl': f'https://image.tmdb.org/t/p/w500{poster}' if poster else None,
        'backdropUrl': f'https://image.tmdb.org/t/p/w1280{backdrop}' if backdrop else None,
        'logoUrl': _pick_logo_url(data.get('images') or {}),
        'trailerKey': _pick_youtube_trailer((data.get('videos') or {}).get('results', [])),
        'rating': round(vote, 1) if isinstance(vote, (int, float)) and vote > 0 else None,
        'runtime': runtime,
        'genres': genres,
        'cast': cast,
        'seasons': seasons,
        'recommendations': recommendations,
    }


def get_tmdb_season_episodes(tmdb_id: str, season_number: int, api_key: str = '') -> list:
    key = _get_tmdb_key(api_key)
    resp = requests.get(
        f'{TMDB_BASE_URL}/tv/{tmdb_id}/season/{season_number}',
        params={'api_key': key},
        timeout=12,
    )
    resp.raise_for_status()
    data = resp.json()
    return [
        {
            'episodeNumber': ep.get('episode_number'),
            'name': ep.get('name') or f"Episode {ep.get('episode_number')}",
            'overview': ep.get('overview', ''),
            'stillUrl': f"https://image.tmdb.org/t/p/w300{ep['still_path']}" if ep.get('still_path') else None,
            'runtime': ep.get('runtime'),
        }
        for ep in data.get('episodes', [])
    ]


def sanitize_headers(raw_headers: dict) -> dict:
    out = {}
    if not isinstance(raw_headers, dict):
        return out
    for k, v in raw_headers.items():
        if not isinstance(v, str):
            continue
        if k.lower() in ('host', 'content-length', 'connection'):
            continue
        out[k] = v
    return out


def is_http_url(raw: str) -> bool:
    try:
        parsed = urlparse(raw)
        return parsed.scheme in ('http', 'https') and bool(parsed.netloc)
    except Exception:
        return False


def probe_stream_url(url: str, headers: dict, timeout_sec: float = 10.0) -> dict:
    clean_headers = sanitize_headers(headers)
    if not any(k.lower() == 'range' for k in clean_headers):
        clean_headers['Range'] = 'bytes=0-2047'

    start = time.monotonic()
    try:
        with requests.get(
            url,
            headers=clean_headers,
            stream=True,
            allow_redirects=True,
            timeout=(min(2.5, timeout_sec), timeout_sec),
        ) as resp:
            content_type = resp.headers.get('Content-Type', '')
            content_length = resp.headers.get('Content-Length') or resp.headers.get('Content-Range') or ''
            is_hls = bool(
                re.search(r'mpegurl', content_type, re.I) or re.search(r'\.m3u8(\?|$)', url, re.I)
            )
            is_html_ct = bool(re.search(r'text/html', content_type, re.I))

            chunk = next(resp.iter_content(chunk_size=1024, decode_unicode=False), b'')
            duration_ms = max(1, int((time.monotonic() - start) * 1000))
            preview = chunk.decode('utf-8', errors='replace')[:600] if (is_hls or is_html_ct or re.search(r'text|json', content_type, re.I)) else ''

            looks_html = is_html_ct or preview.lstrip().lower().startswith(('<!doctype html', '<html'))
            valid_hls = (not is_hls) or ('#EXTM3U' in preview)
            ok = (resp.ok or resp.status_code == 206) and not looks_html and valid_hls

            return {
                'ok': ok,
                'status': resp.status_code,
                'statusText': resp.reason,
                'contentType': content_type,
                'contentLength': content_length,
                'finalUrl': resp.url,
                'durationMs': duration_ms,
                'preview': preview if (is_hls or not ok) else '',
            }
    except Exception as exc:
        return {
            'ok': False,
            'status': 0,
            'durationMs': int((time.monotonic() - start) * 1000),
            'error': str(exc),
        }


def _score_stream_for_latency(stream: dict, probe: dict | None, provider_duration_ms: int) -> float:
    url = str(stream.get('url') or '').lower()
    quality = str(stream.get('quality') or '').lower()
    probe_ok = probe.get('ok') if probe else None

    score = 0.0
    if probe_ok is True:
        score += 20000.0
        latency_ms = min(6000, max(1, int(probe.get('durationMs') or 6000)))
        score += float(6000 - latency_ms)
    elif probe_ok is False:
        score -= 10000.0

    # Browser container compatibility & fast first-segment start
    if re.search(r'\.m3u8(\?|$)', url):
        score += 320.0
    elif re.search(r'\.mp4(\?|$)', url):
        score += 300.0
    elif re.search(r'\.mkv(\?|$)', url):
        score -= 400.0

    if '1080' in quality:
        score += 80.0
    elif '2160' in quality or '4k' in quality:
        score += 65.0
    elif '720' in quality:
        score += 55.0
    elif '480' in quality:
        score += 25.0

    if provider_duration_ms > 0:
        score += max(0.0, 400.0 - min(400.0, provider_duration_ms / 25.0))
    return round(score, 2)


def probe_and_rank_results(results: list, max_probes: int = 12, deadline_sec: float = 2.6) -> list:
    """Concurrently measure TTFB/reachability for candidate streams and return ranked stream list."""
    candidates = []
    seen_urls = set()

    for res in results:
        pid = res.get('providerId')
        for idx, stream in enumerate(res.get('streams') or []):
            url = (stream.get('url') or '').strip()
            if not is_http_url(url) or url in seen_urls:
                continue
            seen_urls.add(url)
            is_mkv = bool(re.search(r'\.mkv(\?|$)', url, re.I))
            candidates.append((is_mkv, len(candidates), res, idx, stream, pid))

    candidates.sort(key=lambda c: (c[0], c[1]))
    to_probe = candidates[:max_probes]
    probe_by_url = {}

    if to_probe:
        executor = ThreadPoolExecutor(max_workers=min(10, len(to_probe)))
        try:
            future_to_url = {
                executor.submit(
                    probe_stream_url,
                    item[4]['url'],
                    item[4].get('headers') or {},
                    deadline_sec,
                ): item[4]['url']
                for item in to_probe
            }
            try:
                for fut in as_completed(future_to_url, timeout=deadline_sec):
                    url = future_to_url[fut]
                    try:
                        probe_by_url[url] = fut.result()
                    except Exception as exc:
                        probe_by_url[url] = {'ok': False, 'status': 0, 'durationMs': int(deadline_sec * 1000), 'error': str(exc)}
            except TimeoutError:
                pass
            for fut in future_to_url:
                if not fut.done():
                    fut.cancel()
        finally:
            executor.shutdown(wait=False, cancel_futures=True)

    ranked = []
    for res in results:
        pid = res.get('providerId')
        p_dur = int(res.get('durationMs') or 0)
        enriched_list = []
        for stream in res.get('streams') or []:
            url = (stream.get('url') or '').strip()
            probe = probe_by_url.get(url)
            score = _score_stream_for_latency(stream, probe, p_dur)
            enriched = dict(stream)
            enriched['providerId'] = pid
            enriched['providerDurationMs'] = p_dur
            enriched['rankScore'] = score
            if probe:
                enriched['probeOk'] = bool(probe.get('ok'))
                enriched['latencyMs'] = probe.get('durationMs')
                enriched['probeStatus'] = probe.get('status')
            enriched_list.append(enriched)
            ranked.append(enriched)
        enriched_list.sort(key=lambda s: s.get('rankScore', 0), reverse=True)
        res['streams'] = enriched_list

    ranked.sort(key=lambda s: s.get('rankScore', 0), reverse=True)
    return ranked


def get_tmdb_imdb_id(tmdb_id: str, media_type: str = 'movie', api_key: str = '') -> str:
    kind = 'tv' if media_type == 'tv' else 'movie'
    cache_key = f'{kind}:{tmdb_id}'
    if cache_key in _IMDB_ID_CACHE:
        return _IMDB_ID_CACHE[cache_key]

    key = _get_tmdb_key(api_key)
    resp = requests.get(
        f'{TMDB_BASE_URL}/{kind}/{tmdb_id}/external_ids',
        params={'api_key': key},
        timeout=10,
    )
    resp.raise_for_status()
    imdb_id = (resp.json().get('imdb_id') or '').strip()
    if imdb_id:
        _IMDB_ID_CACHE[cache_key] = imdb_id
    return imdb_id


def fetch_opensubtitles(
    tmdb_id: str,
    media_type: str = 'movie',
    season: int | None = None,
    episode: int | None = None,
    imdb_id: str = '',
    api_key: str = '',
) -> dict:
    resolved_imdb = (imdb_id or '').strip() or get_tmdb_imdb_id(tmdb_id, media_type, api_key)
    if not resolved_imdb:
        return {'imdbId': '', 'subtitles': []}

    stremio_type = 'series' if media_type == 'tv' else 'movie'
    if stremio_type == 'series':
        s_num = int(season or 1)
        e_num = int(episode or 1)
        video_id = f'{resolved_imdb}:{s_num}:{e_num}'
    else:
        video_id = resolved_imdb

    cache_key = f'{stremio_type}:{video_id}:v2'
    now = time.monotonic()
    cached = _SUBTITLES_CACHE.get(cache_key)
    if cached and (now - cached['ts'] < _SUBTITLES_TTL_SEC):
        return cached['data']

    resp = requests.get(
        f'https://opensubtitles-v3.strem.io/subtitles/{stremio_type}/{video_id}.json',
        headers={'User-Agent': 'PrimeStream/1.0'},
        timeout=10,
    )
    resp.raise_for_status()
    raw_subs = resp.json().get('subtitles') or []

    priority_langs = ['eng', 'en', 'hin', 'hi', 'spa', 'es', 'fre', 'fra', 'fr', 'por', 'pob', 'ger', 'deu', 'ara', 'jpn', 'kor', 'ita', 'rus', 'tur']
    priority_rank = {code: idx for idx, code in enumerate(priority_langs)}

    def release_score(item: dict) -> int:
        name = f"{item.get('movieReleaseName') or ''} {item.get('subtitleFileName') or ''} {item.get('releaseFormat') or ''}".lower()
        if 'bluray' in name or 'bdrip' in name:
            return 0
        if 'web-dl' in name or 'webrip' in name or 'web' in name:
            return 1
        if 'hdtv' in name:
            return 2
        return 3

    def detect_badge(item: dict) -> str:
        text = f"{item.get('movieReleaseName') or ''} {item.get('subtitleFileName') or ''} {item.get('releaseFormat') or ''}".lower()
        if 'bluray' in text or 'bdrip' in text:
            return 'BluRay'
        if 'web-dl' in text or 'webrip' in text:
            return 'WEB-DL'
        if 'hdtv' in text:
            return 'HDTV'
        if 'dvd' in text:
            return 'DVD'
        return 'OpenSubtitles'

    seen_languages = set()
    selected = []
    ordered_raw = sorted(
        raw_subs,
        key=lambda item: (
            priority_rank.get(str(item.get('lang') or '').lower(), 999),
            release_score(item),
        ),
    )

    for item in ordered_raw:
        url = (item.get('url') or '').strip()
        if not is_http_url(url):
            continue
        lang_code = str(item.get('lang') or 'und').lower()
        lang_name, iso2 = _LANG_META_MAP.get(lang_code, (lang_code.upper(), lang_code[:2] or 'en'))
        if lang_name in seen_languages:
            continue
        seen_languages.add(lang_name)

        badge = detect_badge(item)
        selected.append({
            'id': str(item.get('id') or f'{lang_code}-{len(selected)}'),
            'lang': lang_code,
            'iso2': iso2,
            'languageName': lang_name,
            'label': lang_name,
            'badge': badge,
            'releaseName': item.get('movieReleaseName') or item.get('subtitleFileName') or '',
            'url': url,
            'source': 'OpenSubtitles',
        })
        if len(selected) >= 35:
            break

    result = {'imdbId': resolved_imdb, 'subtitles': selected}
    _SUBTITLES_CACHE[cache_key] = {'ts': now, 'data': result}
    return result


_TRANSLATE_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
}


def _is_valid_translation(text: str) -> bool:
    if not text:
        return False
    upper = text.upper()
    return 'MYMEMORY WARNING' not in upper and 'QUERY LENGTH LIMIT' not in upper


def _translate_single_line(text: str, src: str, tgt: str) -> str:
    try:
        resp = requests.get(
            'https://translate.googleapis.com/translate_a/single',
            params={'client': 'gtx', 'sl': src, 'tl': tgt, 'dt': 't', 'q': text},
            headers=_TRANSLATE_HEADERS,
            timeout=5,
        )
        if resp.ok:
            payload = resp.json()
            if isinstance(payload, list) and payload and isinstance(payload[0], list):
                translated = ''.join(seg[0] for seg in payload[0] if seg and seg[0]).strip()
                if _is_valid_translation(translated):
                    return translated
    except Exception:
        pass

    try:
        resp = requests.get(
            'https://api.mymemory.translated.net/get',
            params={'q': text, 'langpair': f'{src}|{tgt}'},
            headers=_TRANSLATE_HEADERS,
            timeout=5,
        )
        if resp.ok:
            payload = resp.json()
            translated = ((payload.get('responseData') or {}).get('translatedText') or '').strip()
            if _is_valid_translation(translated):
                return translated
    except Exception:
        pass
    return ''


def translate_cue_texts(texts: list[str], source_lang: str = 'en', target_lang: str = 'hi') -> list[str]:
    src = _LANG_META_MAP.get(source_lang.lower(), (source_lang, source_lang[:2] or 'en'))[1]
    tgt = _LANG_META_MAP.get(target_lang.lower(), (target_lang, target_lang[:2] or 'en'))[1]
    if not texts or src == tgt:
        return texts

    output = [''] * len(texts)
    missing_indices = []
    missing_lines = {}
    for idx, txt in enumerate(texts):
        clean = (txt or '').replace('\n', ' ').strip()
        if not clean:
            continue
        cached = _TRANSLATE_CACHE.get((src, tgt, clean))
        if cached:
            output[idx] = cached
        else:
            missing_indices.append(idx)
            missing_lines[idx] = clean

    pos = 0
    while pos < len(missing_indices):
        batch_indices = []
        batch_lines = []
        char_len = 0
        while pos < len(missing_indices):
            idx = missing_indices[pos]
            line = missing_lines[idx]
            if batch_lines and (char_len + len(line) + 5 > 380 or len(batch_lines) >= 6):
                break
            batch_indices.append(idx)
            batch_lines.append(line)
            char_len += len(line) + 5
            pos += 1

        joined_gtx = '\n'.join(batch_lines)
        resolved = False
        try:
            resp = requests.get(
                'https://translate.googleapis.com/translate_a/single',
                params={'client': 'gtx', 'sl': src, 'tl': tgt, 'dt': 't', 'q': joined_gtx},
                headers=_TRANSLATE_HEADERS,
                timeout=5,
            )
            if resp.ok:
                payload = resp.json()
                if isinstance(payload, list) and payload and isinstance(payload[0], list):
                    translated_blob = ''.join(seg[0] for seg in payload[0] if seg and seg[0])
                    parts = [p.strip() for p in translated_blob.splitlines()]
                    if len(parts) == len(batch_indices) and all(_is_valid_translation(p) for p in parts):
                        for idx, orig, tr in zip(batch_indices, batch_lines, parts):
                            _TRANSLATE_CACHE[(src, tgt, orig)] = tr
                            output[idx] = tr
                        resolved = True
        except Exception:
            pass

        if not resolved:
            joined_mm = ' ||| '.join(batch_lines)
            try:
                resp = requests.get(
                    'https://api.mymemory.translated.net/get',
                    params={'q': joined_mm, 'langpair': f'{src}|{tgt}'},
                    headers=_TRANSLATE_HEADERS,
                    timeout=6,
                )
                if resp.ok:
                    payload = resp.json()
                    translated_blob = ((payload.get('responseData') or {}).get('translatedText') or '').strip()
                    parts = [p.strip() for p in translated_blob.split('|||')]
                    if len(parts) == len(batch_indices) and all(_is_valid_translation(p) for p in parts):
                        for idx, orig, tr in zip(batch_indices, batch_lines, parts):
                            _TRANSLATE_CACHE[(src, tgt, orig)] = tr
                            output[idx] = tr
                        resolved = True
            except Exception:
                pass

        if not resolved:
            with ThreadPoolExecutor(max_workers=4) as pool:
                futures = {
                    pool.submit(_translate_single_line, orig, src, tgt): (idx, orig)
                    for idx, orig in zip(batch_indices, batch_lines)
                }
                for fut in as_completed(futures):
                    idx, orig = futures[fut]
                    tr = fut.result()
                    if tr:
                        _TRANSLATE_CACHE[(src, tgt, orig)] = tr
                        output[idx] = tr

    return output


def rewrite_m3u8(playlist_text: str, base_url: str, encoded_headers: str) -> str:
    def to_proxy(raw_ref: str) -> str:
        abs_url = urljoin(base_url, raw_ref)
        params = {'url': abs_url}
        if encoded_headers:
            params['headers'] = encoded_headers
        return f'/api/proxy/?{urlencode(params)}'

    lines = []
    for line in playlist_text.splitlines():
        trimmed = line.strip()
        if not trimmed:
            lines.append(line)
        elif trimmed.startswith('#'):
            lines.append(re.sub(r'URI="([^"]+)"', lambda m: f'URI="{to_proxy(m.group(1))}"', line))
        else:
            lines.append(to_proxy(trimmed))
    return '\n'.join(lines)
