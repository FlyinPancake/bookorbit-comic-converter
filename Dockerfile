FROM docker.io/oven/bun:1.4-slim AS web
WORKDIR /web
COPY web/package.json web/bun.lock ./
RUN bun install --frozen-lockfile
COPY web ./
RUN bun run check && bun run build

FROM docker.io/library/python:3.14-slim-trixie AS python
# KCC is installed from a git commit.
RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*
COPY --from=ghcr.io/astral-sh/uv:0.12 /uv /usr/local/bin/uv
ENV UV_LINK_MODE=copy UV_COMPILE_BYTECODE=1 UV_PYTHON_DOWNLOADS=never
WORKDIR /app
COPY pyproject.toml uv.lock README.md LICENSE ./
RUN uv sync --locked --no-dev --no-install-project
COPY src ./src
RUN uv sync --locked --no-dev

FROM docker.io/library/python:3.14-slim-trixie
# KCC opens comics with 7z. Debian ships its RAR support, which CBR files need, in non-free.
RUN sed -i 's/^Components: main$/Components: main non-free/' /etc/apt/sources.list.d/debian.sources \
    && apt-get update \
    && apt-get install -y --no-install-recommends 7zip 7zip-rar \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -o 65532 -g 65532 -m 700 /data
WORKDIR /app
# The app finds the UI relative to its source, so both keep their places in the repository.
COPY --from=python /app ./
COPY --from=web /web/dist ./web/dist
ENV PATH=/app/.venv/bin:$PATH PYTHONUNBUFFERED=1 HOME=/tmp HOST=0.0.0.0 PORT=8000 DATA_DIR=/data
# KCC already uses one process per CPU, so NumPy must not start a thread per CPU in each of them.
ENV OPENBLAS_NUM_THREADS=1
USER 65532:65532
VOLUME /data
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=6s --start-period=15s CMD ["python", "-c", "import os, urllib.request; urllib.request.urlopen(f'http://127.0.0.1:{os.environ[\"PORT\"]}/api/health', timeout=5)"]
CMD ["comic-converter"]
