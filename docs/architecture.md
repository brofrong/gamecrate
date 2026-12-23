# Архитектура GameCrate

Правила кода — `CLAUDE.md`, серверы и релизы — `deploy/README.md`, образ сессии —
`images/session/README.md`. Кто какие колонки `sessions`, `install_jobs` и таблиц пакетов
«Из ящика» пишет — `docs/architecture/state-writers.md`.

## Процессы

На главном сервере (без GPU) работают api, оркестратор, Postgres и S3-хранилище RustFS (бакеты
профилей `cg-profiles`, десктоп-сборок `cg-desktop`, пакетов и картинок игр «Из ящика»
`cg-own-games`); на каждом игровом сервере с GPU — только агент. Все серверные процессы — Bun +
Effect; в проде это один исполняемый файл `cg-app` (`apps/app`, `bun compile`) с ролью в первом
аргументе, в разработке — `src/main.ts` пакета.

- **`apps/web`** — SPA: витрина, вход, библиотека, запуск, плеер, админка. Говорит только с
  api: RPC по WebSocket `/rpc`, Better Auth `/api/auth/*`, стрим `/stream/<id>/`. В разработке
  её отдаёт `apps/web/dev.ts`, в проде — api из `apps/web/dist`, результата `bun run build`
  (`apps/api/src/brand/route.ts`).
- **`apps/api`** — порт `PORT` (3000): обработчики `AppRpcs`, вход, прокси стрима, SPA с
  витриной по домену. Пишет в Postgres: создаёт сессии в `queued`, слушает их изменения через
  `LISTEN session_changed`. Стрим проксирует в relay оркестратора. Принимает архивы и картинки
  игр «Из ящика» из админки в бакет пакетов и отдаёт картинки (`/own-games/*`).
- **`apps/orchestrator`** — порт `ORCHESTRATOR_PORT` (3001): WebSocket `/agent` для агентов
  (`AgentRpcs`), тоннели `/agent/tunnel/<id>`, обмен кода подключения на токен сервера
  `/agent/enroll`, файлы установки сервера. Порт `RELAY_PORT` (3002): relay стрима для api.
  Внутри — планировщик очереди, диспетчер установок, автомат сессий, автомасштаб Selectel,
  Epic, вход Steam, приём логов, раскладка пакетов игр «Из ящика» по серверам.
- **`apps/agent`** — исходящее соединение с оркестратором и Docker API хоста: контейнеры
  сессий `cg-session-<id>` из образа `images/session`, установки игр (роль `gamestore`),
  копии пакетов «Из ящика» (качает по ссылке из S3 и распаковывает), профили в S3, тоннели до
  Selkies.
- **`apps/desktop`** — оболочка Tauri 2 без своего фронтенда: окно открывает сайт
  (`apps/desktop/README.md`).

Агент в базу не ходит: всё, что он знает о сессиях и установках, приходит командами
оркестратора (`AgentCommand` в `packages/rpc/src/agent.ts`), а обратно идут отчёты
(`AgentReport` там же).

## Запуск сессии: от клика до контейнера

1. Страница `/launch/$appId` (`apps/web/src/routes/launch.$appId.tsx`) вызывает `session.start`
   (`startSessionAtom` в `apps/web/src/features/session/rpc.ts`) и при успехе уходит на
   `/session/$id`.
2. api: `apps/api/src/session/rpc.ts` → `startSession` в
   `apps/api/src/session/SessionCommands.ts`. Проверки по порядку: блокировка, уже идущая сессия
   (её и возвращают), доступность EGS, владение игрой, минуты, есть ли подходящий сервер. Затем
   вставка строки `sessions` в состоянии `queued` с `queuePriority` тарифа. Дальше SPA следит за
   сессией через `session.watch`: триггер БД шлёт `session_changed`, api раздаёт его подписчикам
   (`apps/api/src/session/SessionEvents.ts`).
