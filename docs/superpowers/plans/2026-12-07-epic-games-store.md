# Epic Games Store вторым магазином — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** игрок привязывает Epic по коду с телефона, его EGS-игры появляются в `/app`, ставятся на
сервер одной копией через Legendary и запускаются в той же сессии (очередь, экран загрузки, стрим,
профиль), что Steam-игры; админ выключает EGS одним переключателем.

**Architecture:** вся работа с Epic от имени игроков — в оркестраторе (у него уже есть `SEED_KEY`):
новый каталог `apps/orchestrator/src/epic/` (HTTP-клиент, токены с замком на пользователя,
синхронизация библиотеки, цикл `EpicRunner`). API с Epic не говорит: как у QR-входа Steam, он пишет
намерения в БД (`epic_logins`, `epic_accounts.sync_requested_at`, `epic_revocations`), а оркестратор
их исполняет. EGS-игра — `appId` из своего диапазона, поэтому `games`/`userGames`/`sessions`/
`gamestore_apps`/`compatdata/<appId>` работают без новых ключей. На сервере: Legendary 0.21.1 и
GE-Proton11-17 — в образе `cg-session`; установщик — контейнер того же образа без GPU; игра лежит в
`<LIBRARY_DIR>/steamapps/egs/<appName>` и видна в сессии через уже существующий overlay
`steamapps`; запуск — существующая ветка `CG_GAME` в `cg-launch` со скриптом `cg-egs-launch`.

**Tech Stack:** Bun, Effect 4 (`effect/http` HttpClient, `Semaphore`, `Schedule`), drizzle + Postgres,
React (web), bash + python3 (скрипты образа), Legendary 0.21.1, GE-Proton11-17.

**Spec:** `docs/superpowers/specs/2026-12-07-epic-games-store-design.md` — читать вместе с планом.

## Global Constraints

- EGS-диапазон `appId`: `1_800_000_000`…`1_899_999_999` (ниже своих игр `1_900_000_000`), номера —
  из последовательности БД `egs_app_id_seq`, выдаются при первой встрече `appName` и не меняются.
- Refresh-токен Epic — только зашифрованным в `epic_accounts.sealed` (AES-256-GCM `SEED_KEY`, AAD
  `JSON.stringify([userId, accountId])`) на главном сервере. На игровые серверы уходят только коды
  обмена (`Schema.RedactedFromValue` в протоколе). Ни токенов, ни кодов — в логах, git, memory.
- Клиенты Epic: Switch `98f7e42c2e3a4f86a74eb43fbb41ed39:0a2449a2-001a-451e-afec-3e812901c4d7`
  (вход по коду), лаунчер `34a02cf8f4414e29b15921876da36f9a:daafbccc737745039dffe53d94fc76cf`
  (всё остальное). Хосты: `account-public-service-prod.ol.epicgames.com/account/api/oauth/…`,
  `launcher-public-service-prod06.ol.epicgames.com/launcher/api/public/assets/Windows?label=Live`,
  `catalog-public-service-prod06.ol.epicgames.com/catalog/api/shared/namespace/<ns>/bulk/items`.
- В Epic ходим только: вход по коду; синхронизация (после привязки, при `/app` если прошло > 6 ч,
  кнопкой не чаще раза в минуту); код обмена на каждую установку и запуск; закрытие сессий при
  отвязке. Никаких таймеров «для всех пользователей разом».
- Выключатель `settings["egs"] = { enabled }`, по умолчанию `false`. Выключен — ни одного запроса к
  Epic от имени игроков (вход, синхронизация, коды, отзыв ждут), EGS скрыт на сайте, запуск и
  установка отклоняются. Идущие сессии не прерываются (решение плана).
- Steam-путь не меняется: существующие тесты сессий, установки, планировщика, библиотеки проходят
  без правок своих ожиданий.
- Образ: `GE-Proton11-17` в `/opt/ge-proton`, `legendary` 0.21.1 в `/usr/local/bin/legendary`, обе
  загрузки — `ADD --checksum=sha256:…`. Контейнер с Legendary — `--shm-size 2g`.
- Решения плана там, где спека оставила выбор или предлагала иначе: код Epic — в оркестраторе;
  GE-Proton — в образе (а не на диске сервера); каталог игры не монтируется отдельно «только для
  чтения», а виден через overlay `steamapps` (запись игры уходит в верхний слой сессии, общая копия
  не меняется — защита та же); третьей ветки в `cg-launch` нет — EGS идёт через существующую
  ветку `CG_GAME`.
- brofrong — прод-воркер: на нём ничего не делать без согласия владельца (Task 6, Task 16); srv5 —
  деплой только по просьбе владельца. Не пушить без просьбы.
- Код и комментарии — по-русски, в стиле соседних файлов; миграции — `cd packages/db && bunx
  drizzle-kit generate --name <name>`; тесты — `bun test` пакета (`--env-file=../../.env` там, где
  нужна БД), в конце — `bun run check`, `bun run lint`, `bun run test` в корне.
- Worktree `~/.t3/worktrees/imt-cloud-gaming/egs-store`, ветка `feat/egs-store`; перед первым
  тестом — `bun install`. Коммиты оканчиваются строкой
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Оркестратор перезапустился посреди входа по коду** — `device_code` живёт только в памяти
   `EpicRunner`, поэтому попытка не должна висеть в `waiting` вечно: при старте все `waiting` → `failed`
   «Попробуйте ещё раз», сайт показывает «Получить новый код» (тест в Task 9).
2. **Код обмена истёк или уже использован, пока контейнер поднимался** (медленный старт, очередь
   установки) — `cg-egs-launch`/`cg-egs-install` при отказе `legendary auth` выходят сразу с
   ненулевым кодом, без Proton и загрузки; сессия кончается понятной ошибкой, а не висит в `prepare`
   (тесты в Task 3 и Task 4).
3. **Игрок отвязал Epic (или админ сбросил) при сессии или установке EGS-игры в очереди** —
   следующий проход планировщика завершает сессию с «Подключите Epic Games заново», без запроса к
   Epic (тест в Task 10).
4. **Две синхронизации разных игроков одновременно впервые видят одну игру** — одна строка
   `egs_games`, один `appId` (`on conflict (app_name)`), обе библиотеки ссылаются на него (тест в
   Task 2).
5. **Epic отвечает `slow_down`/429 при опросе кода или синхронизации** — интервал опроса растёт
   (+5 с за `slow_down`), синхронизация откладывается, без цикла запросов (тест в Task 9).

---

### Task 1: Общие типы — диапазон, настройки, протокол, RPC

**Files:**
- Create: `packages/rpc/src/egs.ts`
- Modify: `packages/rpc/src/index.ts` (экспорт, `EpicRpcs` в `AppRpcs`), `packages/rpc/src/agent.ts`
  (`StartSession`, `InstallGame`), `packages/rpc/src/library.ts` (`LibraryEntry`, `LibraryView`,
  `GameView`), `packages/rpc/src/session.ts` (ошибка запуска), `packages/rpc/src/admin.ts`
- Test: `packages/rpc/test/egs.test.ts`

**Interfaces:**
- Produces (`egs.ts`):
  - `EGS_APP_ID_MIN = 1_800_000_000`, `EGS_APP_ID_MAX = 1_899_999_999`,
    `isEgsAppId(appId: number): boolean`.
  - `egsSettingsKey = "egs"`, `EgsSettings = Schema.Struct({ enabled: Schema.Boolean })`,
    `withEgsSettingsDefaults(raw: unknown): EgsSettings` (по образцу `withCloudSettingsDefaults`,
    по умолчанию `{ enabled: false }`).
  - Тексты: `epicDisabledReason = "Epic Games временно отключён"`,
    `epicRelinkReason = "Подключите Epic Games заново в настройках аккаунта"`,
    `egsNotRunnableReason = "Эта игра не запускается в GameCrate"`,
    `epicExchangeFailedReason = "Не удалось войти в Epic Games. Попробуйте ещё раз"`,
    `epicAccountTakenReason = "Этот аккаунт Epic уже подключён к другому профилю"`,
    `epicLoginRetryReason = "Не удалось получить код. Попробуйте ещё раз"`.
  - `EpicLoginStatus = Literals(["pending","waiting","done","expired","failed","cancelled"])`;
    `EpicLoginView = Struct({ status, userCode: NullOr(String), verifyUrl: NullOr(String),
    expiresAt: NullOr(String), reason: NullOr(String) })`.
  - `EpicAccountState = Literals(["ok","relink"])`; `EpicAccountView = Struct({ displayName: String,
    state, syncedAt: NullOr(String), syncing: Boolean })`; `EpicStatus = Struct({ enabled: Boolean,
    account: NullOr(EpicAccountView) })`.
  - Ошибки `EpicDisabled`, `EpicNotLinked`, `EpicLoginNotFound` (`Schema.TaggedError`, без полей).
  - `EpicRpcs` (`.middleware(AuthMiddleware)`): `epic.status → EpicStatus`;
    `epic.linkStart → EpicLoginView | EpicDisabled`; `epic.linkStatus → EpicLoginView |
    EpicLoginNotFound`; `epic.linkCancel → Void`; `epic.unlink → Void`;
    `epic.refresh → EpicStatus | EpicDisabled | EpicNotLinked`.
