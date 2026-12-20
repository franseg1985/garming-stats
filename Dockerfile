# ── Stage 1: build frontend ─────────────────────────────────────────────
FROM node:22-alpine AS web
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# ── Stage 2: runtime (Python: static server + sync API) ────────────────
FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    HOME=/app/home \
    PORT=8081

WORKDIR /app
COPY fetch/requirements.txt fetch/requirements.txt
RUN pip install --no-cache-dir -r fetch/requirements.txt

COPY fetch/*.py fetch/
COPY server/ server/
COPY --from=web /app/dist dist/
COPY --chmod=755 docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

# Starts as root only to fix volume ownership, then drops to PUID:PGID
RUN useradd --uid 1000 --create-home --home-dir /app/home app \
 && mkdir -p public/data

EXPOSE 8081
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD python -c "import urllib.request,os; urllib.request.urlopen(f'http://127.0.0.1:{os.environ[\"PORT\"]}/login', timeout=3)"

ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["python", "server/server.py"]
