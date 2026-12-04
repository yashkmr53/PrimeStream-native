async function requestJson(url, options = {}) {
  const res = await fetch(url, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || data.detail || `Request failed (${res.status})`);
  }
  return data;
}

export function fetchProviders() {
  return requestJson('/api/providers/');
}

export function fetchHomeFeed() {
  return requestJson('/api/tmdb/home/');
}

export function searchTmdb(query, apiKey = '') {
  const params = new URLSearchParams({ query, type: 'multi', apiKey });
  return requestJson(`/api/tmdb/search/?${params.toString()}`);
}

export function fetchTmdbDetails(id, type = 'movie', apiKey = '') {
  const params = new URLSearchParams({ id, type, apiKey });
  return requestJson(`/api/tmdb/details/?${params.toString()}`);
}

export function fetchTmdbSeason(id, season = 1, apiKey = '') {
  const params = new URLSearchParams({ id, season: String(season), apiKey });
  return requestJson(`/api/tmdb/season/?${params.toString()}`);
}

export function runScraperTest(payload) {
  return requestJson('/api/test/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}