- Produces (`agent.ts`): `EgsLaunch = Struct({ appName: String, exchangeCode:
  RedactedFromValue(String), accountId: String, displayName: String })`, поле
  `StartSession.egs: optional(EgsLaunch)`; `EgsInstall = Struct({ appName: String, exchangeCode:
  RedactedFromValue(String), update: Boolean })`, поле `InstallGame.egs: optional(EgsInstall)`;
  `epicInstallLoginReason = "Не удалось войти в Epic Games — подключите Epic заново"` (показывается
  владельцу задачи как есть, как `steamLoginRequiredReason`).
- Produces (`library.ts`): `LibraryEntry.notRunnable: optional(String)`; `EpicLibraryState =
  Struct({ state: EpicAccountState, syncing: Boolean })`, поле `epic: optional(EpicLibraryState)` в
  обоих вариантах `LibraryView`; `EgsGameInfo = Struct({ appName: String, developer: NullOr(String),
  description: NullOr(String), heroUrl: NullOr(String), notRunnable: NullOr(String) })`, поле
  `GameView.egs: optional(EgsGameInfo)`.
- Produces (`session.ts`): `EpicUnavailable` (`Schema.TaggedError`, `{ reason: String }`) в union
  ошибок `session.start`.
- Produces (`admin.ts`): `admin.egs.get → EgsSettings`, `admin.egs.update(EgsSettings) →
  EgsSettings`; `AdminEgsGame` = поля строки Steam-игры в `AdminGames.games` + `appName: String`,
  `blockedReason: NullOr(String)`, `thirdParty: NullOr(String)`; `AdminGames.egs:
  Array(AdminEgsGame)`; `admin.games.setEgsBlocked({ appId, reason: NullOr(String) }) → Void`;
  `AdminUser.epic: NullOr(Struct({ displayName, state: EpicAccountState, syncedAt: NullOr(String) }))`;
  `admin.users.resetEpic({ userId }) → Void`.

- [ ] **Step 1: тесты** `packages/rpc/test/egs.test.ts`:
  - `isEgsAppId boundaries`: `1_799_999_999 → false`, `1_800_000_000 → true`,
    `1_899_999_999 → true`, `1_900_000_000 → false` (своя игра), `620 → false`;
  - `egs settings default to disabled`: `withEgsSettingsDefaults({})` и `(null)` → `{ enabled: false }`,
    `({ enabled: true })` → `{ enabled: true }`;
  - `StartSession with egs keeps exchange code redacted`: декодированная команда с `exchangeCode:
    "EXCH-SECRET"` → `String(cmd.egs.exchangeCode)` и `JSON.stringify(cmd)` не содержат
    `EXCH-SECRET`, `Redacted.value` даёт его; encode → снова строка;
  - `old StartSession and InstallGame without egs still decode` (фикстуры без поля).
- [ ] **Step 2:** `cd packages/rpc && bun test test/egs.test.ts` — FAIL.
- [ ] **Step 3:** реализовать схемы выше. `EpicRpcs` здесь только экспортировать, в `AppRpcs` её
  добавляет Task 12 вместе с обработчиками (иначе `RpcHandlers` в `apps/api/src/http.ts` потребует
  заглушки). Новые методы `admin.*` — так же: в группу админки их добавляет Task 12.
- [ ] **Step 4:** тест — PASS; `bun run check` — без ошибок.
- [ ] **Step 5:** commit `feat(rpc): типы Epic Games Store — диапазон appId, настройки, протокол`.

### Task 2: Таблицы EGS и функции БД

**Files:**
- Create: `packages/db/src/schema/egs.ts`, `packages/db/src/egs.ts`,
  `packages/db/migrations/<ts>_egs_store/`
- Modify: экспорт схемы и функций пакета (`packages/db/src/schema/index.ts`, `packages/db/src/index.ts`
  — по образцу `cloud`)
- Test: `packages/db/test/egs.test.ts`

**Interfaces:**
- Consumes: `EGS_APP_ID_MIN/MAX`, `egsSettingsKey`, `withEgsSettingsDefaults` (Task 1).
- Produces (схема):
  - `egsAppIdSeq = pgSequence("egs_app_id_seq", { startWith: 1800000000, minValue: 1800000000,
    maxValue: 1899999999 })`.
  - `egsGames` (`egs_games`): `appId` int PK → `games.appId`, check `egs_games_app_id_range`;
    `appName` text unique not null; `namespace`, `catalogItemId` text not null; `title` text not null;
    `description`, `developer`, `coverUrl`, `heroUrl` text null; `buildVersion` text null (последняя
    версия `Live`); `thirdParty` text null (сторонний лаунчер из `ThirdPartyManagedApp`);
    `blockedReason` text null (пометка админа); `catalogFetchedAt` timestamptz null; `updatedAt`.
  - `epicAccounts` (`epic_accounts`): `userId` PK → `user.id` on delete cascade; `accountId` text
    unique not null; `displayName` text not null; `sealed` text not null; `refreshExpiresAt`
    timestamptz not null; `state` text not null default `'ok'` check in (`ok`,`relink`); `syncedAt`,
    `syncRequestedAt` timestamptz null; `syncError` text null; `linkedAt` default now.
  - `epicLogins` (`epic_logins`): `id` uuid PK default random; `userId` → `user.id` cascade; `state`
    text check in (`pending`,`waiting`,`done`,`expired`,`failed`,`cancelled`); `userCode`,
    `verifyUrl`, `reason` text null; `expiresAt` timestamptz null; `createdAt`, `updatedAt`; индекс
    `(userId, createdAt)`.
  - `epicRevocations` (`epic_revocations`): `id` uuid PK; `userId` text (без FK — пользователь мог
    быть удалён); `accountId` text; `sealed` text not null; `createdAt`.
- Produces (`egs.ts`, все — `Effect<_, never, Db>`):
  - `loadEgsSettings`, `saveEgsSettings(settings: EgsSettings)` — по образцу
    `loadCloudSettings`/`saveCloudSettings` (`packages/db/src/cloud.ts:195,218`).
  - `type EgsCatalogFields = { title: string; description: string | null; developer: string | null;
    coverUrl: string | null; heroUrl: string | null; thirdParty: string | null }`;
    `type EgsGameUpsert = { appName: string; namespace: string; catalogItemId: string;
    buildVersion: string; catalog?: EgsCatalogFields }`.
  - `upsertEgsGames(entries: ReadonlyArray<EgsGameUpsert>, now: Date):
    Effect<ReadonlyMap<string, number>>` — `appName → appId`; новый `appName` берёт
    `nextval('egs_app_id_seq')` и строку `games` (`name` = `catalog?.title ?? appName`); `catalog`
    нет — каталожные поля и `catalogFetchedAt` не трогаются, `buildVersion` обновляется всегда; есть —
    обновляются и `games.name`. Конфликт по `app_name` — `do update … returning app_id`.
  - `egsGamesByName(appNames: ReadonlyArray<string>): Effect<ReadonlyArray<{ appName; appId;
    catalogFetchedAt: Date | null }>>`.
  - `egsGameOf(appId: number): Effect<typeof egsGames.$inferSelect | undefined>`.
  - `replaceUserEgsGames(userId: string, appIds: ReadonlyArray<number>, now: Date): Effect<void>` —
    вставляет недостающие `userGames` (`playtimeMinutes` 0), удаляет строки пользователя с `appId`
    в EGS-диапазоне, которых нет в `appIds`; строки вне диапазона не трогает.
  - `egsNotRunnable(row): string | null` — `blockedReason ?? (thirdParty ? egsNotRunnableReason : null)`.

- [ ] **Step 1: тесты** `packages/db/test/egs.test.ts` (БД из `DbTest`):
  - `first upsert assigns ids from 1_800_000_000 and keeps them on the next upsert`;
  - `concurrent upserts of the same appName give one appId` (`Effect.all([...], { concurrency: 2 })`
    двух вызовов с `Hazelnut` → одна строка, один `appId` в обоих результатах);
  - `upsert without catalog keeps title and updates buildVersion`;
  - `replaceUserEgsGames keeps Steam rows`: у пользователя `userGames` 620 и EGS-игры A, B;
    `replaceUserEgsGames(u, [A])` → остались 620 и A;
  - `egs_games rejects appId outside the range` (прямой insert `appId: 5` — ошибка check);
  - `egs settings: default disabled, save and load round trip`.
