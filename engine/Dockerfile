FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY simulator ./simulator
COPY service ./service
COPY ml ./ml
COPY models ./models
COPY data/traces ./data/traces
EXPOSE 8000
# Render sets PORT; locally it falls back to 8000.
CMD ["sh", "-c", "uvicorn service.app:app --host 0.0.0.0 --port ${PORT:-8000}"]
