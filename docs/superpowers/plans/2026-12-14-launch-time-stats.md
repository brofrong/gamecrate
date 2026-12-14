# Статистика времени до игры — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** вкладка админки «Запуски»: сводка (медиана и p90 по фазам и этапам до появления окна
игры) и список последних запусков с разбивкой, на точных отметках смены состояния сессии.

**Architecture:** триггер Postgres пишет `session_state_marks` на каждый переход
`sessions.state`. api читает отметки состояний, этапов запуска, этапов установки задачи сессии
и облачный сервер, на котором сессия оказалась; чистая функция строит из этого фазы запуска,
вторая считает сводку. Новый RPC `admin.launches.list`, вкладка web.

**Tech Stack:** Bun, Effect 4, drizzle + Postgres 18, React, `effect/rpc`, bun:test + happy-dom.

**Spec:** `docs/superpowers/specs/2026-12-14-launch-time-stats-design.md`

## Global Constraints

- Правила `CLAUDE.md`: границы пакетов, Effect-стиль (репозиторий — функции с `Db`, ошибки БД —
  `orDie`), комментарии по-русски только «почему», без `any`/`@ts-ignore`, версии точные.
- Миграции только через drizzle-kit: таблица — `bunx drizzle-kit generate`, триггер —
  `bunx drizzle-kit generate --custom --name session_state_marks_trigger`; готовые файлы руками
  после генерации правим только в custom-файле (он для этого и создаётся).
- Новый RPC добавляется **в конец** `AdminRpcs` (порядок методов не переставлять).
- В статистику попадают только сессии, у которых есть хотя бы одна строка
  `session_state_marks` (старые — нет).
- Успех = есть отметка этапа `visible`; «до игры» = `visible.at − sessions.created_at`.
- Фазы и подписи: `queue` «Очередь», `cloud` «Запуск сервера (облако)», `install` «Установка»,
  `afterInstall` «После установки», `launch` «Запуск игры».
- Порог: фаза/этап входит в медиану и p90, если в запуске длились суммарно ≥ 5 000 мс; «до игры» —
  по всем успешным. Строка с `count < 3` — цифры серым.
- Периоды: `day` 24 ч, `week` 7 дней, `month` 30 дней от «сейчас» по `sessions.created_at`.
  Список — 50 последних по `created_at desc` после фильтров.
- **Ruling (отклонение от спеки):** облако считается пересечением первой очереди с
  `[cloud_servers.created_at, ready_at]` без условия «сервер создан после нажатия» — сервер,
  созданный до нажатия и ещё не готовый, человек тоже ждал; созданный и готовый до нажатия даёт
  пустое пересечение сам. Стоимость ошибки — ноль: результат совпадает во всех остальных случаях.