- [ ] **Step 2:** `cd packages/db && bun test --env-file=../../.env test/egs.test.ts` — FAIL.
- [ ] **Step 3:** схема, `bunx drizzle-kit generate --name egs_store`, проверить SQL миграции
  (последовательность с границами, check, unique), функции `egs.ts`.
- [ ] **Step 4:** тест — PASS; `bun test --env-file=../../.env` пакета — PASS.
- [ ] **Step 5:** commit `feat(db): таблицы Epic Games Store и выдача appId`.

### Task 3: Образ — Legendary, GE-Proton, скрипты EGS

**Files:**
- Create: `images/session/cg-egs-launch`, `images/session/cg-egs-install`,
  `images/session/cg-egs-close`, `images/session/cg-egs-meta` (python3)
- Modify: `images/session/Dockerfile`, `images/session/cg-session-stage` (режим `--egs`)
- Test: `apps/agent/test/egsScripts.test.ts`, дополнить `apps/agent/test/sessionStage.test.ts`

**Interfaces (контракт образа, его читают Task 4 и Task 5):**
- Dockerfile (до `USER 1000`): `ARG GE_PROTON=GE-Proton11-17`, `ADD --checksum=sha256:<…>
  https://github.com/GloriousEggroll/proton-ge-custom/releases/download/${GE_PROTON}/${GE_PROTON}.tar.gz`,
  распаковка в `/opt/ge-proton` (верхний каталог архива снимается, `/opt/ge-proton/proton` и
  `/opt/ge-proton/version` на месте); `ARG LEGENDARY=0.21.1`, `ADD --checksum=sha256:<…>` бинарника
  релиза Legendary → `/usr/local/bin/legendary` 0755; каталог `/var/lib/cg-egs` (uid 1000, 0700);
  `COPY --chmod=0755` четырёх скриптов в `/usr/local/bin/`. Контрольные суммы посчитать при
  реализации по скачанным файлам.
- Пути и переменные (общие для скриптов): код обмена — файл `/var/lib/cg-egs/exchange-code`
  (кладёт агент до старта; скрипт читает и сразу удаляет); `LEGENDARY_CONFIG_PATH=/run/cg-legendary`
  (tmpfs, его даёт агент); Steam-библиотека — `${CG_EGS_STEAMAPPS:-$HOME/.local/share/Steam/steamapps}`;
  игра — `<steamapps>/egs/<appName>`, её метаданные — `<игра>/.cg-egs/{installed.json,metadata.json}`.
  Подмены для тестов: `CG_EGS_LEGENDARY`, `CG_EGS_PROTON` (каталог вместо `/opt/ge-proton`),
  `CG_EGS_CODE_FILE`, `CG_EGS_STAGE_FILE` (по умолчанию `/tmp/cg-egs-stage`), `CG_EGS_CONFIG`.
- `cg-egs-launch` (запускается как `CG_GAME` через `cg-game-exit`): env `CG_EGS_APP`, `CG_APP_ID`,
  `DISPLAY_SIZEW`, `DISPLAY_SIZEH`. Порядок: пишет `prepare` в файл этапа → `cg-egs-meta
  launch-config <игра> <config>` → `legendary auth --token <код>` (отказ — выход 3 сразу, без Proton)
  → `proton waitforexitandrun regedit /S <reg>` с `HKCU\Software\Wine\Explorer` `Desktop=Default` и
  `HKCU\Software\Wine\Explorer\Desktops` `Default=<W>x<H>` → пишет `loading` → `legendary launch
  <app> --no-wine --skip-version-check --wrapper "<proton>/proton waitforexitandrun"`, код выхода —
  код игры. Переменные Proton: `STEAM_COMPAT_DATA_PATH=<steamapps>/compatdata/$CG_APP_ID`,
  `STEAM_COMPAT_CLIENT_INSTALL_PATH=$HOME/.local/share/Steam`, `STEAM_COMPAT_INSTALL_PATH=<игра>`,
  `GAMEID=umu-0`, `STORE=egs` (как в спайке). `trap EXIT` → `cg-egs-meta logout <config>`.
- `cg-egs-install` (entrypoint установщика): env `CG_EGS_APP`, `CG_EGS_MODE=install|update`; база
  `/install`. `auth` (отказ — строка `CG-EGS-LOGIN-FAILED`, выход 3); `update` — сначала
  `cg-egs-meta launch-config /install/<app> <config>`; затем до `CG_EGS_ATTEMPTS` (3) попыток
  `legendary install <app> --base-path /install --game-folder <app> --skip-sdl -y
  --max-shared-memory 1024 --max-workers 8` (`update`: `legendary update <app> -y` с теми же
  ограничениями); после успеха `cg-egs-meta save <config> <app> /install/<app>/.cg-egs` и строка
  `CG-EGS-DONE version=<версия> size=<байты>`; все попытки неудачны — выход 1. `trap EXIT` → logout.
  Перезапуск зависшей загрузки делает агент (`pkill -INT -f "legendary (install|update)"`), скрипт
  видит ненулевой выход и идёт на следующую попытку (resume-файл Legendary в том же config).
- `cg-egs-close`: `WINEPREFIX=<steamapps>/compatdata/$CG_APP_ID/pfx <proton>/files/bin/wineserver -k`.
- `cg-egs-meta`: `launch-config <gameDir> <configDir>` (пишет `<config>/installed.json` = `{app:
  запись с install_path=<gameDir>}` и `<config>/metadata/<app>.json`); `save <configDir> <app>
  <destDir>` (обратное: запись из `installed.json` и `metadata/<app>.json`; печатает версию и
  `install_size` для строки `CG-EGS-DONE`); `logout <configDir>` (есть `user.json` — `DELETE
  …/oauth/sessions/kill/<access_token>` с таймаутом 10 с, ошибки игнорируются; нет — ничего).
- `cg-session-stage --egs`: обёртка `cg-game-exit /usr/local/bin/cg-egs-launch( |$)`; видно окно в
  её дереве — `visible`; обёртка жива — содержимое файла этапа (`prepare`/`loading`, иначе
  `prepare`); обёртки нет — `computer`.

- [ ] **Step 1: тесты** `apps/agent/test/egsScripts.test.ts` (bun запускает bash, фейковые
  `legendary` и `proton` пишут свои argv в журнал, как в `cgLaunch.test.ts`):
  - `launch: auth with code, removes code file, sets virtual desktop, then launches` — журнал по
    порядку: `auth --token CODE`, `regedit /S`, `launch Hazelnut --no-wine --skip-version-check
    --wrapper …/proton waitforexitandrun`; файл кода удалён; reg-файл содержит `"Default"="1280x720"`
    при `DISPLAY_SIZEW=1280 DISPLAY_SIZEH=720`; файл этапа прошёл `prepare` → `loading`;
  - `launch: auth failure exits 3 without proton` (фейк `auth` → выход 1);
  - `launch: GAMEID umu-0, STORE egs, compat data under compatdata/<CG_APP_ID>` (фейк proton
    печатает env);
  - `install: retries after a failed attempt and prints CG-EGS-DONE` (первая попытка — выход 1);
  - `install: login failure prints CG-EGS-LOGIN-FAILED and exits 3`;
  - `install: update mode restores installed.json before legendary update`;
  - `close: wineserver -k with WINEPREFIX of the app`;
  - `meta: save then launch-config round trip rewrites install_path`;
  - в `sessionStage.test.ts`: `--egs` → `computer` без обёртки, `prepare`/`loading` по файлу этапа,
    `visible` при окне (через существующий хук `CG_STAGE_PROC`).
- [ ] **Step 2:** `cd apps/agent && bun test test/egsScripts.test.ts test/sessionStage.test.ts` — FAIL.
- [ ] **Step 3:** скрипты и Dockerfile по контракту; `bash -n` и `shellcheck` (если есть) на скриптах.
- [ ] **Step 4:** тесты — PASS; локальная сборка не требуется (её делает Task 6 на brofrong).
- [ ] **Step 5:** commit `feat(image): Legendary, GE-Proton и скрипты запуска и установки EGS`.

### Task 4: Агент — установка и удаление EGS-игры

**Files:**
- Create: `apps/agent/src/egs/EgsGames.ts` (пути, поиск, разбор вывода Legendary, спека контейнера)
- Modify: `apps/agent/src/Installer.ts` (ветка `job.egs` в `install`, `reconcile`),
  `apps/agent/src/GameRemoval.ts` (EGS-игра по `appId`)
- Test: `apps/agent/test/egsInstall.test.ts`

