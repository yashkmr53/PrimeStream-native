import json
import mimetypes
import re
from datetime import datetime, timezone
from pathlib import Path

import requests
from django.conf import settings
from django.http import FileResponse, HttpResponse, StreamingHttpResponse
from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from .models import TestRun
from .serializers import (
    ProbeRequestSerializer,
    TestRunHistorySerializer,
    TestRunRequestSerializer,
    TranslateRequestSerializer,
)
from .services import (
    fetch_opensubtitles,
    get_providers,
    get_tmdb_details,
    get_tmdb_home_feed,
    get_tmdb_season_episodes,
    invoke_node_runner,
    is_http_url,
    probe_and_rank_results,
    probe_stream_url,
    rewrite_m3u8,
    sanitize_headers,
    search_tmdb,
    translate_cue_texts,
)


class HealthView(APIView):
    def get(self, request):
        return Response({'ok': True, 'time': datetime.now(timezone.utc).isoformat()})


class ProviderListView(APIView):
    def get(self, request):
        refresh = request.query_params.get('refresh') == '1'
        try:
            providers = get_providers(refresh=refresh)
            return Response({'providers': providers})
        except Exception as exc:
            return Response({'error': str(exc)}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)


class TmdbHomeView(APIView):
    def get(self, request):
        api_key = request.query_params.get('apiKey', '')
        try:
            feed = get_tmdb_home_feed(api_key=api_key)
            return Response(feed)
        except requests.HTTPError as exc:
            code = exc.response.status_code if exc.response is not None else 502
            return Response({'error': f'TMDB feed failed ({code})'}, status=code)
        except Exception as exc:
            return Response({'error': str(exc)}, status=status.HTTP_502_BAD_GATEWAY)


class TmdbSearchView(APIView):
    def get(self, request):
        query = (request.query_params.get('query') or '').strip()
        media_type = request.query_params.get('type', 'multi')
        api_key = request.query_params.get('apiKey', '')
        if not query:
            return Response({'error': 'Missing query parameter'}, status=status.HTTP_400_BAD_REQUEST)
        try:
            results = search_tmdb(query, media_type=media_type, api_key=api_key)
            return Response({'results': results})
        except requests.HTTPError as exc:
            code = exc.response.status_code if exc.response is not None else 502
            return Response({'error': f'TMDB search failed ({code})'}, status=code)
        except Exception as exc:
            return Response({'error': str(exc)}, status=status.HTTP_502_BAD_GATEWAY)


class TmdbDetailsView(APIView):
    def get(self, request):
        tmdb_id = (request.query_params.get('id') or '').strip()
        media_type = request.query_params.get('type', 'movie')
        api_key = request.query_params.get('apiKey', '')
        if not tmdb_id:
            return Response({'error': 'Missing id parameter'}, status=status.HTTP_400_BAD_REQUEST)
        try:
            details = get_tmdb_details(tmdb_id, media_type=media_type, api_key=api_key)
            return Response(details)
        except requests.HTTPError as exc:
            code = exc.response.status_code if exc.response is not None else 502
            return Response({'error': f'TMDB details failed ({code})'}, status=code)
        except Exception as exc:
            return Response({'error': str(exc)}, status=status.HTTP_502_BAD_GATEWAY)


class TmdbSeasonView(APIView):
    def get(self, request):
        tmdb_id = (request.query_params.get('id') or '').strip()
        season = request.query_params.get('season', '1')
        api_key = request.query_params.get('apiKey', '')
        if not tmdb_id:
            return Response({'error': 'Missing id parameter'}, status=status.HTTP_400_BAD_REQUEST)
        try:
            season_num = int(season)
        except ValueError:
            return Response({'error': 'Invalid season number'}, status=status.HTTP_400_BAD_REQUEST)
        try:
            episodes = get_tmdb_season_episodes(tmdb_id, season_num, api_key=api_key)
            return Response({'episodes': episodes})
        except requests.HTTPError as exc:
            code = exc.response.status_code if exc.response is not None else 502
            return Response({'error': f'TMDB season failed ({code})'}, status=code)
        except Exception as exc:
            return Response({'error': str(exc)}, status=status.HTTP_502_BAD_GATEWAY)


