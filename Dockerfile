FROM node:22-bookworm-slim AS frontend
WORKDIR /build
RUN npm install -g pnpm@10
COPY web/package.json web/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY web/ ./
RUN pnpm build

FROM python:3.13-slim
COPY --from=ghcr.io/astral-sh/uv:0.9.18 /uv /usr/local/bin/uv
WORKDIR /srv/api
COPY api/pyproject.toml api/uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY api/app ./app
COPY --from=frontend /build/dist /srv/web/dist
USER 65534
EXPOSE 8000
CMD [".venv/bin/uvicorn", "app.showcase:app", "--host", "0.0.0.0", "--port", "8000", "--no-access-log"]
