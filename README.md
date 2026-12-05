# PrimeStream

Django DRF + Node.js + React PWA streaming web application.

## Local Setup

1. Copy `.env.example` to `.env` and set `DJANGO_SECRET_KEY` and `TMDB_API_KEY`.
2. Ensure your local `nuvio-plugins/` directory is present in the project root (ignored by Git).
3. Install backend & frontend dependencies:
   ```bash
   pip install -r backend/requirements.txt
   npm install --prefix backend/node_runner
   npm install --prefix frontend
   ```
4. Migrate and run:
   ```bash
   python backend/manage.py migrate
   npm run build --prefix frontend
   python backend/manage.py runserver 127.0.0.1:8000
   ```

## Deploy on Render (Free Web Service)

1. Push this repository (without `.env` or `nuvio-plugins/`) to GitHub.
2. In Render, choose **New + -> Blueprint** (or **Web Service -> Docker**) and connect the repository.
3. In Render **Environment Variables**, set:
   - `TMDB_API_KEY`
   - `PROVIDER_REPO_URL` (or `PROVIDER_BUNDLE_URL`) pointing to your private/external provider bundle so providers are fetched at runtime without ever being committed to GitHub.