class SubtitlesView(APIView):
    def get(self, request):
        tmdb_id = (request.query_params.get('tmdbId') or '').strip()
        media_type = (request.query_params.get('mediaType') or 'movie').strip()
        imdb_id = (request.query_params.get('imdbId') or '').strip()
        api_key = request.query_params.get('apiKey', '')
        season = request.query_params.get('season')
        episode = request.query_params.get('episode')

        if not tmdb_id and not imdb_id:
            return Response({'error': 'tmdbId or imdbId is required'}, status=status.HTTP_400_BAD_REQUEST)

        try:
            data = fetch_opensubtitles(
                tmdb_id=tmdb_id,
                media_type=media_type,
                season=int(season) if season else None,
                episode=int(episode) if episode else None,
                imdb_id=imdb_id,
                api_key=api_key,
            )
            return Response(data)
        except Exception as exc:
            return Response({'imdbId': imdb_id, 'subtitles': [], 'error': str(exc)}, status=status.HTTP_200_OK)


class TranslateView(APIView):
    def post(self, request):
        serializer = TranslateRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        translated = translate_cue_texts(
            texts=data['texts'],
            source_lang=data.get('sourceLang', 'en'),
            target_lang=data['targetLang'],
        )
        return Response({'translations': translated})


class RunTestView(APIView):
    def post(self, request):
        serializer = TestRunRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        timeout_ms = data['timeoutMs']
        runner_payload = {
            'command': 'run',
            'providerIds': data['providerIds'],
            'tmdbId': data['tmdbId'],
            'mediaType': data['mediaType'],
            'season': data.get('season'),
            'episode': data.get('episode'),
            'tmdbApiKey': data.get('tmdbApiKey', ''),
            'settingsByProvider': data.get('settingsByProvider', {}),
            'timeoutMs': timeout_ms,
        }

        try:
            runner_timeout_sec = max(30, int(timeout_ms / 1000) * max(1, len(data['providerIds']) // 2) + 15)
            output = invoke_node_runner(runner_payload, timeout_sec=runner_timeout_sec)
        except Exception as exc:
            return Response({'error': str(exc)}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)

        results = output.get('results', [])
        ranked_streams = probe_and_rank_results(results) if data.get('probeStreams') else []
        total_streams = sum(len(r.get('streams', [])) for r in results)
        total_duration_ms = output.get('totalDurationMs', 0)

        run_record = TestRun.objects.create(
            tmdb_id=data['tmdbId'],
            media_type=data['mediaType'],
            season=data.get('season'),
            episode=data.get('episode'),
            target_title=data.get('targetTitle', ''),
            provider_ids=data['providerIds'],
            total_duration_ms=total_duration_ms,
            total_streams=total_streams,
            results_json=results,
        )

        return Response({
            'runId': run_record.id,
            'totalDurationMs': total_duration_ms,
            'results': results,
            'rankedStreams': ranked_streams,
        })


class TestHistoryListView(APIView):
    def get(self, request):
        runs = TestRun.objects.all()[:15]
        return Response({'history': TestRunHistorySerializer(runs, many=True).data})

    def delete(self, request):
        TestRun.objects.all().delete()
        return Response({'ok': True})


class ProbeStreamView(APIView):
    def post(self, request):
        serializer = ProbeRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        result = probe_stream_url(data['url'], data.get('headers', {}))
        return Response(result)


class ProxyStreamView(APIView):
    def get(self, request):
        target_url = (request.query_params.get('url') or '').strip()
        encoded_headers = request.query_params.get('headers') or ''
        if not is_http_url(target_url):
            return Response({'error': 'Invalid proxy URL'}, status=status.HTTP_400_BAD_REQUEST)

        custom_headers = {}
        if encoded_headers:
            try:
                custom_headers = sanitize_headers(json.loads(encoded_headers))
            except Exception:
                return Response({'error': 'Invalid headers JSON'}, status=status.HTTP_400_BAD_REQUEST)

        range_header = request.META.get('HTTP_RANGE')
        if range_header:
            custom_headers['Range'] = range_header

        try:
            upstream = requests.get(target_url, headers=custom_headers, stream=True, allow_redirects=True, timeout=20)
        except Exception as exc:
            return Response({'error': str(exc)}, status=status.HTTP_502_BAD_GATEWAY)

        content_type = upstream.headers.get('Content-Type', 'application/octet-stream')
        final_url = upstream.url or target_url
        if request.query_params.get('vtt') == '1':
            raw_text = (
                upstream.content.decode('utf-8', errors='replace')
                .lstrip('\ufeff')
                .replace('\r\n', '\n')
                .replace('\r', '\n')
            )
            upstream.close()
            if not raw_text.lstrip().startswith('WEBVTT'):
                converted = re.sub(r'(\d{2}:\d{2}:\d{2}),(\d{3})', r'\1.\2', raw_text)
                raw_text = f'WEBVTT\n\n{converted}'
            response = HttpResponse(raw_text, status=200, content_type='text/vtt; charset=utf-8')
            response['Access-Control-Allow-Origin'] = '*'
            return response

        is_playlist = bool(re.search(r'mpegurl', content_type, re.I) or re.search(r'\.m3u8(\?|$)', final_url, re.I))

        if is_playlist:
            text = upstream.text
            upstream.close()
            rewritten = rewrite_m3u8(text, final_url, encoded_headers)
            response = HttpResponse(
                rewritten,
                status=upstream.status_code,
                content_type='application/vnd.apple.mpegurl; charset=utf-8',
            )
            response['Access-Control-Allow-Origin'] = '*'
            response['Cache-Control'] = 'no-store'
            return response

        def stream_chunks():
            try:
                for chunk in upstream.iter_content(chunk_size=65536):
                    if chunk:
                        yield chunk
            finally:
                upstream.close()

        response = StreamingHttpResponse(
            stream_chunks(),
            status=upstream.status_code,
            content_type=content_type,
        )
        response['Access-Control-Allow-Origin'] = '*'
        for header_name in ('Content-Length', 'Content-Range', 'Accept-Ranges'):
            val = upstream.headers.get(header_name)
            if val:
                response[header_name] = val
        return response


OTA_BUNDLE_DIR = Path(settings.BASE_DIR) / 'ota_bundles'
FRONTEND_DIST_DIR = Path(settings.BASE_DIR).parent / 'frontend' / 'dist'


class AppUpdateManifestView(APIView):
    """Return latest Capacitor OTA bundle manifest built by Dockerfile."""

    def get(self, request):
        manifest_file = OTA_BUNDLE_DIR / 'manifest.json'
        bundle_file = OTA_BUNDLE_DIR / 'dist-native.zip'
        if not manifest_file.is_file() or not bundle_file.is_file():
            return Response(
                {'error': 'No OTA bundle available'},
                status=status.HTTP_404_NOT_FOUND,
            )
        try:
            manifest = json.loads(manifest_file.read_text(encoding='utf-8'))
        except Exception as exc:
            return Response(
                {'error': f'Invalid OTA manifest: {exc}'},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR,
            )
        return Response({
            'version': manifest.get('version', ''),
            'sha256': manifest.get('sha256', ''),
            'built_at': manifest.get('built_at', ''),
            'url': request.build_absolute_uri('/api/app-update/bundle.zip'),
        })


class AppUpdateBundleView(APIView):
    """Stream zipped OTA bundle for Capacitor mobile auto-updates."""

    def get(self, request):
        bundle_file = OTA_BUNDLE_DIR / 'dist-native.zip'
        if not bundle_file.is_file():
            return Response(
                {'error': 'No OTA bundle available'},
                status=status.HTTP_404_NOT_FOUND,
            )
        resp = FileResponse(open(bundle_file, 'rb'), content_type='application/zip')
        resp['Cache-Control'] = 'no-cache'
        resp['Access-Control-Allow-Origin'] = '*'
        return resp


def serve_frontend_spa(request, asset_path: str = ''):
    """Serve built React + PWA assets (manifest, service worker, icons, bundle) from frontend/dist."""
    if not FRONTEND_DIST_DIR.exists():
        return HttpResponse(
            'Frontend build not found. Run "npm run build --prefix frontend" or use Vite dev server.',
            status=404,
            content_type='text/plain',
        )

    rel = asset_path.lstrip('/')
    candidate = (FRONTEND_DIST_DIR / rel).resolve()
    if rel and candidate.is_file() and str(candidate).startswith(str(FRONTEND_DIST_DIR.resolve())):
        ctype, _ = mimetypes.guess_type(str(candidate))
        if candidate.name == 'manifest.webmanifest':
            ctype = 'application/manifest+json; charset=utf-8'
        elif candidate.suffix == '.js':
            ctype = 'application/javascript; charset=utf-8'
        resp = FileResponse(open(candidate, 'rb'), content_type=ctype or 'application/octet-stream')
        if candidate.name in ('sw.js', 'manifest.webmanifest'):
            resp['Cache-Control'] = 'no-cache'
        return resp

    index_file = FRONTEND_DIST_DIR / 'index.html'
    if index_file.is_file():
        resp = FileResponse(open(index_file, 'rb'), content_type='text/html; charset=utf-8')
        resp['Cache-Control'] = 'no-cache'
        return resp
    return HttpResponse('index.html not found', status=404)
