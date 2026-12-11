# Общая библиотека игр для облачных серверов — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** облачные серверы в режиме общей библиотеки ставят игру один раз в NFS-хранилище Selectel и
запускают её оттуда на любом сервере; место освобождается вытеснением давно не запускавшихся версий.

**Architecture:** хранилище — своя сущность в базе (`shared_versions`, `shared_runtimes`), не
виртуальный воркер. Агент качает игру локально как сейчас, собирает шаблон префикса, просит у
оркестратора место, копирует версию в `staging/<jobId>` и атомарно переименовывает в
`games/<appId>/<buildId>`. Сессия монтирует папку версии нижним слоем overlay (стопка нескольких
lower). Решения о месте, вытеснении, удалении и сверке принимает оркестратор по базе; агент пишет
в хранилище только по его командам.

**Tech Stack:** Bun, Effect 4 (`effect@4.0.5`), drizzle + Postgres, React + `@effect/atom-react`,
bash (`deploy/worker/install.sh`), docker compose.

**Spec:** `docs/superpowers/specs/2026-12-11-shared-game-storage-design.md`

## Global Constraints

- Правила `CLAUDE.md` репозитория: границы пакетов, `Context.Service`, ошибки БД — `Effect.orDie`,
  без `any`/`@ts-ignore`, комментарии по-русски и только «почему», тесты повторяют раскладку `src/`.
- Миграция только `cd packages/db && bunx drizzle-kit generate`; файлы в `packages/db/migrations/`
  руками не правим.
- Новые поля протокола агента — `Schema.optional`: старый агент и старый оркестратор продолжают
  работать. Новые команды (`PublishInstall`, `DeleteSharedVersion`, `SweepSharedLibrary`) уходят
  только агентам, приславшим `sharedLibrary: "ready"` в `AgentConnect`.
- Состояние установок, сессий и версий пишет только оркестратор; api ставит лишь флаги
  (`shared_versions.deleting_at`, настройки). Обновить `docs/architecture/state-writers.md`.
- Точка монтирования на хосте и в контейнере агента: `/srv/cg/shared-library`. Маркер: `.cg-library`.
- Раскладка хранилища: `games/<appId>/<buildId>/steamapps/…`, шаблон префикса —
  `games/<appId>/<buildId>/prefix/compatdata/<appId>/`, рантаймы —
  `runtimes/<appId>/<buildId>/steamapps/…`, подготовка — `staging/<jobId>/`, удаляемое — `trash/`.
  Пути в базе и в протоколе — относительно корня хранилища.
- Запас места: `SHARED_RESERVE_BYTES = 20 * 1024 ** 3`; копирование разрешается при
  `свободно − сумма разрешённых идущих копий ≥ N + SHARED_RESERVE_BYTES`.
- Все записи агента в хранилище (`mkdir`, `cp -a`, `mv`, `rm -rf`) — от uid/gid 1000 через
  `setpriv --reuid=1000 --regid=1000 --clear-groups --`: работает и при `root_squash`.
- Опции монтирования NFS: `nfsvers=4.2,hard,noatime,_netdev`.
- По умолчанию режим выключен: `sharedLibrary: { enabled: false, nfsExport: "", sizeGb: 1000 }`.
- Тексты UI: галочка «Общая библиотека игр», группа «Общая библиотека», этап «space» —
  «Ждёт место в общей библиотеке», этап «publishing» — «Копирует в общую библиотеку», причина
  отказа сервера — «Общая библиотека недоступна».

## Review Focus

1. **Хранилище не смонтировалось или пропал маркер** при загрузке сервера — сервер не получает
   сессий общего режима и удаляется как не поднявшийся, а не ставит игры себе. Тесты: Task 6
   (`fails a shared-mode server whose agent reports unavailable`), Task 7 (`reports unavailable
   without marker`).
2. **Две сессии одной игры одновременно на двух облачных серверах** — одна задача, вторая сессия
   резервирует свой сервер и ждёт ту же задачу; обе стартуют после `InstallFinished`. Тест: Task 5
   (`second session joins the shared job and reserves its own server`).
3. **Перезапуск оркестратора или переподключение агента, пока задача ждёт место или уже получила
   разрешение** — разрешение не теряется и не считается дважды, `PublishInstall` приходит снова.
   Тест: Task 4 (`resends PublishInstall to a reconnected agent`).
4. **Версия, на которую прямо сейчас размещается сессия (`starting`) или которую ждёт сессия в
   очереди**, не вытесняется и не удаляется админом. Тесты: Task 2 (`busy covers starting and
   queued sessions`), Task 11 (`deleteShared refuses a busy version`).
5. **Сверка хранилища в момент публикации** — сверка не уходит, пока есть `running`-задача общего
   хранилища, а разрешение на копирование не выдаётся, пока сверка не закончилась; иначе свежая
   версия без строки ушла бы в `trash`. Тест: Task 4 (`does not sweep while a shared job runs`).

---

### Task 1: Контракты RPC (настройки, протокол агента, админка)

**Files:**
- Modify: `packages/rpc/src/literals.ts` (`installStages`, новый `installLibraries`)
- Modify: `packages/rpc/src/cloud.ts:24-76` (`CloudSettings`, `defaultCloudSettings`)
- Modify: `packages/rpc/src/agent.ts` (команды, отчёты, `AgentConnect`, `WorkerStats`)
- Modify: `packages/rpc/src/admin/games.ts`, `packages/rpc/src/admin/cloud.ts`
- Test: `packages/rpc/test/agent.test.ts`, `packages/rpc/test/cloud.test.ts` (создать)

