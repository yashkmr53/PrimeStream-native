import json
import os
import re
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor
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
            'append_to_response': 'images,videos,credits',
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


def probe_stream_url(url: str, headers: dict) -> dict:
    clean_headers = sanitize_headers(headers)
    if not any(k.lower() == 'range' for k in clean_headers):
        clean_headers['Range'] = 'bytes=0-2047'

    start = time.monotonic()
    try:
        with requests.get(url, headers=clean_headers, stream=True, allow_redirects=True, timeout=10) as resp:
            duration_ms = int((time.monotonic() - start) * 1000)
            content_type = resp.headers.get('Content-Type', '')
            content_length = resp.headers.get('Content-Length') or resp.headers.get('Content-Range') or ''
            preview = ''
            if re.search(r'mpegurl|text|json', content_type, re.I) or re.search(r'\.m3u8(\?|$)', url, re.I):
                chunk = next(resp.iter_content(chunk_size=1024, decode_unicode=False), b'')
                preview = chunk.decode('utf-8', errors='replace')[:600]

            return {
                'ok': resp.ok or resp.status_code == 206,
                'status': resp.status_code,
                'statusText': resp.reason,
                'contentType': content_type,
                'contentLength': content_length,
                'finalUrl': resp.url,
                'durationMs': duration_ms,
                'preview': preview,
            }
    except Exception as exc:
        return {
            'ok': False,
            'status': 0,
            'durationMs': int((time.monotonic() - start) * 1000),
            'error': str(exc),
        }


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
