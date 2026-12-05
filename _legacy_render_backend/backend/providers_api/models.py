from django.db import models


class TestRun(models.Model):
    """Persisted history of scraper test executions."""

    tmdb_id = models.CharField(max_length=32)
    media_type = models.CharField(max_length=10, default='movie')
    season = models.IntegerField(null=True, blank=True)
    episode = models.IntegerField(null=True, blank=True)
    target_title = models.CharField(max_length=255, blank=True, default='')
    provider_ids = models.JSONField(default=list)
    total_duration_ms = models.IntegerField(default=0)
    total_streams = models.IntegerField(default=0)
    results_json = models.JSONField(default=list)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-created_at']

    def __str__(self):
        return f'{self.media_type}:{self.tmdb_id} ({self.total_streams} streams)'