**Interfaces:**
- Produces:
  - `installStages` += `"space"`, `"publishing"` (в конец); `installLibraries = ["shared"] as const`.
  - `SharedLibrarySettings = Schema.Struct({ enabled: Boolean, nfsExport: String, sizeGb: IntBetween(100, 100000) })`;
    `CloudSettings.sharedLibrary: SharedLibrarySettings`; проверка: `enabled && !NFS_EXPORT_RE.test(nfsExport)` →
    issue на `["sharedLibrary","nfsExport"]` «укажите адрес хранилища вида 10.77.0.5:/shares/share-…».
    `export const NFS_EXPORT_RE = /^\d{1,3}(\.\d{1,3}){3}:\/[\w./-]+$/`.
  - `SharedPrefix = Struct({ path: String, protonBuild: String })`;
    `SharedMount = Struct({ version: String, prefix: optional(SharedPrefix), runtimes: Array(String) })`.
  - `StartSession.shared: optional(SharedMount)`.
  - `InstallGame.shared: optional(Struct({ runtimes: Array(String) }))` — есть поле → публиковать в хранилище.
  - Команды: `PublishInstall{ jobId }`, `DeleteSharedVersion{ versionId, path }`,
    `SweepSharedLibrary{ keepVersions: Array(String), keepRuntimes: Array(String), keepStaging: Array(String) }`.
  - Отчёты: `InstallNeedsSpace{ jobId, sizeBytes: Number }`, `SharedVersionDeleted{ versionId }`,
    `SharedVersionDeleteFailed{ versionId, reason: String }`, `SharedLibrarySwept{ missing: Array(String) }`.
  - `SharedRuntime = Struct({ appId: Int, buildId: String, path: String, sizeBytes: Number })`;
    `InstallFinished.shared: optional(Struct({ path: String, prefix: NullOr(SharedPrefix), runtimes: Array(SharedRuntime) }))`.
  - `AgentConnect.sharedLibrary: optional(Literals(["ready", "unavailable"]))`.
  - `WorkerStats.filesystems[].purposes` литерал += `"sharedLibrary"`.
  - `AdminSharedVersion = Struct({ id, appId: Int, name, buildId, sizeBytes: Number, publishedAt: String, lastLaunchAt: NullOr(String), launches: Int, activeSessions: Int, stale: Boolean, deleting: Boolean, deleteError: NullOr(String) })`;
    `AdminGames.shared: NullOr(Struct({ usedBytes: Number, totalBytes: Number, versions: Array(AdminSharedVersion) }))`.
  - `gamesRpcs.deleteShared = Rpc.make("admin.games.deleteShared", { payload: Struct({ versionId: String }), success: Literals(["started","inUse","notFound"]) })`.
  - `AdminCloudServer.sharedLibrary: Boolean` (строка облачного сервера в `admin.cloud.get`).

- [ ] **Step 1: Тесты.** В `packages/rpc/test/agent.test.ts`: `decodes StartSession with shared mount`
  (пример `{ version: "games/570/123/steamapps"… }` — ждём `shared.runtimes` как есть) и
  `decodes AgentConnect without sharedLibrary` (старый агент: поле `undefined`). В
  `packages/rpc/test/cloud.test.ts`: `rejects enabled shared library without export` (issue на
  `nfsExport`), `accepts disabled shared library with empty export`,
  `withCloudSettingsDefaults fills sharedLibrary for an old row` (вход без `sharedLibrary` →
  `{ enabled: false, nfsExport: "", sizeGb: 1000 }`).
- [ ] **Step 2:** `cd packages/rpc && bun test` — новые тесты падают.
- [ ] **Step 3:** Внести схемы из Interfaces. `withCloudSettingsDefaults` дополняет вложенный
  `sharedLibrary` значениями по умолчанию поле за полем.
- [ ] **Step 4:** `cd packages/rpc && bun test` и `bun run check` из корня — зелёные тесты rpc;
  ошибки типов в других пакетах из-за новых полей (`sharedLibrary` в настройках, `shared` в
  `AdminGames`) чинятся в своих задачах, здесь их не трогаем, кроме мест, где нужен литерал по
  умолчанию (`shared: null` в `apps/api/src/admin/games.ts`, чтобы `check` проходил).
- [ ] **Step 5:** Commit `feat(rpc): контракты общей библиотеки игр`.

### Task 2: Схема БД, миграция, общие запросы

**Files:**
- Create: `packages/db/src/schema/sharedLibrary.ts`, `packages/db/src/sharedLibrary.ts`
- Modify: `packages/db/src/schema/gamestore.ts` (`installJobs`), `packages/db/src/schema/sessions.ts`
  (`sessions`, `cloudServers`), `packages/db/src/schema/index.ts`, `packages/db/src/index.ts`,
  `packages/db/src/cloud.ts` (`saveCloudSettings`, новая `sharedCloudWorkerIds`)
- Create: миграция через drizzle-kit
- Test: `packages/db/test/sharedLibrary.test.ts`