- Коммиты: `тип(область): …` по-русски, с `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. Запуск ещё идёт (нет `visible` и нет конечного состояния) — в списке «идёт», не в сводке и
   не в «не дошли».
2. Старые сессии без отметок состояний не попадают никуда, даже с отметками этапов.
3. Откат размещения `starting → queued → starting` — фазы повторяются, в сводке суммируются.
4. Сессия присоединилась к чужой уже идущей установке — этапы установки обрезаются по отрезку
   `installing` этой сессии.
5. Облачный сервер поднимался для другого и достался сессии позже — облако только в пересечении,
   остальное — очередь; сессия на обычном сервере облака не имеет вовсе.

Тесты на каждый пункт — в задачах 2 и 3.

---

### Task 1: Таблица `session_state_marks` и триггер

**Files:**
- Modify: `packages/db/src/schema/sessions.ts` (рядом с `sessionStageMarks`)
- Modify: `packages/db/src/index.ts` (экспорт, если схема не реэкспортируется целиком — проверить)
- Create (генерация): `packages/db/migrations/<ts>_session_state_marks/…`,
  `packages/db/migrations/<ts>_session_state_marks_trigger/migration.sql`
- Create: `packages/db/test/sessionStateMarks.test.ts`
- Modify: `docs/architecture/state-writers.md` (строка в таблице сессий: триггер пишет
  `session_state_marks`)

**Interfaces:**
- Produces: `sessionStateMarks` (drizzle-таблица) из `@cg/db`: `id serial pk`, `sessionId text`
  FK → `sessions.id` `on delete cascade`, `state text enum sessionStates`, `at timestamptz not null`;
  индекс `session_state_marks_session_at_idx (session_id, at)`.

- [ ] **Step 1: Тесты** в `packages/db/test/sessionStateMarks.test.ts` (по образцу
  `sessions.test.ts`: `insertUser`/`insertGame`, `DbTest`):
  - `insert of a session writes a queued mark at created_at` — insert с
    `createdAt = new Date("2026-12-01T10:00:00Z")` → одна строка `{state: "queued", at: тот же момент}`.
  - `state change writes a mark, other updates do not` — update `state: "installing"` → 2 строки;
    update `clientSeenAt`/`queueCloudSince` → всё ещё 2; update `state: "installing"` (то же) → 2.
  - `repeated states are kept in order` — queued → installing → queued → starting → queued →
    starting → playing → ended: 8 строк, `state` в этом порядке по `(at, id)`.
  - `marks are deleted with the session` — delete сессии → 0 строк.
- [ ] **Step 2:** `cd packages/db && bun run test -- test/sessionStateMarks.test.ts --timeout=30000`
  Expected: FAIL (нет экспорта `sessionStateMarks`).
- [ ] **Step 3:** таблица в схеме (комментарий: пишет триггер, не код; зачем — статистика
  «Запуски»), `bunx drizzle-kit generate --name session_state_marks`, затем
  `bunx drizzle-kit generate --custom --name session_state_marks_trigger` и в custom-файл:
  функция `session_state_mark()` — `INSERT INTO session_state_marks (session_id, state, at)
  VALUES (NEW.id, NEW.state, CASE WHEN TG_OP = 'INSERT' THEN NEW.created_at ELSE clock_timestamp() END)`;
  триггеры `session_state_mark_insert_trigger AFTER INSERT` и
  `session_state_mark_update_trigger AFTER UPDATE … WHEN (OLD.state IS DISTINCT FROM NEW.state)`,
  разделители `--> statement-breakpoint` как в `20261208182601_session_share_notify`.
- [ ] **Step 4:** тот же запуск → PASS; весь `cd packages/db && bun run test -- --timeout=30000` → PASS.
- [ ] **Step 5:** строка в `docs/architecture/state-writers.md`; коммит
  `feat(db): отметки смены состояния сессии для статистики запусков`.

### Task 2: Фазы запуска и сводка (чистые функции)

**Files:**
- Create: `apps/api/src/admin/launchTimeline.ts`
- Create: `apps/api/test/admin/launchTimeline.test.ts`

**Interfaces:**
- Consumes: типы `SessionState`, `SessionStage`, `InstallStage` из `@cg/db`; типы ответа из
  Task 3 (`AdminLaunch`, `AdminLaunchSummary`, `AdminLaunchPhase`) — Task 3 Step 1 объявляет их
  первым делом, эта задача их импортирует из `@cg/rpc`. **Порядок:** выполнить Task 3 Step 1
  (схемы RPC) до этой задачи.
- Produces:
  ```ts
  export type LaunchFacts = {
    readonly sessionId: string; readonly appId: number; readonly gameName: string;
    readonly user: string; readonly createdAt: Date; readonly failReason: string | null;
    readonly states: ReadonlyArray<{ readonly state: SessionState; readonly at: Date }>; // по (at, id)
    readonly stages: ReadonlyArray<{ readonly stage: SessionStage; readonly at: Date }>; // по at
    readonly installStages: ReadonlyArray<{ readonly stage: InstallStage; readonly at: Date }>;
    readonly cloud: { readonly createdAt: Date; readonly readyAt: Date | null } | null;
  };
  export const MIN_PHASE_MS = 5_000;
  export function launchTimeline(f: LaunchFacts, now: Date): AdminLaunch;
  export function summarize(launches: ReadonlyArray<AdminLaunch>): AdminLaunchSummary;
  ```

Алгоритм `launchTimeline` (решения, которых нет в спеке):
1. `end` = `visible.at`, если есть; иначе `at` первой отметки `stopping`/`ended`/`failed`; иначе `now`.
2. Отрезки из `states`: каждая отметка до следующей (последняя — до `end`), всё после `end` отбрасывается.
   Состояние → фаза: `queued` до первого `installing`/`starting` — `queue`; `queued` сразу после
   `installing` — `afterInstall`; `queued` после `starting` (откат) — `queue`; `installing` — `install`;
   `starting`/`playing`/`idle_warning`/`disconnected` — `launch`; `stopping`/`ended`/`failed` — конец.
3. Соседние одинаковые фазы сливаются.
4. Облако: в **первом** отрезке `queue` пересечение с `[cloud.createdAt, cloud.readyAt ?? end]`
   превращается в `cloud` (до него и после — `queue`, пустые отрезки выкидываются).
5. Этапы запуска: отметки `stages` кроме `visible`, каждая до следующей или до `end`, обрезанные
   по `end`; длительность ≤ 0 — выкинуть.
6. Этапы установки: отметка до следующей отметки или до конца последнего отрезка `install`,
   обрезанная по `[начало первого install, конец последнего install]`; ≤ 0 — выкинуть.
7. `outcome`: есть `visible` → `played`; есть конечная отметка: `failed` или `failReason !== null`
   → `failed`, иначе `gaveUp`; нет — `inProgress`. `brokeAt` (только `failed`/`gaveUp`):
   последняя фаза; `stage` — последний этап запуска для `launch`, последний этап установки для
   `install`, иначе `null`. `totalMs = end − createdAt`. `withInstall` — есть фаза `install`.

`summarize`: только `played`. `toPlay` — медиана/p90/count по `totalMs`. Строки в порядке:
`queue`, `cloud`, `install` + этапы установки в порядке `installStages`, `afterInstall`,
`launch` + этапы запуска в порядке `sessionStages`; для каждой — суммы по запуску, в выборку
только ≥ `MIN_PHASE_MS`; строки с `count = 0` не выводятся. Перцентиль — линейная интерполяция
как `percentile_cont`, округление до мс. `notPlayed` = `failed` + `gaveUp`, `finished` =
`played` + `notPlayed`, `topBreak` — самая частая пара `brokeAt` (ничья — та, что раньше по
порядку строк) или `null`.

- [ ] **Step 1: Тесты** (`launchTimeline.test.ts`, хелпер `at(sec)` от фиксированного начала):
  - `queue then launch until visible` — queued 0, starting 30, stages computer 31/steam 40/visible 100
    → фазы `[queue 30 000, launch 70 000]`, `totalMs 100 000`, `outcome "played"`,
    этапы запуска `computer 9 000`, `steam 60 000`.
  - `cloud splits the first queue` — queued 0, starting 300; cloud created −60, ready 200 →
    `[cloud 200 000, queue 100 000, launch …]`.
  - `cloud for another server is absent` — `cloud: null` → только `queue`.
  - `install, after install, launch` — queued 0, installing 10, queued 400, starting 405, visible 500;
    install stages preparing 5 (до начала отрезка), downloading 100, moving 350 → фазы
    `queue 10 000, install 390 000, afterInstall 5 000, launch 95 000`; этапы установки
    `preparing 90 000` (обрезан по 10), `downloading 250 000`, `moving 50 000`.
  - `rollback repeats phases` — queued 0, starting 10, queued 20, starting 30, visible 40 →
    `[queue 10 000, launch 10 000, queue 10 000, launch 10 000]`.
  - `playing without visible then ended is gaveUp at the launch stage` — …starting 10, stages
    computer 11/loading 20, playing 25, ended 60 → `outcome "gaveUp"`, `brokeAt {phase:"launch",
    stage:"loading"}`, `totalMs 60 000`.
  - `failed with reason` — queued 0, installing 5, failed 50, `failReason "Не удалось установить игру"`,
    install stage downloading 6 → `outcome "failed"`, `brokeAt {phase:"install", stage:"downloading"}`.
  - `in progress` — queued 0, installing 5, `now` = 100 → `outcome "inProgress"`, `totalMs 100 000`.
  - `summarize`: три `played` с `queue` 2 000 / 10 000 / 20 000 и `launch` 60/70/80 с →
    строка `queue` `count 2`, медиана 15 000; `launch` медиана 70 000, p90 78 000;
    `inProgress` не влияет; два `gaveUp` на `install/downloading` и один `failed` на `launch/steam`
    → `notPlayed 3`, `topBreak {phase:"install", stage:"downloading", count:2}`.
- [ ] **Step 2:** `cd apps/api && bun run test -- test/admin/launchTimeline.test.ts --timeout=30000` → FAIL.
- [ ] **Step 3:** реализация в `launchTimeline.ts`.
- [ ] **Step 4:** тот же запуск → PASS.
- [ ] **Step 5:** коммит `feat(api): фазы запуска и сводка времени до игры`.

### Task 3: RPC `admin.launches.list` и чтение из базы

**Files:**
- Create: `packages/rpc/src/admin/launches.ts`; Modify: `packages/rpc/src/admin/index.ts`
  (экспорты + `launches.list` в конец `AdminRpcs`)
- Create: `apps/api/src/admin/launches.ts`; Modify: `apps/api/src/admin/rpc.ts`
- Create: `apps/api/test/admin/launches.test.ts`

**Interfaces:**
- Produces (`@cg/rpc`):
  ```ts
  AdminLaunchPhase = Schema.Literals(["queue","cloud","install","afterInstall","launch"])
  AdminLaunchesQuery = Struct({ period: Literals(["day","week","month"]),
    install: optional(Literals(["with","without"])), store: optional(Literals(["steam","epic","own"])),
    appId: optional(Int) })
  AdminLaunchStep = Struct({ phase: AdminLaunchPhase, stage: NullOr(String) })
  AdminLaunch = Struct({ sessionId, appId: Int, gameName, user: String, createdAt: String,
    outcome: Literals(["played","gaveUp","failed","inProgress"]), failReason: NullOr(String),
    brokeAt: NullOr(AdminLaunchStep), totalMs: Int, withInstall: Boolean,
    phases: Array(Struct({ phase, startedAt: String, ms: Int })),
    launchStages: Array(Struct({ stage: String, ms: Int })),
    installStages: Array(Struct({ stage: String, ms: Int })) })
  AdminLaunchStat = Struct({ medianMs: Int, p90Ms: Int, count: Int })
  AdminLaunchSummary = Struct({ toPlay: NullOr(AdminLaunchStat),
    rows: Array(Struct({ phase: AdminLaunchPhase, stage: NullOr(String), ...AdminLaunchStat })),
    notPlayed: Int, finished: Int, topBreak: NullOr(Struct({ ...AdminLaunchStep, count: Int })) })
  AdminLaunches = Struct({ summary: AdminLaunchSummary, launches: Array(AdminLaunch),
    games: Array(Struct({ appId: Int, name: String })) })   // игры с запусками за период — для фильтра
  launchesRpcs.list = Rpc.make("admin.launches.list", { payload: AdminLaunchesQuery, success: AdminLaunches })
  ```
  (`Schema.Literals`/`Schema.Literal` — как принято в соседних файлах `packages/rpc/src/admin/`.)
- Produces (api): `adminLaunchesList(query): Effect<AdminLaunches, never, Db>` в
  `apps/api/src/admin/launches.ts`.

- [ ] **Step 1: Схемы RPC** (до Task 2 — она их импортирует), `bun run check` → без ошибок.
- [ ] **Step 2: Тест** `apps/api/test/admin/launches.test.ts` (каркас — `test/admin/logs.test.ts`:
  `RpcTest.makeClient(AdminRpcs)`, фейковый `BetterAuth`). Хелпер `seedLaunch` вставляет сессию с
  `createdAt` и **заменяет** отметки триггера своими (`delete from session_state_marks where
  session_id = …`, затем insert), плюс `session_stage_marks`, при необходимости `install_jobs`
  (+`install_stage_marks`) с `workerId`, `workers` и `cloud_servers` с `workerId`. Времена — от
  `Date.now() − 2 ч`, чтобы попадать в `day`. Сценарии:
  - `old sessions without state marks are skipped` — сессия только со stage marks → `launches []`.
  - `cloud is taken from the server the session landed on` — сессия на воркере облачного сервера →
    фаза `cloud`; вторая сессия того же периода на обычном воркере → без `cloud`.
  - `install stages come from the session's job` — сессия с `installJobId`, у задачи отметки
    этапов → `installStages` непусты, `withInstall true`.
  - `filters` — Steam-игра `appId 570`, Epic `EGS_APP_ID_MIN + 1`, своя `OWN_APP_ID_MIN + 1`:
    `store: "epic"` → только Epic; `install: "without"` → без установки; `appId: 570` → только она;
    сессия 3 дня назад не видна в `day`, видна в `week`; `games` перечисляет игры периода.
  - `player role is rejected` — как в `logs.test.ts`.