**Interfaces:**
- Consumes: `InstallGame.egs`, `epicInstallLoginReason` (Task 1); контракт `cg-egs-install` (Task 3).
- Produces (`EgsGames.ts`):
  - `egsGamesDir(config) = join(config.libraryDir, "steamapps", "egs")`;
    `egsGameDir(config, appName)`; `EGS_APP_FILE = ".cg-egs/app.json"` с `{ appId, appName, version }`
    (пишет агент после установки); `findEgsGame(config, appId): Option<{ dir; appName; version }>`
    (скан `egsGamesDir/*/.cg-egs/app.json`).
  - `LegendaryEvent = { _tag: "Size"; downloadBytes } | { _tag: "Progress"; downloadedBytes } |
    { _tag: "Done"; version; sizeBytes } | { _tag: "LoginFailed" }`;
    `parseLegendaryLine(line: string): LegendaryEvent | undefined` — строки `Download size: 812.33 MiB`
    (KiB/MiB/GiB), `= Downloaded: 22.73 MiB, Written: …`, `CG-EGS-DONE version=… size=…`,
    `CG-EGS-LOGIN-FAILED`.
  - `egsInstallSpec(config, job: { jobId: string; appName: string; update: boolean }): ContainerSpec`
    — образ сессии без GPU (через `helperSpec`, `apps/agent/src/Helper.ts:12`), имя `cg-i-<jobId>`,
    метка `cg.install=<jobId>`, `user: "1000"`, shm 2 GiB, tmpfs `/run/cg-legendary`
    (`mode=0700,uid=1000,size=64m`), env `CG_EGS_APP`, `CG_EGS_MODE`, entrypoint
    `/usr/local/bin/cg-egs-install`; bind `install`: `<INSTALL_SCRATCH_DIR>/egs-<jobId>:/install`,
    `update`: `<egsGameDir>:/install/<appName>`. Кода в env нет.
  - `EGS_STALL_AFTER = Duration.minutes(5)` — нет роста `downloadedBytes` → `docker exec` `pkill
    -INT -f "legendary (install|update)"` (одна попытка на окно).
- Поведение `install` для `job.egs`: проверка места как у Steam; create → `putArchive` кода в
  `/var/lib/cg-egs` (`singleFileTar("exchange-code", …, { uid: 1000, gid: 1000, mode: 0o400 })`) →
  start; этапы `preparing` → `login` (старт) → `downloading` (первый `Size`) → `moving`;
  `InstallProgress` из `Size`/`Progress`; выход 0 и `Done` → `install`: перенос
  `<scratch>/<appName>` в `egsGameDir` (`rename`, прежний каталог — в корзину, как у Steam), запись
  `app.json`, `InstallFinished { sizeBytes, buildId: version }`, затем `templates.ensure(appId)` как у
  Steam; `LoginFailed`/выход 3 → `InstallFailed { reason: epicInstallLoginReason }`; иначе — общая
  причина установщика. Steam-ветка не меняется.
- `GameRemoval`: `DeleteGame` с EGS-`appId` → `findEgsGame` → каталог в корзину (как Steam-игра) и
  шаблон `compatdata/<appId>`; игры нет — `GameDeleted` (идемпотентно).
- `reconcile`: оставшиеся `<INSTALL_SCRATCH_DIR>/egs-*` без живой задачи удаляются.

- [ ] **Step 1: тесты** `apps/agent/test/egsInstall.test.ts` (фейки из `fakes.ts`):
  - `parseLegendaryLine` — таблица строк: MiB, GiB, `Downloaded`, `CG-EGS-DONE`, мусор → `undefined`;
  - `egsInstallSpec has no GPU, has 2 GiB shm, legendary tmpfs and no exchange code in env`;
  - `install puts the exchange code file before start` (порядок вызовов фейкового Docker:
    `create`, `putArchive /var/lib/cg-egs`, `start`);
  - `install reports progress and finishes with buildId, moves game and writes app.json`
    (фейковые логи: `Download size: 100.00 MiB`, `= Downloaded: 50.00 MiB`, `CG-EGS-DONE
    version=1.0.3 size=104857600`, выход 0 → `InstallProgress`, `InstallFinished { buildId:
    "1.0.3" }`, каталог `<lib>/steamapps/egs/Hazelnut/.cg-egs/app.json`);
  - `stalled download is interrupted once per window` (`TestClock` + 5 мин без роста → один `exec`
    `pkill -INT`);
  - `login failure → InstallFailed with epicInstallLoginReason` (выход 3, строка `CG-EGS-LOGIN-FAILED`);
  - `exchange code never appears in agent logs` (логгер-перехватчик, код `EXCH-SECRET`);
  - `DeleteGame removes EGS game dir and template; missing game → GameDeleted`.
- [ ] **Step 2:** `cd apps/agent && bun test test/egsInstall.test.ts` — FAIL.
- [ ] **Step 3:** реализовать.
- [ ] **Step 4:** тест — PASS; `cd apps/agent && bun test` — все PASS.
- [ ] **Step 5:** commit `feat(agent): установка и удаление EGS-игр через Legendary`.

### Task 5: Агент — сессия EGS-игры и шаблон префикса на GE-Proton

**Files:**
- Modify: `apps/agent/src/SessionSupervisor.ts` (`sessionSpec`, `commands`, `gameCommands`, `start`,
  `finish`, восстановление по меткам), `apps/agent/src/PrefixTemplate.ts`
- Test: `apps/agent/test/egsSession.test.ts`, `apps/agent/test/egsTemplate.test.ts`

**Interfaces:**
- Consumes: `StartSession.egs` (Task 1), контракт скриптов (Task 3), `findEgsGame` (Task 4).
- Produces:
  - `sessionSpec` при `command.egs`: env `CG_GAME=/usr/local/bin/cg-egs-launch`, `CG_EGS_APP`,
    `CG_EGS_ACCOUNT_ID`; tmpfs `/run/cg-legendary` (как в Task 4); метка `EGS_GAME_LABEL =
    "cg.egs"` = `appName`; binds нет (игра видна через overlay `steamapps`).
  - `Session`/`Target` получают `egs?: { appName: string }` (из команды или метки после рестарта
    агента).
  - `commands.egsGame = ["pgrep", "-f", EGS_GAME_PATTERN]`, где `EGS_GAME_PATTERN =
    "cg-game-exit /usr/local/bin/cg-egs-launch( |$)"`; `commands.closeEgsGame =
    ["/usr/local/bin/cg-egs-close"]`; `commands.egsStage = ["/usr/local/bin/cg-session-stage",
    "--egs"]`; `gameCommands(target)` выбирает их при `target.egs`.
  - `start`: для EGS — `putArchive` кода (как Task 4) между `create` и `start`; посев входа Steam,
    `prepareSteam` и сброс входа Steam не выполняются.
  - Конец игры и `finish` — как у своей игры (`/tmp/cg-game-exit`, без ожидания Steam Cloud и
    `cg-steam-shutdown`), профиль сохраняется как у Steam-игры.
  - `PrefixTemplate.ts`: `EGS_PROTON_BUILD = "GE-Proton11-17"` (совпадает с `ARG GE_PROTON`);
    `templateState(dir, tool: Pick<ProtonTool, "build">)`; `egsTemplateBuildSpec(config, appId):
    ContainerSpec` — `helperSpec` как `templateBuildSpec`, но env `STEAM_COMPAT_DATA_PATH`,
    `STEAM_COMPAT_CLIENT_INSTALL_PATH`, `GAMEID=umu-0`, `STORE=egs`, entrypoint
    `["/opt/ge-proton/proton", "waitforexitandrun", "C:\\windows\\system32\\cmd.exe", "/c", "exit",
    "0"]`; в `build(appId)` для `isEgsAppId(appId)`: каталог игры — `findEgsGame` (нет — `skipped`
    «app is not in the library»), сборка — `{ build: EGS_PROTON_BUILD }`, дальше общий путь
    (проверка места, «игра занята», сборка, перенос в `templateDir`).

- [ ] **Step 1: тесты**:
  - `egsSession.test.ts`: `sessionSpec for egs sets CG_GAME, app, account, legendary tmpfs and label`;
    `Steam sessionSpec is unchanged` (снимок env/labels без `egs` равен прежнему);
    `gameCommands for egs use launcher pattern, cg-egs-close and --egs stage`;
    `start puts exchange code before docker start and never seeds Steam login`;
    `exchange code never appears in agent logs`;
    `egs game exit ends session without Steam shutdown` (фейковый Docker: `cat /tmp/cg-game-exit` →
    `code 0`, нет exec `cg-steam-shutdown`).
  - `egsTemplate.test.ts`: `egsTemplateBuildSpec runs GE-Proton with umu-0 and egs store`;
    `EGS_PROTON_BUILD matches ARG GE_PROTON in images/session/Dockerfile` (тест читает Dockerfile);
    `ensure for an egs appId without the game is skipped`;
    `ensure builds once and marks template with GE-Proton build` (фейковый Docker).