**Interfaces:**
- Consumes: `installLibraries`, `CloudSettings.sharedLibrary` (Task 1).
- Produces:
  - Таблица `shared_versions` (`sharedVersions`): `id text pk`, `appId integer → games.appId notNull`,
    `buildId text notNull`, `path text notNull unique`, `sizeBytes bigint(mode number) notNull`,
    `egsCatalogBuild text`, `prefixProton text` (сборка Proton шаблона; `null` — шаблона нет),
    `runtimes jsonb $type<string[]> notNull default []` (пути `runtimes/…`), `publishedAt timestamptz notNull`,
    `deletingAt timestamptz`, `deleteError text`; уникальный `(app_id, build_id)`.
  - Таблица `shared_runtimes` (`sharedRuntimes`): `appId integer`, `buildId text`, `path text unique`,
    `sizeBytes bigint`, `publishedAt timestamptz`; PK `(app_id, build_id)`. FK на `games` нет: рантаймы Steam
    (1628350 и т.п.) не игры каталога.
  - `installJobs`: `library text enum installLibraries` (null — локально), `sharedSpaceBytes bigint`,
    `sharedGrantedAt timestamptz`; частичный уникальный индекс `install_jobs_active_shared_app_idx` на
    `(app_id)` где `library = 'shared' and state in ('queued','running')`.
  - `sessions.sharedVersionId text → shared_versions.id on delete set null`; индекс `(shared_version_id, created_at)`.
  - `cloudServers.sharedLibrary boolean notNull default false`.
  - `sharedVersionBusy: SQL` — условие по `sharedVersions`: есть сессия с `shared_version_id = id` и
    (`isActive` или `holdsSlot`), **или** версия — свежайшая не удаляемая своей игры и есть сессия этой игры
    в `queued`/`installing`.
  - `evictionCandidates(): Effect<ReadonlyArray<EvictionCandidate>, never, Db>` где
    `EvictionCandidate = { id, appId, buildId, path, sizeBytes, lastLaunchAt: Date | null, publishedAt: Date, stale: boolean }`;
    исключает `deletingAt is not null` и `sharedVersionBusy`; порядок: `stale desc`,
    `coalesce(lastLaunchAt, publishedAt) asc`. `stale` — есть версия той же игры с более поздним `publishedAt`.
    `lastLaunchAt` — `max(sessions.created_at)` по `shared_version_id`.
  - `sharedCloudWorkerIds(): Effect<ReadonlySet<string>, never, Db>` — `workerId` живых
    (`LIVE_CLOUD_STATES`) строк `cloud_servers` с `shared_library = true`.
  - `saveCloudSettings` сохраняет `sharedLibrary`.

- [ ] **Step 1: Тесты** (`DbTest`): `busy covers starting and queued sessions` — версия занята, если на ней
  сессия `starting`; свежая версия занята, если есть `queued`-сессия игры; старая версия той же игры при этом
  не занята. `eviction order: stale first, then oldest launch, never launched by publish time` — три версии
  разных игр + устаревшая: порядок `[stale, launched 10 дней назад, never launched published 5 дней назад,
  launched вчера]`. `excludes deleting versions`. `shared job index allows one active job per app`
  (вторая вставка `library='shared'` того же `appId` на другом `workerId` нарушает
  `install_jobs_active_shared_app_idx`; `done`-задача не мешает). `sharedCloudWorkerIds returns only live
  shared rows`.
- [ ] **Step 2:** `cd packages/db && bun run test -- --timeout=30000 test/sharedLibrary.test.ts` — падают.
- [ ] **Step 3:** Схема, `bunx drizzle-kit generate`, функции из Interfaces.
- [ ] **Step 4:** Тот же прогон и весь `packages/db` — зелёные (`schema.test.ts` тоже).
- [ ] **Step 5:** Commit `feat(db): таблицы общей библиотеки игр`.

### Task 3: Репозиторий общей библиотеки и задачи установки в оркестраторе

**Files:**
- Create: `apps/orchestrator/src/installs/SharedLibraryRepo.ts`, `apps/orchestrator/src/installs/sharedSpace.ts`
- Modify: `apps/orchestrator/src/installs/InstallRepo.ts` (`createJob`, `finish`, `Claim`, `claimNext`),
  `apps/orchestrator/src/installs/InstallDispatcher.ts` (сборка `InstallGame`, ~L420-440)
- Test: `apps/orchestrator/test/installs/sharedLibraryRepo.test.ts`, `apps/orchestrator/test/installs/sharedSpace.test.ts`

**Interfaces:**
- Consumes: таблицы и `evictionCandidates` (Task 2), протокол (Task 1).
- Produces:
  - `SharedVersion = { id, appId, buildId, path, prefixProton: string | null, runtimes: ReadonlyArray<string> }`.
  - `freshVersion(appId: number, egsBuild?: string | null): Effect<SharedVersion | undefined, never, Db>` —
    самая новая по `publishedAt` строка без `deletingAt`, `FOR SHARE`; при `egsBuild` не `null/undefined`
    годится только `buildId === egsBuild || egsCatalogBuild === egsBuild`.
  - `hasDeletingVersion(appId): Effect<boolean, never, Db>`.
  - `lockActiveSharedJob(appId): Effect<{ id, workerId, cancelRequestedAt } | undefined, never, Db>` (`FOR UPDATE`).
  - `mountOf(version: SharedVersion): SharedMount` — `version: ${path}/steamapps`,
    `prefix: prefixProton ? { path: ${path}/prefix, protonBuild } : undefined`, `runtimes: runtimes.map(r => ${r}/steamapps)`.
  - `latestRuntimes(): Effect<ReadonlyArray<string>, never, Db>` — путь самой новой сборки каждого `appId`.
  - `requestSpace(workerId, jobId, sizeBytes)`, `pendingSpace(): Effect<ReadonlyArray<{ jobId, workerId, sizeBytes }>>`
    (running, `library='shared'`, `sharedSpaceBytes` есть, `sharedGrantedAt` нет; старые первыми),
    `grantedRunning(workerId?)`, `inFlightBytes()`, `grant(jobId, now)`, `runningSharedJobs(): Effect<number>`.
  - `deletingVersions()`, `markDeleting(ids, now)`, `removeVersion(id)`, `clearDeleting(id, reason)`,
    `knownPaths(): { versions, runtimes, staging }` (`staging` — id `running`-задач общего хранилища),
    `dropMissing(paths)` (удаляет строки версий и рантаймов с этими путями).
  - `librarySpace(now): Effect<{ freeBytes, totalBytes, usedBytes }, never, Db>` — свежайший (`statsAt` не
    старше 2 мин) снимок воркера из `sharedCloudWorkerIds` с файловой системой `purposes` ∋ `"sharedLibrary"`;
    иначе `sizeGb · 1024³ − Σ sizeBytes версий и рантаймов`.
  - `sharedSpace.ts`: `SHARED_RESERVE_BYTES`; чистая функция
    `planSpace(input: { freeBytes, inFlightBytes, needBytes, deletingCount: number, candidates: ReadonlyArray<EvictionCandidate> }): SpacePlan`,
    `SpacePlan = { _tag: "Grant" } | { _tag: "Evict"; versions: ReadonlyArray<EvictionCandidate>; deficitBytes: number } | { _tag: "Wait"; reason: "deleting" | "full" }`.
    Хватает — `Grant`; есть удаляемые версии — `Wait("deleting")` (место скоро освободится, лишнего не
    вытесняем); иначе берём кандидатов по порядку, пока сумма не покроет дефицит, — `Evict`; всех кандидатов не
    хватает — `Wait("full")` без удаления.
  - `InstallRepo.createJob(workerId, appId, userId, egsCatalogBuild = null, library: "shared" | null = null)`;
    при конфликте для `shared` берёт `lockActiveSharedJob`.
  - `InstallRepo.finish(workerId, jobId, result: { sizeBytes, buildId, shared?: InstallFinished["shared"] }, now)`:
    задача `library='shared'` пишет `shared_versions` (`id` новый uuid, `onConflictDoNothing` по `(app_id, build_id)`)
    и `shared_runtimes` (`onConflictDoNothing`), `gamestore_apps` не трогает. `shared` нет у shared-задачи —
    `fail` с `installErrors.interrupted` (агент без поддержки).
  - `Claim.job.library: "shared" | null`; `InstallDispatcher` для неё шлёт `InstallGame.shared = { runtimes: yield* latestRuntimes() }`
    и `egs.update = false`.

