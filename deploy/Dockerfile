# Один образ на api, оркестратор и агента (разный `command`). Копия репозитория нужна и
# оркестратору: он отдаёт из неё deploy/worker/install.sh и другие файлы установки воркера.
# Собирается из корня репозитория: docker build -f deploy/Dockerfile .
FROM oven/bun:1.5.0

WORKDIR /app

# Агент распаковывает пакеты «Из ящика» (.tar.zst и .zip); tar с gzip в образе уже есть.
RUN apt-get update \
    && apt-get install -y --no-install-recommends zstd unzip \
    && rm -rf /var/lib/apt/lists/*

# Манифесты отдельным слоем — кэш `bun install` не сбрасывается от правок исходников.
COPY package.json bun.lock bunfig.toml ./
COPY apps/agent/package.json apps/agent/package.json
COPY apps/api/package.json apps/api/package.json
COPY apps/orchestrator/package.json apps/orchestrator/package.json
COPY apps/web/package.json apps/web/package.json
COPY packages/brands/package.json packages/brands/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/rpc/package.json packages/rpc/package.json

RUN bun install --frozen-lockfile

COPY . .

RUN bun run build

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

CMD ["bun", "apps/api/src/main.ts"]