- [ ] **Step 2:** `cd apps/agent && bun test test/egsSession.test.ts test/egsTemplate.test.ts` — FAIL.
- [ ] **Step 3:** реализовать.
- [ ] **Step 4:** тесты — PASS; `cd apps/agent && bun test` — все PASS.
- [ ] **Step 5:** commit `feat(agent): сессия EGS-игры и шаблон префикса на GE-Proton`.

### Task 6: Проверка агента и образа на brofrong (с владельцем)

Ворота перед работой в центре (совет спеки «Порядок работ»). brofrong — прод-воркер.

- [ ] **Step 1:** спросить владельца (вопрос с вариантами), можно ли собрать образ и запустить два
  ручных контейнера на brofrong рядом с прод-агентом. Без согласия — пропустить Task 6 и отметить,
  что проверка перенесена в Task 16.
- [ ] **Step 2:** собрать образ с суффиксом: `deploy/build-session-image.sh brofrong -egs` (прод-тег
  не трогается).
- [ ] **Step 3:** получить код обмена для аккаунта владельца скриптом по образцу
  `~/.cache/cg-egs-spike/devauth.py` (код — в файл с правами 0600 во временном каталоге, после
  использования удалить), запустить контейнер установщика по `egsInstallSpec` вручную (`docker run`
  с теми же параметрами, `docker cp` кода) для маленькой игры (Limbo) в отдельный каталог на
  `/raid/egs-spike`, не в прод-библиотеку.
- [ ] **Step 4:** запустить сессию тем же образом с `CG_GAME=/usr/local/bin/cg-egs-launch` (как
  `run.sh` спайка, новый код обмена), открыть стрим через тоннель, проверить: этапы
  `prepare`→`loading`→`visible`, виртуальный стол нужного размера, игра управляется; затем
  `cg-egs-close` закрывает игру.
- [ ] **Step 5:** убрать контейнеры и образ-суффикс; записать итог в memory `project-egs-spike.md`
  (без кодов и токенов). Найденные расхождения — исправить в Task 3–5 до перехода дальше.

### Task 7: Оркестратор — шифрование и HTTP-клиент Epic

**Files:**
- Create: `apps/orchestrator/src/Sealed.ts`, `apps/orchestrator/src/epic/EpicClient.ts`
- Modify: `apps/orchestrator/src/SteamLoginSeeds.ts` (берёт `seal`/`open` из `Sealed.ts`)
- Test: `apps/orchestrator/test/epicClient.test.ts`

**Interfaces:**
- Produces (`Sealed.ts`): `seal(key: Uint8Array, aad: string, plaintext: string): string` и
  `open(key: Uint8Array, aad: string, sealed: string): string | undefined` — перенос приватных
  `seal`/`open` из `SteamLoginSeeds.ts:74,95` без изменения формата (iv12 + tag16, base64).
- Produces (`EpicClient.ts`):
  - `class EpicError extends Data.TaggedError("EpicError")<{ kind: "invalidGrant" | "pending" |
    "slowDown" | "expired" | "rateLimited" | "http" | "network"; status: number | null; errorCode:
    string | null }>` — `errors.com.epicgames.account.oauth.authorization_pending` → `pending`;
    `…slow_down` → `slowDown`; `errors.com.epicgames.not_found` на опросе кода → `expired`;
    `invalid_grant`/`…invalid_refresh_token`/`…invalid_token` → `invalidGrant`; 429 → `rateLimited`.
    Текст ошибки не содержит токенов.
  - `type EpicTokenSet = { accessToken: Redacted<string>; accessExpiresAt: Date; refreshToken:
    Redacted<string>; refreshExpiresAt: Date; accountId: string; displayName: string }`.
  - `type EpicAsset = { appName: string; namespace: string; catalogItemId: string; buildVersion:
    string }`; `type EpicCatalogItem = { id: string; title: string; description: string | null;
    developer: string | null; keyImages: ReadonlyArray<{ type: string; url: string }>;
    categories: ReadonlyArray<string>; mainGameItemId: string | null; thirdParty: string | null }`
    (`thirdParty` — `customAttributes.ThirdPartyManagedApp.value`).
  - `class EpicClient extends Context.Service` с методами (`Effect<_, EpicError>`):
    `switchClientToken() → Redacted`, `deviceAuthorization(clientToken) → { deviceCode: Redacted;
    userCode; verifyUrl; expiresIn: number; interval: number }` (`prompt=login`),
    `pollDeviceCode(deviceCode) → Redacted` (access-токен Switch; ожидание — ошибка `pending`),
    `exchangeCode(accessToken) → Redacted`, `launcherTokens(exchangeCode) → EpicTokenSet`
    (`grant_type=exchange_code`, `token_type=eg1`), `refresh(refreshToken) → EpicTokenSet`,
    `assets(accessToken) → ReadonlyArray<EpicAsset>`, `catalogItems(accessToken, namespace, ids) →
    ReadonlyArray<EpicCatalogItem>` (`includeDLCDetails=true&includeMainGameDetails=true&country=US&locale=ru`),
    `killSession(accessToken)` (404 — успех).
  - `EpicClient.layer: Layer<EpicClient, never, HttpClient>`; User-Agent — как у Legendary 0.21.1.

- [ ] **Step 1: тесты** на подменённом `HttpClient` (записывает запросы, отвечает фикстурами), как в
  `selectel.test.ts`:
  - `device flow: client credentials with Switch basic auth, deviceAuthorization with prompt=login`;
  - `poll maps authorization_pending, slow_down and not_found`;
  - `launcherTokens uses launcher basic auth with exchange_code and eg1`;
  - `refresh invalid_grant → kind invalidGrant; 429 → rateLimited`;
  - `assets parse appName, namespace, catalogItemId, buildVersion`;
  - `catalog item maps mainGameItem, categories and ThirdPartyManagedApp`;
  - `errors never contain tokens` (`String(error)` без значения токена из запроса);
  - существующие тесты `SteamLoginSeeds` — без правок.
- [ ] **Step 2:** `cd apps/orchestrator && bun test --env-file=../../.env test/epicClient.test.ts` — FAIL.
- [ ] **Step 3:** реализовать (пути и параметры — как в `~/.cache/cg-egs-spike/devauth.py` и
  `legendary/api/egs.py` 0.21.1).
- [ ] **Step 4:** тест — PASS; тесты `SteamLoginSeeds` — PASS.
- [ ] **Step 5:** commit `feat(orchestrator): HTTP-клиент Epic и общее шифрование`.

### Task 8: Оркестратор — токены и синхронизация библиотеки

**Files:**
- Create: `apps/orchestrator/src/epic/EpicRepo.ts`, `apps/orchestrator/src/epic/EpicTokens.ts`,
  `apps/orchestrator/src/epic/EpicLibrary.ts`
- Test: `apps/orchestrator/test/epicTokens.test.ts`, `apps/orchestrator/test/epicLibrary.test.ts`

**Interfaces:**
- Consumes: `EpicClient`, `EpicTokenSet`, `seal`/`open` (Task 7); `upsertEgsGames`,
  `egsGamesByName`, `replaceUserEgsGames`, таблицы (Task 2).
- Produces (`EpicRepo.ts`, SQL без логики Epic): `accountOf(userId)`, `linkAccount(userId,
  tokens: { accountId; displayName; sealed; refreshExpiresAt }, now): Effect<"linked" | "taken">`
  (`accountId` у другого пользователя → `taken`; иначе upsert строки с `state='ok'`,
  `syncRequestedAt=now`), `saveSealed(userId, sealed, refreshExpiresAt)`, `markRelink(userId)`,
  `markSynced(userId, now)`, `markSyncFailed(userId, error: string, retryAt: Date)`,
  `syncQueue(limit): userId[]` (`state='ok'` и `syncRequestedAt <= now`), `revocations(limit)`,
  `deleteRevocation(id)`.
- Produces (`EpicTokens.ts`):
  - `class EpicTokenError extends Data.TaggedError("EpicTokenError")<{ kind: "notLinked" | "relink"
    | "unavailable" }>`.
  - `class EpicTokens extends Context.Service`: `accessToken(userId) → Redacted` (кэш в памяти до
    `accessExpiresAt − 60 с`; иначе `refresh`, новый refresh-токен — `saveSealed`); `exchangeCode(userId)
    → Redacted`; `link(userId, tokens: EpicTokenSet) → "linked" | "taken"` (запечатывает
    refresh-токен с AAD `[userId, accountId]`); `revoke(row) → void` (открыть, `refresh`,
    `killSession`; `invalidGrant` — успех: токен уже мёртв). Замок — `Semaphore(1)` на
    пользователя в `Map`, обновления одного пользователя идут по очереди. `invalidGrant` →
    `markRelink` и `relink`; `state='relink'` — `relink` без HTTP; сеть/5xx/429 — `unavailable`.
  - `EpicTokens.layer(seedKey: Uint8Array)`; для тестов других модулей —
    `EpicTokens.fake(codes: Record<userId, string | "relink" | "unavailable">)`.