- [ ] **Step 3:** `cd apps/api && bun run test -- test/admin/launches.test.ts --timeout=30000` → FAIL.
- [ ] **Step 4: Реализация** `adminLaunchesList`: один SQL по `sessions` за период с
  `exists (select 1 from session_state_marks …)`, фильтрами (магазин — диапазоны `EGS_APP_ID_MIN`/
  `OWN_APP_ID_MIN` из `@cg/rpc`) и join `games`/`user`; отметки состояний, этапов, этапов установки
  (`install_stage_marks` по `sessions.install_job_id`) и облачный сервер
  (`cloud_servers.worker_id = coalesce(install_jobs.worker_id, sessions.worker_id,
  sessions.reserved_worker_id)`) — отдельными запросами по списку id или `json_agg`, на выбор
  исполнителя. Затем `launchTimeline` для каждой, фильтр `install` по `withInstall`,
  `summarize`, список — 50 первых по `createdAt desc`. Ошибки БД — `Effect.orDie`.
  Подключить в `rpc.ts`: `"admin.launches.list": (query) => adminLaunchesList(query)`.
- [ ] **Step 5:** тот же запуск → PASS; `cd apps/api && bun run test -- --timeout=30000` → PASS.
- [ ] **Step 6:** коммит `feat(api): RPC статистики запусков для админки`.