3. Оркестратор: планировщик раз в 2 с (`SCHEDULER_INTERVAL` в
   `apps/orchestrator/src/sessions/queueConditions.ts`) вызывает `tick` из
   `apps/orchestrator/src/scheduler/Scheduler.ts`. `placeOne` берёт голову очереди
   (`FOR UPDATE SKIP LOCKED`), выбирает подключённый агент с ролью `worker` и свободный слот.
   На серверах с игрой свободного слота нет — сессия ждёт в очереди или уходит в установку и
   становится `installing` (см. следующий раздел). Иначе сессия становится `starting`, и
   после коммита `AgentHub.send` (`apps/orchestrator/src/agents/AgentHub.ts`) отправляет агенту
   `StartSession`: слот и UDP-порт, профиль, посеянный вход Steam или код обмена Epic, размер
   экрана, потолок битрейта тарифа.
4. Агент: `OrchestratorLink` (`apps/agent/src/OrchestratorLink.ts`) передаёт команду
   `SessionSupervisor` (`apps/agent/src/SessionSupervisor.ts`), запуск — в
   `apps/agent/src/supervisor/launch.ts`: overlay-тома дома Steam (`apps/agent/src/Overlay.ts`),
   профиль игрока из S3 или локальной копии (`apps/agent/src/profile/`), спецификация контейнера
   (`apps/agent/src/supervisor/specs.ts`), `docker.create` и `docker.start` через
   `apps/agent/src/DockerClient.ts`. Контейнер стартует, пока профиль ещё скачивается: Steam и игра
   ждут в нём файл-ворота (`apps/agent/src/supervisor/homeGate.ts`). Этапы запуска уходят отчётами `SessionStage`, готовность
   стрима — `StreamReady`.
5. Оркестратор: `SessionRunner` (`apps/orchestrator/src/sessions/SessionRunner.ts`) превращает
   отчёты агента и таймеры в события автомата `decide` (`apps/orchestrator/src/lifecycle.ts`) и
   пишет решения в БД (`apps/orchestrator/src/sessions/SessionRepo.ts`).
6. Стрим: плеер открывает iframe `/stream/<id>/`
   (`apps/web/src/features/session/Player.tsx`) → прокси api
   (`apps/api/src/session/streamProxy.ts`) → relay оркестратора
   (`apps/orchestrator/src/agents/relay.ts`) → канал тоннеля
   (`apps/orchestrator/src/agents/Tunnels.ts`) → агент (`apps/agent/src/TunnelClient.ts`) →
   Selkies в `cg-session-<id>:8080`. Видео WebRTC идёт напрямую на UDP-порт сессии на игровом
   сервере.
7. Меню игры «Окна»: `session.windows`/`session.focusWindow` → api
   (`apps/api/src/session/SessionWindows.ts`) → `/windows/<id>` на том же relay
   (`apps/orchestrator/src/agents/windows.ts`) → команда `SessionWindows` агенту
   (`apps/agent/src/supervisor/windows.ts`) → скрипт образа `cg-session-windows`. Список в БД не
   пишется.

## Установка игры

Задачу установки ставит только планировщик, когда на годных серверах с игрой нет свободного
слота (все условия — в комментариях `placeOne` в `apps/orchestrator/src/scheduler/Scheduler.ts`):

- есть свободный годный сервер с ролью `gamestore` без этой игры — новая копия ставится на него,
  его слот резервируется за сессией;
- игры нет ни на одном годном сервере, свободных нет и облако не может вырасти — установка без
  резерва на занятый `gamestore`-сервер; если игра где-то стоит, сессия просто ждёт слот;
- у игры Epic на годном сервере устаревшая копия — она обновляется (`startEgsUpdate`).

Админка может задачу только отменить (`apps/api/src/admin/installs.ts` ставит отметку отмены).

1. `startInstall` в `apps/orchestrator/src/scheduler/Scheduler.ts` присоединяет сессию к уже
   идущей задаче этой игры или создаёт новую строку `install_jobs` на сервере с ролью
   `gamestore` (`apps/orchestrator/src/installs/InstallRepo.ts`).