- Produces (`EpicLibrary.ts`):
  - `classifyCatalogItem(asset: EpicAsset, item: EpicCatalogItem | undefined): { kind: "game";
    thirdParty: string | null } | { kind: "skip" }` — `skip`: `namespace === "ue"`, `item`
    нет, `mainGameItemId !== null` (DLC), в `categories` нет ни `games`, ни `applications`.
  - `pickImages(keyImages): { coverUrl: string | null; heroUrl: string | null }` — обложка
    `DieselGameBoxTall` → `OfferImageTall`; герой `DieselGameBox` → `OfferImageWide` →
    `DieselStoreFrontWide`.
  - `CATALOG_TTL = Duration.days(7)`; `syncLibrary(userId, now): Effect<{ games: number },
    EpicTokenError | EpicError>` — ассеты → каталог только для новых или старше 7 суток (запрос на
    `namespace`, пачками до 50 id) → `upsertEgsGames` (каталог — только у обновлённых) →
    `replaceUserEgsGames` → `markSynced`.

- [ ] **Step 1: тесты**:
  - `epicTokens.test.ts`: `refresh stores the rotated refresh token` (после `accessToken` строка
    открывается ключом из `apps/orchestrator/test/seedKey.ts` в новый токен);
    `cached access token is reused until a minute before expiry`;
    `two concurrent accessToken calls refresh once`;
    `invalidGrant marks relink; later exchangeCode fails relink without HTTP`;
    `link refuses an accountId of another user (taken)`;
    `revoke kills the session; invalidGrant counts as done`;
    `sealed value is bound to user and account` (открытие с другим AAD → `undefined`).
  - `epicLibrary.test.ts`: `DLC, ue namespace and items without games/applications are skipped`;
    `ThirdPartyManagedApp is stored as thirdParty`; `images prefer DieselGameBoxTall and DieselGameBox`;
    `appIds are stable across two syncs`; `fresh catalog (<7 days) is not fetched again`;
    `sync keeps the user's Steam rows and drops EGS games no longer in assets`;
    `sync sets syncedAt, clears syncRequestedAt and updates buildVersion`.
- [ ] **Step 2:** `cd apps/orchestrator && bun test --env-file=../../.env test/epicTokens.test.ts test/epicLibrary.test.ts` — FAIL.
- [ ] **Step 3:** реализовать.
- [ ] **Step 4:** тесты — PASS.
- [ ] **Step 5:** commit `feat(orchestrator): токены Epic и синхронизация библиотеки`.

### Task 9: Оркестратор — `EpicRunner`: вход по коду, синхронизации, отзыв

**Files:**
- Create: `apps/orchestrator/src/epic/EpicRunner.ts`
- Modify: `apps/orchestrator/src/main.ts` (слои `EpicClient`, `EpicTokens.layer(seedKey)`, `EpicRunner`)
- Test: `apps/orchestrator/test/epicRunner.test.ts`

**Interfaces:**
- Consumes: `EpicClient` (Task 7), `EpicTokens`, `EpicRepo`, `syncLibrary` (Task 8),
  `loadEgsSettings` (Task 2), тексты (Task 1).
- Produces: `EPIC_RUNNER_INTERVAL = "2 seconds"`, `MAX_ACTIVE_LOGINS = 20`, `SYNC_CONCURRENCY = 2`,
  `SYNC_RETRY_AFTER = Duration.minutes(30)`; `EpicRunner.layer` (по образцу `SteamLoginRunner`).
- Поведение тика (сначала `loadEgsSettings`):
  - выключено: `pending`-попытки → `failed` с `epicDisabledReason`; синхронизации и отзывы не
    трогаются; ни одного HTTP-запроса;
  - `pending` → `switchClientToken` + `deviceAuthorization` → `waiting` с `userCode`, `verifyUrl`,
    `expiresAt`; файбер опрашивает с `max(interval, 5 с)`, `slowDown` → интервал +5 с; перед каждым
    опросом читает строку: `cancelled` — стоп; `expired`/истёк `expiresAt` → `expired`; успех →
    `exchangeCode` → `launcherTokens` → `EpicTokens.link` (`taken` → `failed` с
    `epicAccountTakenReason`, иначе `done`) → `killSession` токена Switch;
  - при старте слоя все `waiting` → `failed` с `epicLoginRetryReason`;
  - очередь синхронизаций (`syncQueue`): `syncLibrary`; `relink` — ничего больше; `unavailable`/
    `rateLimited` → `markSyncFailed(…, now + SYNC_RETRY_AFTER)`;
  - отзывы: `EpicTokens.revoke`, затем `deleteRevocation`; `unavailable` — строка остаётся.

- [ ] **Step 1: тесты** (фейковый `HttpClient` или фейк `EpicClient`, `TestClock`):
  - `pending login becomes waiting with user code and verify url, then done and linked`
    (строка `epic_accounts` `ok`, `syncRequestedAt` выставлен, `killSession` для токена Switch);
  - `expired device code marks attempt expired`;
  - `cancel during waiting stops polling` (после `cancelled` нет новых запросов опроса);
  - `account of another user → failed with epicAccountTakenReason`;
  - `slow_down raises the poll interval by 5 s`;
  - `restart marks waiting attempts failed`;
  - `disabled: pending fails with epicDisabledReason and no HTTP request is made` (есть и очередь
    синхронизации, и отзыв);
  - `sync request is processed once; rate limited sync is retried after 30 min, not every tick`;
  - `revocation kills session and deletes the row; unavailable keeps it`.
- [ ] **Step 2:** `cd apps/orchestrator && bun test --env-file=../../.env test/epicRunner.test.ts` — FAIL.
- [ ] **Step 3:** реализовать и подключить в `main.ts`.
- [ ] **Step 4:** тест — PASS; `cd apps/orchestrator && bun test --env-file=../../.env` — все PASS.
- [ ] **Step 5:** commit `feat(orchestrator): вход в Epic по коду, синхронизации и отзыв токенов`.

### Task 10: Оркестратор — размещение, установка и запуск EGS-игр

**Files:**
- Modify: `packages/db/src/placement.ts` (`eligibleWorkers`), `apps/orchestrator/src/Scheduler.ts`
  (`placeOne`, `tick`), `apps/orchestrator/src/InstallRepo.ts` (`installedBuilds`),
  `apps/orchestrator/src/InstallDispatcher.ts` (`dispatch`), `apps/orchestrator/src/lifecycle.ts`
  (тексты причин)
- Test: `apps/orchestrator/test/egsScheduler.test.ts`

**Interfaces:**
- Consumes: `EpicTokens` (`exchangeCode`, `fake`), `egsGameOf`, `egsNotRunnable`, `loadEgsSettings`,
  `accountOf`, тексты Task 1, `StartSession.egs`/`InstallGame.egs`.
- Produces:
  - `eligibleWorkers`: для `isEgsAppId` клиент Steam не требуется (фильтр `hasSteamClient` только для
    Steam-игр); `cloudCanServe` — как для Steam (без изменений).
  - `InstallRepo.installedBuilds(appId): Effect<ReadonlyMap<string, string>>` — `workerId → buildId`.
  - `placeOne`, EGS-ветка до Steam-пути: выключатель выключен → сессия `failed` с
    `epicDisabledReason`; `egsNotRunnable(row)` → `failed` с ним; привязки нет или `relink` →
    `failed` с `epicRelinkReason` (по образцу `blockedFailure`). Затем Steam-путь, где установленной
    считается копия с `buildId === egs_games.buildVersion` (или `buildVersion` null); устаревшая
    копия — как неустановленная, но установка (обновление) на неё запускается только когда на этом
    сервере нет активных сессий этого `appId`, иначе сессия остаётся в очереди без задачи.
  - `tick`: для EGS-размещения `EpicTokens.exchangeCode(userId)` перед `hub.send`; ошибка → сессия
    `failed` (`relink` → `epicRelinkReason`, иначе `epicExchangeFailedReason`), без повторов;
    `StartSession` с `egs: { appName, exchangeCode, accountId, displayName }`, `steamLogin: null`,
    без `steamLoginResetAt`, без `ownGame`.
  - `InstallDispatcher.dispatch`: EGS-задача → код обмена владельца задачи в момент отправки
    (ошибка → `InstallRepo.fail` с `userReason` из правила выше, без повторов); `InstallGame` с
    `egs: { appName, exchangeCode, update }` (`update` — у сервера уже есть строка `gamestore_apps`
    этой игры), `profile: null`, `steamLogin: null`, `steamLoginTimeoutSeconds: 0`.

