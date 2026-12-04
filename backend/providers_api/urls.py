from django.urls import path

from .views import (
    AppUpdateBundleView,
    AppUpdateManifestView,
    HealthView,
    ProbeStreamView,
    ProviderListView,
    ProxyStreamView,
    RunTestView,
    SubtitlesView,
    TestHistoryListView,
    TmdbDetailsView,
    TmdbHomeView,
    TmdbSearchView,
    TmdbSeasonView,
    TranslateView,
)

urlpatterns = [
    path('health/', HealthView.as_view(), name='health'),
    path('app-update/', AppUpdateManifestView.as_view(), name='app-update-manifest'),
    path('app-update/bundle.zip', AppUpdateBundleView.as_view(), name='app-update-bundle'),
    path('providers/', ProviderListView.as_view(), name='providers'),
    path('tmdb/home/', TmdbHomeView.as_view(), name='tmdb-home'),
    path('tmdb/search/', TmdbSearchView.as_view(), name='tmdb-search'),
    path('tmdb/details/', TmdbDetailsView.as_view(), name='tmdb-details'),
    path('tmdb/season/', TmdbSeasonView.as_view(), name='tmdb-season'),
    path('subtitles/', SubtitlesView.as_view(), name='subtitles'),
    path('translate/', TranslateView.as_view(), name='translate'),
    path('test/', RunTestView.as_view(), name='run-test'),
    path('history/', TestHistoryListView.as_view(), name='test-history'),
    path('probe/', ProbeStreamView.as_view(), name='probe-stream'),
    path('proxy/', ProxyStreamView.as_view(), name='proxy-stream'),
]