2. Диспетчер установок раз в 2 с (`apps/orchestrator/src/installs/InstallDispatcher.ts`) выдаёт
   задачи агентам их серверов командой `InstallGame` (для Epic — с кодом обмена), отменяет
   брошенные и валит потерянные.
3. Агент: `apps/agent/src/Installer.ts` (одна установка за раз) → общий конвейер
   `apps/agent/src/installer/pipeline.ts` → Steam (`apps/agent/src/installer/steam.ts`: контейнер
   с `CG_MODE=install`, `steam -silent` ставит игру в upper-слой общей библиотеки) или Epic
   (`apps/agent/src/installer/egs.ts`, Legendary). Ход установки уходит отчётами
   `InstallStage`/`InstallProgress`, итог — `InstallFinished` или `InstallFailed`. Если Steam
   застрял на одном медленном сервере загрузки, `apps/agent/src/installer/slowServer.ts` закрывает
   этот сервер правилом nftables внутри сети контейнера установки, и Steam переходит на другие.
4. `InstallRepo.finish`: игра записывается в библиотеку сервера (`gamestore_apps`), задача —
   `done`, ждавшие её сессии снова `queued`, и планировщик размещает их как в шаге 3 запуска.

## Ачивки

Правила 133 ачивок — чистые функции от `Facts` в `apps/api/src/achievements/catalog/`; список id и
порядок — `achievementIds` в `packages/rpc/src/literals.ts`, рисунки —
`apps/web/src/features/achievements/art/`. Все начинают с нуля: игра до `achievementsStartedAt`
(`settings`) не считается.

1. `AchievementSweep.ts` раз в минуту берёт играющих и доигравших с прошлой проверки, собирает
   факты, которых в базе нет (гости онлайн, топ «В тренде», достижения Steam), и вызывает
   `Achievements.check`. Библиотеку Steam до запуска он смотрит раз в 10 с: через несколько минут
   Steam досчитает в неё эту сессию.
2. `Achievements.check` грузит факты (`FactsRepo.ts`), проверяет правила и записывает новые.
3. Сайт держит поток `achievements.watchUnopened`: точка в меню и плашка во время игры. Название
   секретной или запечатанной ачивки клиент узнаёт только из `achievements.open`.

Часть фактов сообщает сам сайт (`PlayerFacts.ts`), проверить их честность нельзя:

- `achievements.playing` — с чего играют: через минуту видимой игры и при первом нажатии на настоящем
  геймпаде. Устройство — случайный номер в `localStorage`. Принимаем только от владельца идущей сессии.
- `achievements.done` — пасхалки сайта, картинка месяца, пройденное обучение. Отвечает, сколько
  ачивок добавилось: по ответу сайт показывает плашку «Новая ачивка».
- `achievements.wanted` — нажал цену игры из «В тренде».

Друзей узнаём по cookie гостя (`share/guestCookie.ts`, полгода): `session_guests.friend_key` одинаков у
одного человека в разных сессиях, при регистрации по той же cookie находим, кто его привёл
(`creditInviter`). Редкость достижений и метку «хоррор» отдают открытые адреса Steam
(`steam/SteamOpenData.ts`, кэш на сутки); молчащий Steam остальным ачивкам не мешает.

## Игры «Из ящика»

Свои сборки вне Steam и Epic ведёт админка («Игры» → «Свои сборки»).

1. Архив готовой сборки браузер шлёт частями по 64 МиБ (`PUT /api/admin/own-games/uploads/…`,
   `apps/api/src/ownGames/uploadRoute.ts`), api пишет их в multipart-загрузку бакета
   `cg-own-games` (`PackageStore.ts`, `uploads.ts`). Собранный архив `PackageVerifier.ts` читает
   один раз (SHA-256, размер), версия становится `ready` и текущей. Брошенные загрузки старше суток
   он же отменяет. Пакеты, собранные из исходников с ROM игрока (SoH), выкладывает
   `deploy/add-game.sh` командой `cg-app own-games add-version` в контейнере api
   (`apps/api/src/ownGames/cli.ts`).
