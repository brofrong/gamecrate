# GameCrate

Облачный гейминг: игрок запускает игру из своей библиотеки Steam или Epic Games Store (или
свою сборку из «ящика») в браузере или десктоп-приложении, игра идёт в контейнере на сервере с
GPU, картинка приходит стримом Selkies. Одна база и один аккаунт обслуживают несколько витрин
(GameCrate и партнёрские, витрина выбирается по домену).

## Состав

Монорепозиторий на Bun workspaces и Turbo, TypeScript strict, Effect 4.

| Путь                | Что это                                                                         |
| ------------------- | ------------------------------------------------------------------------------- |
| `apps/web`          | SPA: React 19, TanStack Router, Tailwind                                        |
| `apps/api`          | HTTP-сервер для SPA: RPC по WebSocket `/rpc`, вход (Better Auth), прокси стрима |
| `apps/orchestrator` | очередь и размещение сессий, установки игр, автомасштаб, связь с агентами       |
| `apps/agent`        | агент игрового сервера: контейнеры сессий и установок через Docker API          |
| `apps/app`          | точка входа образа `cg-app`: роль или команда — первый аргумент                 |
| `apps/desktop`      | десктоп-оболочка Tauri 2 вокруг сайта                                           |
| `packages/rpc`      | контракты RPC: SPA ↔ api и агент ↔ оркестратор                                  |
| `packages/db`       | схема drizzle, миграции, общие запросы, тестовая база                           |
| `packages/brands`   | список витрин, общий для api и web                                              |
| `images/session`    | образ контейнера сессии (Selkies, labwc, Steam)                                 |
| `deploy`            | Dockerfile приложения, compose-файлы серверов, скрипты                          |
| `games`             | свои игры вне Steam                                                             |

Как это работает вместе — `docs/architecture.md`.

## Локальный запуск

```sh
docker compose -f deploy/compose.dev.yaml up -d   # Postgres на 127.0.0.1:5442
cp .env.example .env                              # и заполнить
bun install
bun run dev                                       # api, оркестратор, агент и web (без десктопа)
```

Dev-сервер SPA (`apps/web/dev.ts`) слушает `WEB_PORT` (по умолчанию 5173) и проксирует `/api/*`,
`/rpc` и `/stream/*` на api. Для запуска игр нужен агент на машине с Docker и NVIDIA GPU;
его переменные окружения описаны в `apps/agent/src/config.ts`.

## Команды

| Команда                                           | Что делает                                                                       |
| ------------------------------------------------- | -------------------------------------------------------------------------------- |
| `bun run check`                                   | проверка типов всех пакетов (`bun check` через Turbo)                            |
| `bun run lint`                                    | `bun lint` по `apps`, `packages`, `deploy/test` (его же запускает CI)            |
| `bunx turbo run lint`                             | тот же линт по пакетам через Turbo (без `deploy/test`)                           |
| `bun run compile`                                 | исполняемый файл `dist/cg-app` под текущую платформу (в образе — под Linux)      |
| `bun run fmt` / `bun run fmt:check`               | формат `bun fmt` / проверка формата (её же запускает CI)                         |
| `bun run test --concurrency=1 -- --timeout=30000` | тесты всех пакетов, как в CI                                                     |
| `bun test deploy/test`                            | тесты скриптов деплоя                                                            |
| `cd apps/api && bun run test`                     | тесты одного пакета                                                              |

Тесты `apps/api`, `apps/orchestrator` и `packages/db` ходят в Postgres из `TEST_DATABASE_URL`;
скрипт пакета передаёт им `--env-file=../../.env`.

## Документация

- `CLAUDE.md` — правила кода для людей и агентов.
- `docs/architecture.md` — процессы, путь запуска сессии и установки игры, карта папок.
- `deploy/README.md` — серверы, образы, релизы и прод.
- `images/session/README.md` — образ сессии.
- `apps/desktop/README.md` — десктоп-приложение.