- [ ] **Step 1: Тесты.** `sharedSpace.test.ts`: `grants when free minus in-flight covers need plus reserve`
  (`free 100 GiB, inFlight 30 GiB, need 50 GiB` → `Grant`; `need 51 GiB` → не `Grant`),
  `waits while versions are deleting`, `evicts oldest until deficit covered` (дефицит 25 GiB, кандидаты
  10/10/10 GiB → первые три), `waits full when candidates cannot cover`.
  `sharedLibraryRepo.test.ts`: `freshVersion ignores deleting and stale egs builds`,
  `finish writes shared version and runtimes, not gamestore_apps`, `finish keeps existing version on duplicate build`,
  `librarySpace falls back to sizeGb minus versions without fresh stats`,
  `createJob shared joins existing active shared job`.
- [ ] **Step 2:** `cd apps/orchestrator && bun run test -- --timeout=30000 test/installs` — падают.
- [ ] **Step 3:** Реализация по Interfaces.
- [ ] **Step 4:** Тот же прогон зелёный, старые `install.test.ts` не сломаны.
- [ ] **Step 5:** Commit `feat(orchestrator): репозиторий общей библиотеки и задачи в хранилище`.

### Task 4: Сервис `SharedLibrary`: место, вытеснение, удаление, сверка

**Files:**
- Create: `apps/orchestrator/src/installs/SharedLibrary.ts`
- Modify: `apps/orchestrator/src/main.ts` (слой рядом с `GameDeleter.layer`), `apps/orchestrator/src/agents/AgentHub.ts`
  (`WorkerInfo.sharedLibrary` из `AgentConnect`)
- Test: `apps/orchestrator/test/installs/sharedLibrary.test.ts`

**Interfaces:**
- Consumes: Task 3 целиком; `AgentHub.send`, `AgentHubEvent`.
- Produces: `class SharedLibrary extends Context.Service<SharedLibrary, { handle(event, now), tick(now) }>()("@cg/orchestrator/SharedLibrary")`
  с `static readonly layer`, циклы — как `startLoops` у `GameDeleter`. `WorkerInfo.sharedLibrary?: "ready" | "unavailable"`.
- Поведение:
  - `InstallNeedsSpace` → `requestSpace` (только от `workerId` задачи), этап задачи `space`.
  - `tick`: если сверка не идёт — для каждого `pendingSpace` по порядку `planSpace` с текущими
    `librarySpace`, `inFlightBytes`, числом удаляемых и `evictionCandidates()`. `Grant` → `grant` и
    `PublishInstall` агенту задачи. `Evict` → `markDeleting` и по строке на версию
    `Effect.logWarning("Shared library eviction", { appId, buildId, sizeBytes, lastLaunchAt, deficitBytes, jobId })`.
    `Wait("full")` → один раз на задачу `Effect.logWarning("Shared library full: all versions busy", { jobId, needBytes })`.
    Затем `DeleteSharedVersion` по удаляемым версиям, ещё не доставленным в текущее соединение, первому
    подключённому агенту с `sharedLibrary === "ready"` (учёт доставки как в `GameDeleter`).
  - `Connected` агента с `ready`: каждой его `grantedRunning`-задаче снова `PublishInstall` (агент повтор
    игнорирует); если сверка не идёт и `runningSharedJobs() === 0` — `SweepSharedLibrary` с `knownPaths()`,
    флаг «сверка идёт» до `SharedLibrarySwept` или отключения этого агента.
  - `SharedLibrarySwept` → `dropMissing(missing)`, лог `Shared library swept` с числом удалённых строк.
  - `SharedVersionDeleted` → `removeVersion`, `logInfo`. `SharedVersionDeleteFailed` → `clearDeleting(id, reason)`, `logWarning`.

- [ ] **Step 1: Тесты** (`DbTest` + фейковый хаб из `apps/orchestrator/test/support.ts`):
  `grants space and sends PublishInstall`, `evicts and logs when space is short` (строка версии получает
  `deletingAt`, хаб получил `DeleteSharedVersion`), `resends PublishInstall to a reconnected agent`
  (после `Disconnected`/`Connected` — повторная команда, `inFlightBytes` не удвоился),
  `does not sweep while a shared job runs` (есть `running` shared-задача → нет `SweepSharedLibrary`; после
  её `done` и нового `Connected` — есть), `does not grant while a sweep is in flight`,
  `removes version row on SharedVersionDeleted`.
