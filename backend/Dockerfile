# Pinned by digest, so a build tomorrow uses what was tested today.
FROM python:3.13-slim@sha256:8ecf205d1da0963036b80808e1d91b2a92c6eb305ecf9e663b5b4934e33d0f1f

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app

COPY requirements.txt .
# Each file must match the hash written down for it.
RUN pip install --require-hashes -r requirements.txt

COPY app ./app

# Run unprivileged; scenarios, jobs and elevation rasters go to /app/data,
# which docker-compose mounts as a volume.
RUN useradd --create-home --uid 1000 planner && mkdir -p /app/data && chown planner /app/data
USER planner

EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health')" || exit 1

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
