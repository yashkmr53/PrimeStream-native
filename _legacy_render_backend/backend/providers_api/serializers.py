from django.core.validators import URLValidator
from rest_framework import serializers

from .models import TestRun


class TestRunRequestSerializer(serializers.Serializer):
    providerIds = serializers.ListField(
        child=serializers.RegexField(regex=r'^[a-zA-Z0-9_-]+$'),
        min_length=1,
    )
    tmdbId = serializers.CharField(max_length=32)
    mediaType = serializers.ChoiceField(choices=['movie', 'tv'], default='movie')
    season = serializers.IntegerField(required=False, allow_null=True, min_value=1)
    episode = serializers.IntegerField(required=False, allow_null=True, min_value=1)
    targetTitle = serializers.CharField(required=False, allow_blank=True, default='')
    tmdbApiKey = serializers.CharField(required=False, allow_blank=True, default='')
    settingsByProvider = serializers.DictField(required=False, default=dict)
    timeoutMs = serializers.IntegerField(required=False, min_value=3000, max_value=60000, default=25000)
    probeStreams = serializers.BooleanField(required=False, default=False)


class ProbeRequestSerializer(serializers.Serializer):
    url = serializers.CharField(validators=[URLValidator(schemes=['http', 'https'])])
    headers = serializers.DictField(
        child=serializers.CharField(),
        required=False,
        default=dict,
    )


class TranslateRequestSerializer(serializers.Serializer):
    texts = serializers.ListField(
        child=serializers.CharField(allow_blank=True, max_length=600),
        min_length=1,
        max_length=25,
    )
    sourceLang = serializers.CharField(required=False, default='en', max_length=16)
    targetLang = serializers.CharField(max_length=16)


class TestRunHistorySerializer(serializers.ModelSerializer):
    class Meta:
        model = TestRun
        fields = [
            'id',
            'tmdb_id',
            'media_type',
            'season',
            'episode',
            'target_title',
            'provider_ids',
            'total_duration_ms',
            'total_streams',
            'results_json',
            'created_at',
        ]
