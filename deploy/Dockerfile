# Один образ на api, оркестратор и агента: исполняемый файл `cg-app`, роль — первый аргумент
# (`command` в compose). Собирается из корня репозитория: docker build -f deploy/Dockerfile .
FROM oven/bun:1.5.0 AS build

WORKDIR /app

# Манифесты отдельным слоем — кэш `bun install` не сбрасывается от правок исходников.
COPY package.json bun.lock bunfig.toml ./
COPY apps/agent/package.json apps/agent/package.json
COPY apps/api/package.json apps/api/package.json
COPY apps/app/package.json apps/app/package.json
COPY apps/orchestrator/package.json apps/orchestrator/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/brands/package.json packages/brands/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/rpc/package.json packages/rpc/package.json

RUN bun install --frozen-lockfile

COPY . .

# Файлы репозитория, которые процессы читают на ходу (миграции, `games/`, файлы установки
# игрового сервера), зашиты в `cg-app` — список в скрипте `compile`.
RUN bun run build && bun run compile

# Не distroless: агент запускает tar, unzip, zstd, cp, mv, rm и mkdir, а nvidia-smi ему
# подкладывает NVIDIA Container Toolkit.
FROM debian:12-slim

# Агент распаковывает пакеты «Из ящика» (.tar.zst и .zip); tar с gzip в образе уже есть.
RUN apt-get update \
    && apt-get install -y --no-install-recommends zstd unzip \
    && rm -rf /var/lib/apt/lists/* \
    # uid 1000 — под ним compose.worker.yaml запускает агента.
    && useradd --uid 1000 --user-group --create-home cg

WORKDIR /app

COPY --from=build /app/dist/cg-app /usr/local/bin/cg-app
COPY --from=build /app/apps/web/dist /app/apps/web/dist

# Compose-файлы на серверах обновляют отдельно от образа: прежние `bun apps/…/main.ts` и
# healthcheck `bun -e …` разбирает сам cg-app (apps/app/src/command.ts).
RUN ln -s cg-app /usr/local/bin/bun

# Оркестратор раздаёт этот бинарник облачным серверам: в GPU-образе Selectel плагина
# compose нет, а download.docker.com оттуда недоступен.
COPY --from=docker/compose-bin:v5.7.2 /docker-compose /opt/cg-bin/docker-compose

# CI передаёт коммит и тег; как ENV они видны в «Версиях» админки без переменных в compose.
ARG CG_COMMIT=unknown
ARG CG_VERSION=dev

ENV PORT=3000 \
    WEB_DIST_DIR=/app/apps/web/dist \
    CG_COMMIT=${CG_COMMIT} \
    CG_VERSION=${CG_VERSION}

EXPOSE 3000

CMD ["cg-app", "api"]