2. Оркестратор (`apps/orchestrator/src/ownGames/OwnGamePlacer.ts`) раскладывает текущую версию
   по местам — серверам `gamestore` и общей библиотеке облака: заводит копию `placing` и шлёт
   агенту `PlaceOwnGame` со ссылкой на объект (`PackageLinks.ts`). Старые версии и копии
   удалённой игры убирает командой `RemoveOwnGame`.
3. Агент (`apps/agent/src/ownGames/`) качает архив, распаковывает его рядом и атомарно
   переименовывает в `<slug>/<version>`; отвечает `OwnGamePlaced`/`OwnGamePlaceFailed`, при
   нехватке места — `OwnGameNeedsSpace`. В сессии пакет смонтирован только для чтения в
   `/opt/cg-game`.

## Контракты и база

- `packages/rpc/src/` — контракты RPC на Effect Schema. `AppRpcs` (SPA ↔ api) собирается в
  `packages/rpc/src/index.ts` из групп по фичам (`session.ts`, `library.ts`, `share.ts`,
  `admin/` …). `AgentRpcs`, команды и отчёты агента — `packages/rpc/src/agent.ts`, протокол
  тоннеля стрима — `packages/rpc/src/tunnel.ts`. Общий рантайм для клиентов и серверов —
  `packages/rpc/src/runtime/`.
- `packages/db/src/schema/` — схема drizzle по областям (`auth.ts`, `sessions.ts`,
  `gamestore.ts`, `library.ts`, `tariffs.ts`, `egs.ts`, `logs.ts`, `ownGamePackages.ts` …). Миграции —
  `packages/db/migrations/` (генерирует drizzle-kit по `packages/db/drizzle.config.ts`),
  применяет `runMigrations` (`packages/db/src/migrate.ts`) при старте api и оркестратора.
- Запросы, общие для api и оркестратора, лежат в `packages/db/src/` (`conditions.ts`,
  `placement.ts`, `tariffs.ts`, `cloudGate.ts` …), тестовая база — `packages/db/test/testDb.ts`.

## Карта папок

### `apps/web/src`

- `features/` — `account`, `achievements`, `admin`, `auth`, `download`, `guest`, `landing`, `library`,
  `plans`, `session`, `share`. Что в какой фиче и правила импортов —
  `apps/web/src/features/README.md`.
- `shared/` — `ui/` (примитивы), `shell/` (оболочка `/app`), `brand/` (логотип, слоты витрин),
  `lib/` (хуки и функции), `rpc/` (клиент RPC и общие ключи реактивности).
- `routes/` — маршруты TanStack Router, собирают страницы из фич.
- `brands/` — файлы партнёрских витрин, `assets/` — картинки.

### `apps/api/src`

- `account/`, `achievements/` (правила, выдача и фоновый проход ачивок), `antiCheat/` (список игр, чей античит не пускает с Linux: раз в сутки из
  AreWeAntiCheatYet), `auth/` (Better Auth, провайдеры входа), `brand/` (витрина по домену, SPA),
  `download/` (релизы десктопа), `epic/`, `feedback/` (опрос после сессии, баг-репорты, скриншоты
  для админки), `library/` (библиотека, свои игры, Epic, облачная
  доступность, «В тренде»: топ GameCrate из сессий и списки Steam, которые раз в час собирает в
  память `SteamCharts.ts`), `mail/`, `profile/` (входы на устройствах, код подтверждения и
  удаление аккаунта), `session/` (команды, представления, события, прокси стрима),
  `share/` (ссылка на сессию, гости), `steam/` (клиенты Steam API, Store, списков магазина, ProtonDB),
  `steamLogin/`, `streamSettings/`, `time/` (сводка месяца и достижения
  Steam за месяц), `admin/` (обработчики всех вкладок админки),
  `ownGames/` (игры «Из ящика»: загрузка архивов и картинок в S3, проверка пакетов, CLI выкладки
  версии, перенос SoH из `games/`).