### Task 4: Вкладка «Запуски» в админке

**Files:**
- Create: `apps/web/src/features/admin/LaunchesTab.tsx` (при росте — вынести полосу в
  `LaunchBar.tsx`)
- Modify: `apps/web/src/features/admin/rpc.ts`, `apps/web/src/features/admin/index.ts`,
  `apps/web/src/routes/admin.tsx` (`["launches", "Запуски"]` сразу после `"sessions"`)
- Create: `apps/web/test/features/admin/adminLaunches.test.tsx` (образец —
  `adminInstalls.test.tsx`)

**Interfaces:**
- Consumes: `AdminLaunches`, `AdminLaunchesQuery` из `@cg/rpc`; подписи этапов — `launchSteps`,
  `installSteps` из `@/features/session` (через его `index.ts`); этапов `space` и `publishing` там
  нет — локально «Ждём место в общей библиотеке» и «Публикуем в общую библиотеку»; этапы,
  которых нет ни там, ни там, — сырым именем.
- Produces: `LaunchesTab` из `features/admin/index.ts`; `adminLaunchesAtom` в `rpc.ts`
  (`Atom.family` по ключу запроса, как соседние семейства).

Вид — макет из спеки: переключатель периода (по умолчанию `week`), селекты «С установкой / Без»,
«Steam / Epic / Свои», «Игра» (из `games`), кнопка «Обновить»; строка «До игры: медиана … ·
плохие 10% … · N запусков» (нет `toPlay` — «Пока нет запусков, дошедших до игры»); строка «Не дошли
до игры: N из M · чаще на «Фаза → этап» (k)» (только при `notPlayed > 0`); таблица строк сводки
(этапы с отступом под своей фазой; `count < 3` — цифры `text-brand-text/40`); список запусков:
дата, игра, пользователь, полоса фаз (ширина ∝ `ms`, цвет на фазу), итог (`m:ss` / `ч:мм:сс`) или
«не дождался · Фаза → этап» / «ошибка: причина» / «идёт»; клик раскрывает фазы по порядку с
началом и длительностью, под «Установкой» и «Запуском игры» — их этапы. Формат длительности —
из `adminFormat.ts`, если там есть подходящий, иначе добавить туда.

