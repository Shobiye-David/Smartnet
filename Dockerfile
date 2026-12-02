# SmartNet as ONE service: the website, the login/API, the simulator and the ML model in one Python process.
# Build context is the repository root (leave "Root Directory" empty on Render).

# ---- 1. build the website --------------------------------------------------------------
FROM node:24-alpine AS web
WORKDIR /web
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# ---- 2. the service --------------------------------------------------------------------
FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
WORKDIR /app
COPY engine/requirements-deploy.txt ./
RUN pip install --no-cache-dir -r requirements-deploy.txt
COPY engine/simulator ./simulator
COPY engine/service ./service
COPY engine/server ./server
COPY engine/models ./models
COPY engine/data/traces ./data/traces
COPY --from=web /web/dist ./static
ENV STATIC_DIR=/app/static
EXPOSE 10000
# Render sets PORT. One worker on purpose: the live simulations live in this process's memory.
CMD ["sh", "-c", "exec uvicorn server.main:app --host 0.0.0.0 --port ${PORT:-10000} --workers 1 --no-access-log --proxy-headers --forwarded-allow-ips='*'"]
