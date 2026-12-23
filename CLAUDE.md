# Правила кода GameCrate

Обзор процессов и карта папок — `docs/architecture.md`. Здесь только договорённости, которых
не видно из кода с первого взгляда.

## Границы пакетов

Зависимости между пакетами идут только так (`@cg/*` в `package.json`):

- `apps/web` → `@cg/rpc`, `@cg/brands`
- `apps/api` → `@cg/rpc`, `@cg/db`, `@cg/brands`
- `apps/orchestrator` → `@cg/db`, `@cg/rpc`
- `apps/agent` → `@cg/rpc` (в базу не ходит: всё через оркестратор)
- `apps/app` → `@cg/api`, `@cg/orchestrator`, `@cg/agent`: точка входа образа `cg-app`, своей
  логики серверов в ней нет
- `packages/db` → `@cg/rpc`; `packages/rpc` и `packages/brands` ни от кого не зависят
- `apps/desktop` (Tauri) от пакетов не зависит

Импорт только из корня пакета: `from "@cg/rpc"`, `from "@cg/db"`, в тестах `from "@cg/db/test"`.
Исключение — файлы схемы `packages/db/src/schema/` берут списки строк из `@cg/rpc/literals`:
drizzle-kit грузит их без резолва TS-пакетов монорепы. `apps/app` берёт только входы ролей и
разовых команд из `exports` серверных пакетов (`@cg/api/main`, `@cg/api/own-games-cli`, …).
Публичные имена `@cg/rpc` и `@cg/db` — общий контракт процессов: переименование ломает соседей.
Контракт SPA ↔ api — `AppRpcs`, протокол агента — `AgentRpcs` (в `AppRpcs` не входит).

## Структура по фичам

Код фичи лежит в одной папке, общее — рядом.

- **web**: фичи в `apps/web/src/features/<фича>/`, общее в `apps/web/src/shared/`
  (`ui`, `shell`, `brand`, `lib`, `rpc`), маршруты в `apps/web/src/routes/`. Чужую фичу берут
  только через её `index.ts` или `rpc.ts`; `shared/` фичи не импортирует. Правила и слои —
  `apps/web/src/features/README.md`, проверяет `apps/web/test/features/importRules.test.ts`.
- **orchestrator**: папки фич в `apps/orchestrator/src/`, общее (`config.ts`, `lifecycle.ts`,
  `Sealed.ts`, `logFailure.ts`, `s3.ts`) — в корне `src/`, сборка слоёв — `main.ts` и `http.ts`. Слои
  (папка → кого импортирует):
  - `agents`, `steamLogin`, `epic`, `logs` → корень
  - `sessions` → корень, `agents`
  - `installs` → корень, `agents`, `epic`, `steamLogin`, `sessions`
  - `cloud` → корень, `agents`, `sessions`
  - `ownGames` → корень, `agents`
  - `profiles` → корень, `agents`
  - `scheduler` → `agents`, `cloud`, `epic`, `installs`, `sessions`, `steamLogin`

  Обратных рёбер нет; исключение — `import type` из `cloud/Selectel` в `config.ts`.

- **api**: папки фич в `apps/api/src/`, общее (`config.ts`, `http.ts`, `dbErrors.ts`,
  `bodyLimit.ts`) — в корне. Фичи api импортируют отдельные модули друг друга, среди них есть
  циклы (`auth` ↔ `share` ↔ `session`, `admin` ↔ `session`, `auth` ↔ `brand`) — это не образец,
  новых не добавляем. Входные файлы из одних реэкспортов есть у двух фич: `session/SessionRepo.ts`
  и `share/ShareRepo.ts`; у остальных фич api их нет.
- **app**: разбор аргументов `cg-app` (`command.ts`) и healthcheck. Новая команда образа, в том
  числе разовая для `docker exec`, — здесь: `bun` и исходников в образе нет.
- **agent**: подсистемы в `apps/agent/src/{installer,supervisor,profile,steam,logs,egs,ownGames}/`,
  сервисы верхнего уровня (`SessionSupervisor.ts`, `Installer.ts`, `OrchestratorLink.ts`, …) — в
  корне `src/`.

## Стиль Effect

- Effect 4 (`effect@4.2.1`). Сервис — `class X extends Context.Service<X, Shape>()("@cg/<пакет>/X")`
  со `static readonly layer = Layer.effect(X, …)`; `Context.Tag` и `Effect.Service` не используем.
  Значение, которое подменяют только тесты, — `Context.Reference` с `defaultValue`
  (`StreamUpstream` в `apps/api/src/session/streamProxy.ts`).
- Репозитории БД — модули функций, которые требуют `Db` (`Effect.Effect<A, never, Db>`), их
  обычно импортируют как пространство имён: `import * as SessionRepo from "./SessionRepo"`.
