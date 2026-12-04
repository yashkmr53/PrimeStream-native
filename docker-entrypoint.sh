#!/bin/sh
set -e

PLUGIN_DIR="${NUVIO_PLUGIN_DIR:-/app/nuvio-plugin}"

if [ ! -f "$PLUGIN_DIR/manifest.json" ]; then
  if [ -n "$PROVIDER_REPO_URL" ]; then
    echo "Fetching providers from PROVIDER_REPO_URL..."
    rm -rf "$PLUGIN_DIR"
    git clone --depth 1 "$PROVIDER_REPO_URL" "$PLUGIN_DIR"
  elif [ -n "$PROVIDER_BUNDLE_URL" ]; then
    echo "Fetching provider archive from PROVIDER_BUNDLE_URL..."
    mkdir -p "$PLUGIN_DIR"
    curl -fsSL "$PROVIDER_BUNDLE_URL" -o /tmp/providers.tar.gz
    tar -xzf /tmp/providers.tar.gz -C "$PLUGIN_DIR" --strip-components=1 2>/dev/null || tar -xzf /tmp/providers.tar.gz -C "$PLUGIN_DIR"
    rm -f /tmp/providers.tar.gz
  else
    echo "Warning: $PLUGIN_DIR/manifest.json not found and neither PROVIDER_REPO_URL nor PROVIDER_BUNDLE_URL is set."
  fi
fi

python /app/backend/manage.py migrate --noinput

exec gunicorn config.wsgi:application \
  --chdir /app/backend \
  --bind "0.0.0.0:${PORT:-8000}" \
  --workers "${WEB_CONCURRENCY:-1}" \
  --threads "${GUNICORN_THREADS:-8}" \
  --timeout "${GUNICORN_TIMEOUT:-120}"