- [ ] **Step 1: тесты** `egsScheduler.test.ts` (`support.ts`: `seedWorker`, `makeFakeHub`,
  `installOn`, `insertSession`, `seedUsers`; `EpicTokens.fake`):
  - `egs session without a copy starts an EGS install and InstallGame carries appName and code`
    (нет `steamLogin`, `update: false`);
  - `worker without Steam client is eligible for an egs game`;
  - `fresh copy → StartSession with egs fields, steamLogin null, no steamLoginResetAt`;
  - `stale copy on an idle worker starts an update install (update: true)`;
  - `stale copy with a running session keeps the session queued and creates no job`;
  - `disabled switch fails the session with epicDisabledReason`;
  - `relink or unlinked user fails the session with epicRelinkReason and makes no Epic call`;
  - `blocked or third-party game fails with its reason`;
  - `exchange code failure fails the session once; the next tick does not retry`;
  - `install dispatch exchange failure fails the job with the user reason`;
  - существующие тесты планировщика и установки — без правок.
- [ ] **Step 2:** `cd apps/orchestrator && bun test --env-file=../../.env test/egsScheduler.test.ts` — FAIL.
- [ ] **Step 3:** реализовать.
- [ ] **Step 4:** тест — PASS; `cd apps/orchestrator && bun test --env-file=../../.env` и
  `cd packages/db && bun test --env-file=../../.env` — все PASS.
- [ ] **Step 5:** commit `feat(orchestrator): установка и запуск EGS-игр с кодом обмена`.

### Task 11: API — библиотека, страница игры и запуск EGS-игр

**Files:**
- Modify: `apps/api/src/library/LibraryRepo.ts` (`replaceLibrary`, тиры ProtonDB, `listEntries`),
  `apps/api/src/library/LibraryService.ts` (`libraryView`), `apps/api/src/library/rpc.ts` (запрос
  синхронизации), `apps/api/src/library/OwnGamesRepo.ts:42-43`, `apps/api/src/library/GameService.ts`
  (`gameView`), `apps/api/src/session/SessionRepo.ts` (`ownsGame`, `startSession`),
  `apps/api/src/session/rpc.ts` (ошибка), `apps/api/src/session/StageNorms.ts:103-105`
- Create: `apps/api/src/library/EgsRepo.ts` (чтение EGS-данных для библиотеки, страницы игры, запуска)
- Test: `apps/api/test/egsLibrary.test.ts`

**Interfaces:**
- Consumes: Task 1 (типы, тексты), Task 2 (таблицы, `loadEgsSettings`, `egsNotRunnable`).
- Produces:
  - `replaceLibrary` удаляет только строки `appId < EGS_APP_ID_MIN`; тиры ProtonDB не берут
    `appId >= EGS_APP_ID_MIN`.
  - `EgsRepo.libraryState(userId): Effect<{ enabled: boolean; account: { state; syncedAt;
    syncRequestedAt } | null }>`; `EgsRepo.requestSyncIfStale(userId, now)` — при `enabled`,
    `state='ok'`, `syncRequestedAt` null и `syncedAt` null или старше `EPIC_SYNC_AFTER =
    Duration.hours(6)` ставит `syncRequestedAt = now`.
  - `libraryView`: EGS-строки (оба варианта `Private`/`Ready`) — `coverUrl` из `egs_games.coverUrl`,
    `protonTier: "pending"`, `notRunnable` из `egsNotRunnable`; выключено — EGS-строк нет и `epic`
    отсутствует; иначе `epic = { state, syncing: syncRequestedAt !== null }` при привязке.
  - `library` RPC вызывает `requestSyncIfStale` (вместе с существующей Steam-проверкой).
  - Видимость (`OwnGamesRepo.ts:43`): EGS-диапазон не считается «всегда видимой Steam-игрой» —
    условие `appId < EGS_APP_ID_MIN or (EGS-диапазон and egs enabled) or своя опубликованная`.
  - `gameView` для `isEgsAppId` → `egsGameView(userId, appId, now)`: без Steam Store, достижений и
    скриншотов, `GameView.egs` из `egs_games`, остальные поля — как у `ownGameView`
    (`GameService.ts:202`).
  - `startSession` новый результат `{ _tag: "EpicUnavailable"; reason }` → `EpicUnavailable` в
    `session/rpc.ts`; порядок проверок для EGS: выключено → `epicDisabledReason`; не запускается →
    `egsNotRunnableReason`/причина админа; нет привязки или `relink` → `epicRelinkReason`; нет
    строки `userGames` → прежний `NotOwned`.
  - `StageNorms`: три пула — `own` (`>= OWN_APP_ID_MIN`), `egs` (`>= EGS_APP_ID_MIN`), `steam`.

- [ ] **Step 1: тесты** `apps/api/test/egsLibrary.test.ts` (по образцу `steamQrLogin.test.ts`,
  `RpcTest.makeClient`, `DbTest`):
  - `Steam library sync keeps EGS rows` (через `replaceLibrary` с фейковым Steam);
  - `library shows EGS games with Epic cover and notRunnable`;
  - `disabled switch hides EGS games and epic state`;
  - `stale Epic library requests a sync once`; `fresh library, relink or disabled requests nothing`;
  - `ProtonDB refresh never asks for EGS appIds`;
  - `user without Steam but with Epic gets a non-empty library`;
  - `session.start for EGS: linked → session; relink → EpicUnavailable(epicRelinkReason);
    disabled → EpicUnavailable(epicDisabledReason); blocked game → its reason; not owned → GameNotOwned`;
  - `gameView for EGS does not call Steam Store` (фейк Store со счётчиком = 0) и содержит `egs`.
- [ ] **Step 2:** `cd apps/api && bun test --env-file=../../.env test/egsLibrary.test.ts` — FAIL.
- [ ] **Step 3:** реализовать.
- [ ] **Step 4:** тест — PASS; `cd apps/api && bun test --env-file=../../.env` — все PASS.
- [ ] **Step 5:** commit `feat(api): EGS-игры в библиотеке, на странице игры и в запуске`.

### Task 12: API — RPC `epic.*` и админка EGS

**Files:**
- Create: `apps/api/src/epic/EpicLoginRepo.ts`, `apps/api/src/epic/rpc.ts`
- Modify: `packages/rpc/src/index.ts` (`EpicRpcs` в `AppRpcs`), `apps/api/src/http.ts`
  (`RpcHandlers`), `apps/api/src/admin/settings.ts` или новый `apps/api/src/admin/egs.ts`,
  `apps/api/src/admin/games.ts`, `apps/api/src/admin/users.ts`, обработчики `admin.*`
- Test: `apps/api/test/epicRpc.test.ts`, `apps/api/test/adminEgs.test.ts`

**Interfaces:**
- Consumes: Task 1 (RPC, тексты), Task 2 (таблицы), `EgsRepo` (Task 11).
- Produces (`EpicLoginRepo.ts`):
  - `start(userId)` — под `pg_advisory_xact_lock(hashtext(userId))` активные (`pending`/`waiting`)
    попытки → `cancelled`, вставка `pending` (как `SteamLoginRepo.start`);
  - `latest(userId)` → `EpicLoginView`; `pending` старше 60 с → `failed` с `epicLoginRetryReason`
    (оркестратор не ответил; как `PENDING_LIMIT` у Steam);
  - `cancel(userId)`;
  - `unlink(userId)` — одной транзакцией: строка в `epic_revocations` с `sealed` привязки, удаление
    `epic_accounts`, удаление EGS-строк `userGames` пользователя (Steam-строки остаются);
  - `requestRefresh(userId, now)` — ставит `syncRequestedAt`, если его нет и `syncedAt` старше 60 с.
- Produces (`epic/rpc.ts`): обработчики `EpicRpcs`; выключено — `linkStart`/`refresh` →
  `EpicDisabled`, `status.enabled=false`; `unlink`/`linkCancel` работают и при выключенном (отзыв
  подождёт оркестратор).
- Админка: `admin.egs.get/update`; `listGames` добавляет `egs` (EGS-игры с установками, размером,
  версией, `blockedReason`, `thirdParty`); `admin.games.setEgsBlocked`; `AdminUser.epic`;
  `admin.users.resetEpic` = `unlink` этого пользователя.

- [ ] **Step 1: тесты**:
  - `epicRpc.test.ts`: `linkStart when disabled → EpicDisabled`;
    `second linkStart cancels the first; one active attempt`;
    `linkStatus without attempts → EpicLoginNotFound`; `pending older than 60 s shows failed`;
    `linkCancel cancels`; `unlink moves sealed to revocations, drops account and EGS rows, keeps Steam
    rows`; `refresh within 60 s of sync does not request again`; `status shape for linked/relink`.
  - `adminEgs.test.ts`: `non-admin is denied`; `egs update toggles the switch`;
    `setEgsBlocked shows notRunnable in the player's library`; `resetEpic unlinks`;
    `games list contains EGS games with appName and installs`.