- [ ] **Step 1: Тесты** `adminLaunches.test.tsx` (мок RPC как в `adminInstalls.test.tsx`):
  - `shows the to-play summary and phase rows` — ответ с `toPlay {medianMs: 220 000, p90Ms: 730 000,
    count: 18}` → текст «медиана 3:40», «плохие 10% 12:10», «18 запусков»; строки «Очередь»,
    «Скачиваем игру».
  - `shows the not-played line` — `notPlayed 3, finished 21, topBreak {install, downloading, 2}` →
    «Не дошли до игры: 3 из 21» и «Установка → Скачиваем игру».
  - `launch row expands into phases` — клик по строке запуска → видны «Запуск сервера (облако)» и
    длительности фаз.
  - `failed and in-progress labels` — «ошибка: Не удалось установить игру», «идёт».
  - `filter change re-queries` — выбор «Epic» → следующий запрос с `store: "epic"`.
- [ ] **Step 2:** `cd apps/web && bun run test test/features/admin/adminLaunches.test.tsx` → FAIL.
- [ ] **Step 3:** реализация вкладки, атома, вкладки в `admin.tsx`.
- [ ] **Step 4:** тот же запуск → PASS; `cd apps/web && bun run test` → PASS (в том числе
  `test/features/importRules.test.ts`).
- [ ] **Step 5:** коммит `feat(web): вкладка «Запуски» — время до игры по фазам`.

### Task 5: Общая проверка

- [ ] `bun run check`, `bun run lint`, `bun run fmt` до чистого `bun run fmt:check` → без ошибок.
- [ ] Тесты `packages/db`, `apps/api`, `apps/orchestrator` (триггер на `sessions` касается и его
  тестов: `cd apps/orchestrator && bun run test -- --timeout=30000`), `apps/web` → PASS.
- [ ] Коммит правок формата, если были: `chore: формат`.
