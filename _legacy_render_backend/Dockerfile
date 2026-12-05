# Stage 1: Build React + Vite PWA & native OTA bundles
FROM node:22-slim AS frontend-builder
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build && npm run build:ota

# Stage 2: Runtime with Python (Django + Gunicorn) and Node.js (scraper runner)
FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

RUN apt-get update && apt-get install -y --no-install-recommends \
      nodejs \
      npm \
      git \
      curl \
      ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY backend/requirements.txt /app/backend/requirements.txt
RUN pip install --no-cache-dir -r /app/backend/requirements.txt

COPY backend/node_runner/package*.json /app/backend/node_runner/
RUN npm ci --omit=dev --prefix /app/backend/node_runner

COPY backend /app/backend
COPY --from=frontend-builder /app/frontend/dist /app/frontend/dist
COPY --from=frontend-builder /app/frontend/dist-native /app/frontend/dist-native
RUN python -c "from datetime import datetime, timezone; import hashlib, json, pathlib, shutil, zipfile; src=pathlib.Path('/app/frontend/dist-native'); out=pathlib.Path('/app/backend/ota_bundles'); out.mkdir(parents=True, exist_ok=True); zp=out/'dist-native.zip'; zf=zipfile.ZipFile(zp, 'w', zipfile.ZIP_DEFLATED); [zf.write(p, p.relative_to(src).as_posix()) for p in sorted(src.rglob('*')) if p.is_file()]; zf.close(); sha=hashlib.sha256(zp.read_bytes()).hexdigest(); (out/'manifest.json').write_text(json.dumps({'version': sha[:12], 'sha256': sha, 'built_at': datetime.now(timezone.utc).isoformat()}), encoding='utf-8'); shutil.rmtree(src, ignore_errors=True)"

COPY docker-entrypoint.sh /app/docker-entrypoint.sh
RUN chmod +x /app/docker-entrypoint.sh

EXPOSE 8000
ENTRYPOINT ["/app/docker-entrypoint.sh"]