- [ ] **Step 2:** прогон `test/installs/sharedLibrary.test.ts` — падают.
- [ ] **Step 3:** Реализация; `AgentHub` кладёт `sharedLibrary` из `AgentConnect` в `WorkerInfo`.
- [ ] **Step 4:** прогон зелёный; `bun run check`.
- [ ] **Step 5:** Commit `feat(orchestrator): место и вытеснение в общей библиотеке`.

### Task 5: Планировщик — размещение и установка в общем режиме

**Files:**
- Modify: `apps/orchestrator/src/scheduler/Scheduler.ts` (`placeOne` L404-752, `startInstall` L265-303,
  `Placement`, сборка `StartSession` ~L873)
- Test: `apps/orchestrator/test/scheduler/sharedScheduler.test.ts`

**Interfaces:**
- Consumes: `freshVersion`, `hasDeletingVersion`, `lockActiveSharedJob`, `mountOf`, `createJob(..., "shared")`
  (Task 3); `sharedCloudWorkerIds` (Task 2); `WorkerInfo.sharedLibrary` (Task 4).
- Produces: `Placement.shared?: SharedMount`; `sessions.sharedVersionId` пишется в `place`;
  `startInstall(now, session, eligible, targets, egsCatalogBuild, shared: ReadonlySet<string> = new Set())`.
- Правила в `placeOne`:
  - `sharedMode = sharedCloudWorkerIds()`; `shared` = те из них, у кого `hub.info(id)?.sharedLibrary === "ready"`;
    остальные из `sharedMode` выкидываются из `candidates` в начале прохода.
  - `freshShared = freshVersion(appId, egsInfo ? egsBuildVersion : undefined)`; если есть — `eligible ∩ shared`
    входит в `installed`. Для EGS устаревшая общая версия не даёт ни `installed`, ни `startEgsUpdate`.
  - `place` на сервер из `shared` (шаги a, b) пишет `sharedVersionId = freshShared.id` и
    `Placement.shared = mountOf(freshShared)`.
  - Шаг a: резерв на сервере из `shared` — задача ищется `lockActiveSharedJob(appId)`.
  - Шаг c: сервер из `shared` годится целью, если `!hasDeletingVersion(appId)`; порядок целей не меняется
    (сейчас облачные раньше своих — `cloudFirst`).
  - `startInstall`: если среди `eligible`/`targets` есть сервер из `shared` — сначала `lockActiveSharedJob`;
    под блокировкой есть `freshVersion` → `Retry`; новая задача на цель из `shared` создаётся с `library = "shared"`.
  - `StartSession` получает `...(placement.shared && { shared: placement.shared })`.

- [ ] **Step 1: Тесты** (по образцу `scheduler.test.ts`): `places on any shared server when a fresh version exists`
  (версия есть, сессия ставится на свободный shared-сервер без задачи, `StartSession.shared.version` =
  `games/<appId>/<buildId>/steamapps`, `sessions.shared_version_id` записан);
  `second session joins the shared job and reserves its own server` (две `queued`-сессии одной игры, два свободных
  shared-сервера → одна задача `library='shared'`, у второй сессии `installJobId` та же и резерв на другом сервере);
  `excludes shared-mode server without ready library`; `stale egs shared version triggers a new shared install`;
  `no shared install while a version of the game is deleting`; `prefix omitted from mount when version has no template`.
- [ ] **Step 2:** прогон `test/scheduler` — новые падают.
- [ ] **Step 3:** Реализация по правилам выше.
- [ ] **Step 4:** весь `cd apps/orchestrator && bun run test -- --timeout=30000` зелёный.
- [ ] **Step 5:** Commit `feat(orchestrator): размещение и установка в общую библиотеку`.

### Task 6: Облачные серверы в общем режиме

**Files:**
- Modify: `apps/orchestrator/src/cloud/cloudRows.ts` (`createServer` L285-395), `apps/orchestrator/src/cloud/userData.ts`,
  `apps/orchestrator/src/cloud/CloudScaler.ts` (`tick`)
- Test: `apps/orchestrator/test/cloud/cloudScaler.test.ts`, `apps/orchestrator/test/cloud/userData.test.ts` (создать, если нет)

**Interfaces:**
- Consumes: `CloudSettings.sharedLibrary`, `cloudServers.sharedLibrary`, `WorkerInfo.sharedLibrary`.
- Produces: `userData({ publicUrl, code, publicIp, sharedLibrary?: string })` добавляет
  `--shared-library <nfsExport>`; `createServer` пишет `sharedLibrary = settings.sharedLibrary.enabled` и передаёт адрес.
- `CloudScaler.tick`: строка `booting`/`ready` с `sharedLibrary = true`, агент подключён и
  `hub.info(workerId)?.sharedLibrary !== "ready"` → `failRow` с ошибкой «Общая библиотека недоступна» (дальше
  обычное удаление, как при таймауте загрузки).

- [ ] **Step 1: Тесты:** `userData passes --shared-library when set` / `omits it otherwise`;
  `createServer records shared mode from settings`; `fails a shared-mode server whose agent reports unavailable`;
  `keeps a local-mode server whose agent has no sharedLibrary`.
- [ ] **Step 2:** прогон `test/cloud` — падают.
- [ ] **Step 3:** Реализация.
- [ ] **Step 4:** прогон зелёный.
- [ ] **Step 5:** Commit `feat(orchestrator): облачные серверы в режиме общей библиотеки`.