- Ошибки контрактов и ответов — `Schema.TaggedError` (сериализуются по RPC). Внутренние ошибки,
  которые не выходят за процесс, могут быть `Data.TaggedError`.
- Ошибки БД — дефекты: запросы заканчиваются `Effect.orDie`, в канал ошибок они не попадают.
  Ожидаемый исход возвращают значением (`"NotOwned"`, `"duplicate"`, `undefined`); гонку
  check-then-act различают по нарушенному ограничению (`violatedConstraint` из
  `apps/api/src/dbErrors.ts`), остальное — `Effect.die`.
- Без `any`, без `@ts-ignore` (линт считает это ошибкой).

## Комментарии

- Пишем только неочевидное «почему», коротко (1–3 строки) и в настоящем времени: ловушку,
  инвариант, порядок, который нельзя менять, особенность внешней системы (Steam, Proton, Selkies,
  Docker, Postgres, Bun, Effect), причину отказа от очевидного решения, соображение безопасности.
- Не пишем: пересказ кода, историю («раньше», «после фикса»), номера задач, даты спек, ссылки на
  планы и ревью, закомментированный код, заголовки-разделители.
- У экспортов `packages/rpc` допустима одна строка описания, если имя не говорит само.
- Язык комментариев — русский. Директивы (`@ts-expect-error`, `/// <reference`, shebang) — не
  комментарии, их не трогаем.

## Тесты

- `test/` пакета повторяет раскладку папок `src/`: тесты `src/installs/` — в `test/installs/`.
  Несколько сценариев одного файла — `<файл>.<сценарий>.test.ts` (`auth.emailOtp.test.ts`).
- Тестовая база — слой `DbTest` из `@cg/db/test`: временная база `cg_test_*` копируется из
  мигрированного шаблона и удаляется после теста (`packages/db/test/testDb.ts`,
  `packages/db/test/template.ts`). Свою базу и миграции в тестах не поднимаем; исключение —
  тесты самих миграций в `packages/db` (`DbTestUnmigrated`).
- Пакеты с базой (`apps/api`, `apps/orchestrator`, `packages/db`) запускают тесты через скрипт:
  `cd apps/api && bun run test -- --timeout=30000` (скрипт передаёт `--env-file=../../.env`).
- Тесты web — из `apps/web` (`bun run test`): там `bunfig.toml` с happy-dom и `test/setup.ts`.
  Тестам агента нужен `python3` (скрипт `images/session/cg-egs-meta`).

## Зависимости и база

- Версии зависимостей точные, без `^` и `~` (`exact = true` в `bunfig.toml`). Патчи пакетов, если
  нужны, — `patches/` и `patchedDependencies` в корневом `package.json` (и `COPY patches/` в
  `deploy/Dockerfile` до `bun install`).
- Схема — `packages/db/src/schema/`. Миграции только генерирует drizzle-kit:
  `cd packages/db && bunx drizzle-kit generate`. Готовые файлы в `packages/db/migrations/` руками
  не правим и не удаляем; линт и формат их пропускают. Применяет миграции `runMigrations`
  при старте api и оркестратора.
- Кто какие колонки `sessions` и `install_jobs` пишет — `docs/architecture/state-writers.md`.

## Секреты

- `.env` и `.env.*` в git не попадают (кроме шаблона `.env.example`); агенты их не открывают и
  не печатают. Секреты прода живут на серверах, не в репозитории и не в образе.
- В логах и аргументах команд секретов нет; в Effect чувствительные значения — `Redacted`.

## Проверки и коммиты

```sh
bun run check                                   # типы всех пакетов
bun run lint                                    # проверяется в CI
bun run fmt:check                               # проверяется в CI; чинит `bun run fmt`
cd <пакет> && bun run test -- --timeout=30000   # тесты затронутых пакетов
bun test deploy/test                            # если менялись скрипты деплоя
```

CI (`.gitlab-ci.yml`) гоняет `check`, линт, тесты и формат; эталон формата — Bun 1.5.0 из джобы
`format`, `bun run fmt` повторяют до чистого `fmt:check`. Версия Bun одна: `packageManager`, образы
CI, `deploy/Dockerfile` и `desktop.yml` меняют вместе.

Серверы в проде — не исходники, а `cg-app`, собранный `bun compile` (`bun run compile`). Файл
репозитория, который код читает на ходу через `import.meta.url`, попадает в образ, только если он
есть среди `--asset` этого скрипта; дочерним процессам зашитые файлы не видны.

Коммиты — на русском, `тип(область): что сделано`: `fix(api): …`, `chore(ci): …`, `docs: …`.