- [ ] **Step 2:** `cd apps/api && bun test --env-file=../../.env test/epicRpc.test.ts test/adminEgs.test.ts` — FAIL.
- [ ] **Step 3:** реализовать, зарегистрировать группу.
- [ ] **Step 4:** тесты — PASS; `bun run check` в корне.
- [ ] **Step 5:** commit `feat(api): привязка Epic, отвязка и админка EGS`.

### Task 13: Сайт — привязка Epic в настройках аккаунта

**Files:**
- Create: `apps/web/src/components/EpicLogin.tsx`
- Modify: `apps/web/src/rpc.ts` (атомы), `apps/web/src/components/profile/LoginMethods.tsx`
- Test: `apps/web/test/epicLogin.test.tsx`, дополнить тест `LoginMethods`

**Interfaces:**
- Consumes: `EpicRpcs`, `EpicLoginView`, `EpicStatus` (Task 1).
- Produces:
  - атомы `epicStatusAtom`, `startEpicLoginAtom`, `epicLoginStatusAtom`, `cancelEpicLoginAtom`,
    `unlinkEpicAtom`, `refreshEpicAtom` (по образцу `startSteamLoginAtom`, `rpc.ts:118`);
  - `EpicLoginPanel` (чистый компонент, props `{ view: EpicLoginView; onRetry(): void; onClose():
    void }`): QR из `verifyUrl` (`QRCode.toString(url, { type: "svg" })`), `userCode` крупно, шаги
    «Откройте ссылку на телефоне → войдите в Epic → подтвердите», строка «Вход идёт неофициальным
    путём, как в Heroic и Legendary. Epic может его изменить без предупреждения.»; `expired`/`failed`
    — причина и кнопка «Получить новый код»;
  - `EpicLoginDialog` — опрос `epic.linkStatus` раз в секунду (`POLL_MS`/`MAX_CONSECUTIVE_FAILURES`
    как у `SteamQrLogin.tsx`); `done` — закрыть и обновить статус и библиотеку;
  - `LoginMethods`: строка «Epic Games» только при `status.enabled`; не подключён — «Подключить»;
    `ok` — имя аккаунта, «Обновить библиотеку», «Отключить» (с подтверждением); `relink` —
    «Переподключить». Инъекция диалога — как `QrLogin` (`LoginMethods.tsx:64`).

- [ ] **Step 1: тесты**: `waiting shows QR svg, user code and warning`; `expired shows retry`;
  `done calls onClose`; `LoginMethods hides Epic when disabled`; `linked shows name, refresh and
  unlink`; `relink shows reconnect`.
- [ ] **Step 2:** `cd apps/web && bun test test/epicLogin.test.tsx` — FAIL.
- [ ] **Step 3:** реализовать.
- [ ] **Step 4:** тесты — PASS.
- [ ] **Step 5:** commit `feat(web): привязка Epic Games по коду с телефона`.

### Task 14: Сайт — EGS-игры в библиотеке, на странице игры и экране загрузки

**Files:**
- Modify: `apps/web/src/lib/libraryFilters.ts` (`sectionFor`, счётчики),
  `apps/web/src/components/app/MyGamesPage.tsx` (заменить `<ComingSoonPanel name="Epic Games" />`,
  подсказка пустой библиотеки), `apps/web/src/components/app/GameCover.tsx`,
  `apps/web/src/lib/gameHero.ts`, плитка игры (метка «Epic», тусклая плитка «не запускается»),
  `apps/web/src/components/app/game/GamePage.tsx`, `apps/web/src/lib/loadingSteps.ts`,
  `apps/web/src/components/LoadingScreen.tsx`
- Test: дополнить `apps/web/test/libraryFilters.test.ts`, `apps/web/test/loadingSteps.test.ts`,
  тесты плитки и `GamePage`

**Interfaces:**
- Consumes: `isEgsAppId`, `LibraryEntry.notRunnable`, `LibraryView.epic`, `GameView.egs` (Task 1).
- Produces:
  - `sectionFor`: EGS-запись не попадает в `noprofile` (Steam); при `epic.state === "relink"` —
    новый раздел `epicRelink` «Нужно переподключить Epic»; `notRunnable` — в общей сетке тусклой
    плиткой с подписью, без действия; счётчики «Моих игр» включают EGS.
  - Обложка EGS — `entry.coverUrl`; герой — `GameView.egs.heroUrl`; ссылки на Steam Store у EGS нет;
    метка «Epic» на плитке и «Epic Games Store» на странице игры.
  - `MyGamesPage`: панель Epic — не подключён — «Подключить Epic Games» (ссылка в профиль);
    `epic.syncing` — «Загружаем библиотеку Epic…» и перезапрос библиотеки раз в 3 с, пока идёт;
    пустая библиотека — «Подключите Steam или Epic Games».
  - `egsLaunchSteps = [["computer", "Готовим компьютер"], ["prepare", "Входим в Epic и готовим
    игру"], ["loading", "Запускаем игру"]]`; `launchStepsOf` выбирает их по `isEgsAppId`; подсказка
    про QR Steam (`LoadingScreen.tsx:160-163`) для EGS не показывается.

- [ ] **Step 1: тесты**: `EGS game of a user without Steam profile is not in noprofile`;
  `relink puts EGS games into epicRelink`; `counts include EGS games`; `EGS tile shows Epic badge;
  notRunnable tile has caption and no action`; `loading steps for an EGS appId have no steam/login`;
  `GamePage for EGS shows Epic mark and no achievements`.
- [ ] **Step 2:** `cd apps/web && bun test test/libraryFilters.test.ts test/loadingSteps.test.ts …` — FAIL.
- [ ] **Step 3:** реализовать.
- [ ] **Step 4:** тесты — PASS; `cd apps/web && bun test` — все PASS.
- [ ] **Step 5:** commit `feat(web): EGS-игры в библиотеке, на странице игры и экране загрузки`.

### Task 15: Сайт — админка EGS

**Files:**
- Modify: `apps/web/src/routes/admin.tsx` (карточка выключателя в разделе настроек),
  `apps/web/src/components/admin/GamesTab.tsx` (таблица EGS-игр), `apps/web/src/components/admin/UsersTab.tsx`
- Test: тесты вкладок админки (`apps/web/test/*admin*`)

**Interfaces:**
- Consumes: `admin.egs.*`, `AdminGames.egs`, `admin.games.setEgsBlocked`, `AdminUser.epic`,
  `admin.users.resetEpic` (Task 1, Task 12).
- Produces: карточка «Epic Games Store» с переключателем «Включён» и строкой о риске;
  `EgsGamesTable` (по образцу `OwnGamesTable`, `GamesTab.tsx:112`): название, `appName`, серверы,
  размер, версия, удаление с сервера, требования, флажок «Не запускается в GameCrate» с полем
  причины; у пользователя — Epic (имя, состояние, время синхронизации) и «Сбросить Epic» с
  подтверждением (по образцу сброса Steam, `UsersTab.tsx:178-186`).

- [ ] **Step 1: тесты**: `switch calls admin.egs.update`; `EGS table shows appName and blocked flag;
  saving reason calls setEgsBlocked`; `reset Epic asks for confirmation and calls resetEpic`.
- [ ] **Step 2:** запустить их — FAIL.
- [ ] **Step 3:** реализовать.
- [ ] **Step 4:** тесты — PASS.
- [ ] **Step 5:** commit `feat(web): админка Epic Games Store`.

### Task 16: Проверка ветки, деплой и живая проверка (с владельцем)

- [ ] **Step 1:** в корне `bun run check`, `bun run lint`, `bun run test` — всё PASS; прогнать
  `git diff main --stat` по тестам Steam: ожидания существующих тестов не менялись.
- [ ] **Step 2:** поиск утечек: `git grep -nE "exchangeCode|refreshToken" -- apps packages` — нигде
  не логируется значение (только `Redacted`).
- [ ] **Step 3:** обзор всей ветки (свежий ревьюер).
- [ ] **Step 4:** с согласия владельца: мерж в `main`, сборка образа сессии под драйверы
  (`deploy/build-session-image.sh`), деплой на srv5 по заметкам `project-prod-srv5`, обновление
  агента brofrong. Миграция `egs_store` применяется при старте API. Выключатель остаётся выключенным.
  Отметить для облака: слой GE-Proton (~450 МБ) не в готовом образе диска Selectel, пока его не
  пересобрали.
- [ ] **Step 5:** живая проверка владельца (спека §7): включить EGS в админке; привязка по QR с
  телефона; библиотека без DLC; установка Limbo и Celeste; запуск обеих (виртуальный стол), JWE,
  Satisfactory (EOS); сохранение → выход → новая сессия с тем же сохранением; выключатель: EGS пропал,
  запуск отклонён, Steam работает.
- [ ] **Step 6:** с подтверждения владельца убрать спайк: токен в `/raid/egs-spike/legendary`,
  `/raid/egs-spike`, контейнер `egs-spike`, тоннель 18090 на маке; обновить memory.