### Task 7: Агент — конфиг, маркер, статистика, стопка нижних слоёв

**Files:**
- Modify: `apps/agent/src/config.ts` (`sharedLibraryDir`), `apps/agent/src/OrchestratorLink.ts` (поле
  `sharedLibrary` в `AgentConnect`), `apps/agent/src/WorkerMonitor.ts:214-235`, `apps/agent/src/Overlay.ts`,
  `apps/agent/src/DockerClient.ts:271`, места с `layer.lower` (`logs/tails.ts:226`, `PrefixTemplate.ts`)
- Create: `apps/agent/src/SharedLibrary.ts` (пути и проверка маркера)
- Test: `apps/agent/test/config.test.ts`, `apps/agent/test/overlay.test.ts`, `apps/agent/test/sharedLibrary.test.ts`,
  `apps/agent/test/workerMonitor.test.ts`

**Interfaces:**
- Produces:
  - `config.sharedLibraryDir: Option<string>` из `SHARED_LIBRARY_DIR` (пусто — `none`).
  - `SharedLibrary.ts`: `SHARED_MARKER = ".cg-library"`; `sharedStatus(config): "ready" | "unavailable" | undefined`
    (`undefined` без каталога в конфиге); `sharedPath(config, relative): string` (бросает дефект на `..` и
    абсолютный путь); `asGameUser(argv): ReadonlyArray<string>` → `["setpriv","--reuid=1000","--regid=1000","--clear-groups","--",...argv]`.
  - `Overlay.Layer.lower: ReadonlyArray<string>` (верхний первым); `DockerClient` собирает `lowerdir=` через `":"`.
  - `installLayers(config, jobId, runtimes: ReadonlyArray<string> = [])` — apps lower: локальная `steamapps`,
    затем `sharedPath(r)` каждого рантайма.
  - `sessionLayers(config, sessionId, shared?: SharedMount, localProtonBuild?: string)` — apps lower:
    `version`, `prefix` (только при `prefix.protonBuild === localProtonBuild`), рантаймы, локальная `steamapps`.
  - `WorkerMonitor` добавляет файловую систему `["sharedLibrary", dir]`.

- [ ] **Step 1: Тесты:** `reports unavailable without marker`, `reports ready with marker`,
  `sharedPath rejects traversal`, `session layers stack version, prefix, runtimes, local library`,
  `session layers skip prefix built on another Proton`, `install layers add shared runtimes`,
  `docker volume joins lower dirs with colon`, `stats include shared library filesystem`.
- [ ] **Step 2:** `cd apps/agent && bun test` — новые падают.
- [ ] **Step 3:** Реализация; все текущие вызовы с одним `lower` переходят на массив из одного пути.
- [ ] **Step 4:** `cd apps/agent && bun test` зелёный, `bun run check`.
- [ ] **Step 5:** Commit `feat(agent): конфиг и слои общей библиотеки`.

### Task 8: Агент — публикация установки в хранилище

**Files:**
- Create: `apps/agent/src/installer/publish.ts`
- Modify: `apps/agent/src/installer/steam.ts` (`finish`, `start`), `apps/agent/src/installer/egs.ts` (финиш),
  `apps/agent/src/installer/common.ts` (`installReasons` += `"publish"`, `InstallerShape.publish`),
  `apps/agent/src/Installer.ts`, `apps/agent/src/installer/disk.ts` (`treeBytes`), `apps/agent/src/OrchestratorLink.ts`
  (команда `PublishInstall` → `installer.publish(jobId)`)
- Test: `apps/agent/test/installer/publish.test.ts`, `apps/agent/test/installer/steam.test.ts`, `apps/agent/test/installer/egs.test.ts`

**Interfaces:**
- Consumes: `sharedPath`, `asGameUser`, `installLayers(..., runtimes)` (Task 7); `InstallGame.shared`,
  `InstallNeedsSpace`, `InstallFinished.shared` (Task 1).
- Produces:
  - `InstallerShape.publish(jobId: string): Effect<void>` — снимает ожидание текущей задачи; чужой `jobId` и
    повтор — без эффекта.
  - `treeBytes(path): number` — сумма размеров обычных файлов дерева (`lstat`, без перехода по ссылкам).
  - `publish.ts`: `PublishItem = { from: string; to: string }` (абсолютный локальный путь → путь внутри версии);
    `publishVersion(input: { config, jobId, appId, buildId, items: ReadonlyArray<PublishItem>, prefixProton: string | null }): Effect<{ path, sizeBytes, prefix }, Abort>` —
    `mkdir staging/<jobId>/version`, `cp -a` каждого `from` в `to`, сверка `treeBytes` исходников и копии, `mv -T`
    в `games/<appId>/<buildId>`; цель уже есть → `rm -rf` подготовки и успех с существующей; все операции —
    `asGameUser`. `publishRuntime(...)` — то же в `runtimes/<appId>/<buildId>`.
- Поток Steam в общем режиме (`InstallGame.shared` есть): `installLayers(config, jobId, shared.runtimes)` →
  скачивание и `applyPromotion` как сейчас → `ensureTemplate(appId)` → состав: `appmanifest_<appId>.acf`,
  `common/<installdir>` (из плана переноса), `compatdata/<appId>` в `prefix/compatdata/<appId>` при свежем шаблоне,
  `prefixProton = readProtonTool(local steamapps).build`; переносы других `appId` — рантаймы →
  `InstallNeedsSpace{ sizeBytes: Σ treeBytes }`, этап `space`, ждать `publish(jobId)` (без сторожа «stalled») →
  этап `publishing` → `publishRuntime` каждого рантайма, `publishVersion` → удалить локальные копии игры,
  шаблона и рантаймов → `InstallFinished{ sizeBytes, buildId, shared: { path, prefix, runtimes } }`.
  `buildId` неизвестен → `jobId`.