- Корень: `main.ts`, `http.ts` (маршруты и RPC), `config.ts`, `dbErrors.ts`, `bodyLimit.ts`.
- Фичи api местами импортируют модули друг друга напрямую, включая циклы; правило для нового
  кода — в `CLAUDE.md`.

### `apps/orchestrator/src`

- `agents/` — хаб соединений агентов, авторизация серверов, тоннели и relay стрима.
- `sessions/` — репозиторий и ведение сессий, метрики, доступ к стриму, условия очереди.
- `scheduler/` — планировщик и снимок очереди.
- `installs/` — диспетчер, репозиторий задач установки, удаление игр; общая библиотека
  облачных серверов на NFS Selectel (`SharedLibrary.ts`: место, вытеснение, удаление и сверка
  версий; монтирование и подготовка — `deploy/README.md`, «Общая библиотека игр»).
- `cloud/` — автомасштаб облачных серверов Selectel.
- `epic/` — клиент Epic, токены, библиотека.
- `steamLogin/` — вход Steam по QR и посеянные входы.
- `logs/` — приём логов агентов, запись в БД, очистка.
- `ownGames/` — раскладка пакетов «Из ящика» по местам, ссылки на объекты S3, удаление версий.
- `profiles/` — профили удалённых аккаунтов: стирает объекты в S3 и рассылает агентам
  `ForgetProfile` (очередь — таблица `profile_deletions`).
- Корень: `main.ts`, `http.ts`, `config.ts`, `lifecycle.ts` (автомат сессии), `Sealed.ts`,
  `logFailure.ts`, `s3.ts`. Слои между папками — в `CLAUDE.md`.

### `apps/agent/src`

- Корень: сервисы верхнего уровня — `OrchestratorLink.ts`, `SessionSupervisor.ts`,
  `Installer.ts`, `WorkerMonitor.ts`, `TunnelClient.ts`, `DockerClient.ts`, `Overlay.ts`,
  `config.ts`, `RemoteConfig.ts`, `main.ts` и др. `SteamTools.ts` держит в `SCRATCH_DIR/.tools`
  свежие Proton, рантаймы Steam и общие redist (два слота, раскладка — `toolsSlots.ts`); то, что
  анонимный steamcmd не отдаёт, приносит установка игры (`installer/toolUpdates.ts`).
  `prefixCache.ts` — там же, в `.prefixes`, копии шаблонов префикса с медленного диска библиотеки.
- `supervisor/` — запуск, подхват, наблюдение и уборка контейнеров сессий.
- `installer/` — конвейер установки, Steam, Epic, диск, удаление, уборка установок прошлого запуска.
- `profile/` — профиль игрока: упаковка, шифрование, хранение в S3, зашифрованная копия
  последней версии в `SCRATCH_DIR/.profiles`; `ForgetProfile` стирает копию удалённого игрока.
- `steam/` — посев входа Steam, VDF, лог соединения.
- `egs/` — игры Epic на сервере.
- `ownGames/` — скачивание, распаковка и учёт копий пакетов «Из ящика».
- `logs/` — отправка логов в оркестратор.

### `apps/desktop`

`src-tauri/` — Rust (окно, трей, обновление, deep link), `offline/` — заглушка без сети,
`scripts/`, `test/`. Подробно — `apps/desktop/README.md`.

### Пакеты

- `packages/rpc/src` — контракты (см. выше); `admin/` — группы RPC админки.
- `packages/db/src` — `Db.ts` (сервис базы), `schema/`, `migrate.ts`, общие запросы.
- `packages/brands/src/index.ts` — список витрин и разбор доменов.

Тесты каждого пакета — в его `test/`, раскладка повторяет `src/`.