- Поток EGS: как сейчас до переноса в `steamapps/egs/<appName>` и шаблона, затем тот же хвост; в версии —
  `steamapps/egs/<appName>`, `prefixProton = EGS_PROTON_BUILD`.
- Сбой копирования или сверки → `InstallFailed{ reason: "publish" }`, подготовка удаляется.

- [ ] **Step 1: Тесты** (временные каталоги вместо NFS; `asGameUser` в тестах подменяется через `Context.Reference`
  `ShareCommand` с `defaultValue` — запуск argv как есть): `publishes version atomically into games dir`,
  `reuses existing version and removes staging`, `fails publish on size mismatch`,
  `steam shared install waits for PublishInstall before copying` (до `publish` в хранилище пусто, этап `space`
  отправлен), `steam shared install publishes runtimes separately and clears local copies`,
  `waiting for space does not trip the stall watchdog`, `egs shared install publishes egs dir with GE prefix`,
  `local mode install unchanged` (без `shared` ничего не публикуется).
- [ ] **Step 2:** `cd apps/agent && bun test test/installer` — падают.
- [ ] **Step 3:** Реализация.
- [ ] **Step 4:** `cd apps/agent && bun test` зелёный.
- [ ] **Step 5:** Commit `feat(agent): публикация установки в общую библиотеку`.

### Task 9: Агент — сессии с хранилища, удаление версий, сверка

**Files:**
- Modify: `apps/agent/src/supervisor/launch.ts` (`sessionLayers` L362; сама функция — `apps/agent/src/Overlay.ts:101`), `apps/agent/src/supervisor/cleanup.ts:178`,
  `apps/agent/src/egs/EgsGames.ts` (`findEgsGame` с корнем), `apps/agent/src/OrchestratorLink.ts`
- Create: `apps/agent/src/SharedLibraryOps.ts` (сервис команд хранилища)
- Test: `apps/agent/test/supervisor/sharedSession.test.ts`, `apps/agent/test/sharedLibraryOps.test.ts`

**Interfaces:**
- Consumes: `SharedMount`, команды `DeleteSharedVersion`, `SweepSharedLibrary` (Task 1); `sessionLayers`, `sharedPath`, `asGameUser` (Task 7).
- Produces:
  - `launch.ts`: при `StartSession.shared` — `sessionLayers(config, id, shared, localProtonBuild)`, где
    `localProtonBuild` = `EGS_PROTON_BUILD` для EGS, иначе `readProtonTool(local steamapps)?.build`; поиск EGS-игры
    идёт по `sharedPath(shared.version)/egs`.
  - `cleanup.ts`: после сессии с `shared` шаблон не строится (`templates.ensure` не вызывается). Сессию,
    подхваченную после перезапуска агента (`supervisor/adopt.ts`), отдельно не помечаем: `ensure` и так
    пропускает игру, которой нет в локальной библиотеке; `keepStopped` нижние слои не трогает.
  - `class SharedLibraryOps extends Context.Service<…>()("@cg/agent/SharedLibraryOps")` с
    `deleteVersion(versionId, path)` (`mv` в `trash/<versionId>`, `rm -rf`, отчёт `SharedVersionDeleted`/`…Failed`)
    и `sweep(keep)` (папки `games/*/*`, `runtimes/*/*` не из `keep*` → `trash/sweep-<uuid>/…`; `staging/*` не из
    `keepStaging` → удалить; `trash/*` → удалить; отчёт `SharedLibrarySwept{ missing }` — пути из `keep*`, которых нет).
    Без `sharedLibraryDir` команды игнорируются с `logWarning`.

- [ ] **Step 1: Тесты:** `shared session mounts version above local library`, `shared session skips template after stop`,
  `egs shared session finds game in version dir`, `deleteVersion moves to trash and reports deleted`,
  `deleteVersion reports failure when path is missing`, `sweep trashes unknown dirs and reports missing known`,
  `sweep keeps staging of running jobs`.
- [ ] **Step 2:** `cd apps/agent && bun test` — новые падают.
- [ ] **Step 3:** Реализация, команды подключены в `OrchestratorLink` рядом с `DeleteGame`.
- [ ] **Step 4:** `cd apps/agent && bun test` зелёный.
- [ ] **Step 5:** Commit `feat(agent): сессии, удаление и сверка общей библиотеки`.

### Task 10: Деплой — `install.sh`, compose, документация

**Files:**
- Modify: `deploy/worker/install.sh`, `deploy/compose.worker.yaml`, `deploy/README.md` (раздел облачных
  серверов Selectel), `docs/architecture/state-writers.md`,
  `docs/architecture.md` (строка про общую библиотеку)
- Test: `deploy/test/installScript.test.ts`

**Interfaces:**
- Consumes: флаг из `userData` (Task 6), `SHARED_LIBRARY_DIR` агента (Task 7).
- Produces:
  - `install.sh --shared-library <export>`: проверка формы адреса (та же, что `NFS_EXPORT_RE`), нет `mount.nfs` →
    `apt-get install -y nfs-common`, `mkdir -p /srv/cg/shared-library`, строка в `/etc/fstab` (идемпотентно, по
    точке монтирования) с опциями из Global Constraints, `mount /srv/cg/shared-library`, в `.env`
    `SHARED_LIBRARY_DIR=/srv/cg/shared-library`. Сбой монтирования не валит установку: агент сам сообщит
    `unavailable`. В тексте `--dry-run` — шаг монтирования.
  - compose: агенту `SHARED_LIBRARY_DIR: ${SHARED_LIBRARY_DIR:-}` и bind
    `${SHARED_LIBRARY_DIR:-/srv/cg/shared-library}` → тот же путь, `create_host_path: true`,
    `bind.propagation: rslave` (NFS, смонтированный после старта контейнера, тоже виден).
  - Документация: ручная подготовка из спеки (тикет квоты, share network на `cg`, Fast 1 ТБ, правило на
    10.77.0.0/24, маркер и папки `games/ runtimes/ staging/ trash/` от uid 1000, адрес в админку), порядок
    выката: сначала оркестратор и api, потом агенты, галочка — последней.

- [ ] **Step 1: Тесты:** `dry run shows shared library mount`, `rejects malformed shared library export`,
  `writes SHARED_LIBRARY_DIR when flag given`, `fstab line is added once on rerun`.
- [ ] **Step 2:** `bun test deploy/test` — падают.
- [ ] **Step 3:** Реализация и документация.
- [ ] **Step 4:** `bun test deploy/test` зелёный; `docker compose -f deploy/compose.worker.yaml config` без ошибок.
- [ ] **Step 5:** Commit `feat(deploy): монтирование общей библиотеки на облачных серверах`.

### Task 11: api — настройки, статусы игр, админка

**Files:**
- Modify: `apps/api/src/admin/cloud.ts` (`updateCloudSettings`, строки серверов), `apps/api/src/admin/games.ts`
  (`list`, новый `deleteShared`), `apps/api/src/library/CloudRepo.ts:41-43`, `apps/api/src/library/GameService.ts:319-321`
- Test: `apps/api/test/admin/cloud.test.ts`, `apps/api/test/admin/games.test.ts`, тест `CloudRepo`/`GameService`
  в зеркальной папке `apps/api/test/library/`

**Interfaces:**
- Consumes: Task 1 (контракты), Task 2 (`sharedVersionBusy`, таблицы).
- Produces:
  - `cloudStatuses`: игра `Ready`, если есть строка `shared_versions` без `deletingAt`.
  - `GameService`: размер — максимум из `gamestore_apps` и `shared_versions`.
  - `admin.games.list.shared`: `null`, если галочка выключена и строк нет; иначе `usedBytes`/`totalBytes` из того
    же расчёта, что `librarySpace` (свежие статы или `sizeGb`), версии с последним запуском и числом запусков по
    `sessions.shared_version_id`, `activeSessions` — сессии `isActive`, `stale` — есть более новая версия игры.
  - `admin.games.deleteShared(versionId)`: под `FOR UPDATE` строки версии; нет → `notFound`;
    `sharedVersionBusy` → `inUse`; иначе `deletingAt = now`, `deleteError = null` → `started`.
  - `admin.cloud.get`: `sharedLibrary` у строк серверов.

- [ ] **Step 1: Тесты:** `updates shared library settings`, `rejects enabling without export`,
  `lists shared library with used and total`, `deleteShared refuses a busy version`,
  `deleteShared marks a free version`, `game is ready when only a shared version exists`.
- [ ] **Step 2:** `cd apps/api && bun run test -- --timeout=30000 test/admin test/library` — падают.
- [ ] **Step 3:** Реализация.
- [ ] **Step 4:** тот же прогон зелёный.
- [ ] **Step 5:** Commit `feat(api): общая библиотека в настройках облака и админке игр`.

### Task 12: web — блок облака, группа «Общая библиотека», этапы установки

**Files:**
- Modify: `apps/web/src/features/admin/CloudPanel.tsx` (галочка у L235-244, поля L76-152),
  `apps/web/src/features/admin/CloudServersList.tsx` (пометка режима), `apps/web/src/features/admin/GamesTab.tsx`,
  `apps/web/src/features/admin/DeleteGameCell.tsx` (вариант для версии), подписи этапов установки
  (где перечислены `downloading`/`moving` — `adminFormat.ts` или `InstallsTab.tsx`)
- Create: `apps/web/src/features/admin/SharedLibraryTable.tsx`
- Test: `apps/web/test/features/admin/adminCloud.test.tsx`, `apps/web/test/features/admin/adminGames.test.tsx`,
  `apps/web/test/features/admin/adminInstalls.test.tsx`

**Interfaces:**
- Consumes: `CloudSettings.sharedLibrary`, `AdminGames.shared`, `admin.games.deleteShared`, `AdminCloudServer.sharedLibrary`,
  этапы `space`/`publishing` (Task 1).
- Produces: в `CloudPanel` галочка «Общая библиотека игр», под ней поля «Адрес хранилища (NFS)» и «Объём, ГБ»;
  галочка неактивна при пустом адресе; подпись «Действует на новые серверы». В строке облачного сервера
  метка «общая библиотека». В «Играх» группа «Общая библиотека» с шапкой «занято X из Y ГБ» и колонками: игра,
  версия, размер, последний запуск, запусков, в сессиях, «устарела», кнопка «Удалить» (ответ `inUse` — «игра в
  сессии»).

- [ ] **Step 1: Тесты:** `shared library checkbox disabled without export`, `saves shared library settings`,
  `shows shared library group with usage`, `delete shared version shows in-use message`,
  `install stage space has label`.
- [ ] **Step 2:** `cd apps/web && bun run test` — падают.
- [ ] **Step 3:** Реализация (правила слоёв `apps/web/src/features/README.md`).
- [ ] **Step 4:** `cd apps/web && bun run test` зелёный.
- [ ] **Step 5:** Commit `feat(web): общая библиотека в админке`.

### Task 13: Финальные проверки

- [ ] **Step 1:** Из корня: `bun run check`, `bun run lint`, `bun run fmt` до чистого `bun run fmt:check`.
- [ ] **Step 2:** Тесты пакетов: `packages/rpc`, `packages/db`, `apps/orchestrator`, `apps/api`
  (`bun run test -- --timeout=30000`), `apps/agent`, `apps/web` (`bun run test`), `bun test deploy/test` — всё зелёное.
- [ ] **Step 3:** Commit правок формата, если были: `chore: формат`.
