# Логи в админке — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** всё, что делают агенты, Steam, загрузка облачного сервера и оркестратор, пишется в одну
таблицу Postgres на главном и смотрится во вкладке «Логи» админки — в том числе когда сервера уже нет.

**Architecture:** агент ставит дополнительный Effect Logger и хвосты файлов Steam / вывода
контейнеров, всё копит в ограниченном буфере и шлёт пачками отдельным RPC `agent.logs` по
существующему WebSocket; оркестратор маскирует и пишет строки в таблицу `logs`, туда же — свой
Logger (очередь + пакетная запись) и консоль облачного сервера из Selectel (при `ready` и перед любым
удалением, после «дошли логи» от агента). Админка (api) читает таблицу через `admin.logs.list`;
оркестратор раз в сутки чистит по сроку и по объёму.

**Tech Stack:** Bun, Effect 4.0.5 (`Logger.make`, `Logger.layer(..., { mergeWithExisting: true })`,
`effect/rpc`), drizzle + Postgres (`@effect/sql-pg`), Docker Engine API (logs follow/timestamps),
Selectel Nova `os-getConsoleOutput`, React + TanStack Router + `@effect/atom-react` (web).

**Spec:** `docs/superpowers/specs/2026-12-07-central-logs-design.md` — читать вместе с планом.

## Global Constraints

- Работать только в worktree `~/.t3/worktrees/imt-cloud-gaming/central-logs`, ветка
  `feat/central-logs`; не пушить, не деплоить, никуда не ssh. В worktree нет `node_modules` —
  первым делом `bun install` в корне worktree.
- Тесты:
  - оркестратор — из `apps/orchestrator`:
    `TEST_DATABASE_URL=postgres://cg:cg@127.0.0.1:5442/cloud_gaming bun test [файл]`;
  - агент — `cd apps/agent && bun test [файл]`; web — `cd apps/web && bun test [файл]`;
  - `packages/db`, `packages/rpc`, `apps/api` — `bun run test [файл]` в пакете (скрипт
    `bun test --env-file=../../.env`, у rpc — `bun test`);
  - в конце каждой задачи — `bun run check` в корне.
- Форматирование: `bun fmt <файлы>` только по файлам, которые меняет задача, весь репозиторий — никогда.
  Эти файлы уже не отформатированы на HEAD — в них форматировать руками только свои строки, `bun fmt`
  не запускать: `apps/web/src/components/Player.tsx`, `apps/orchestrator/src/cloud/CloudScaler.ts`,
  `apps/orchestrator/test/cloudScaler.test.ts`, `apps/orchestrator/test/support.ts`,
  `apps/orchestrator/src/config.ts`.
- Миграция — `cd packages/db && bunx drizzle-kit generate --name logs` (скрипта в package.json нет).
- Комментарии и JSDoc — по-русски, как в соседнем коде; коммиты по-русски `feat(...)`/`fix(...)`, тело
  оканчивается строкой `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Совместимость в обе стороны: новый агент ↔ старый оркестратор (нет `agent.logs` → агент молча
  перестаёт слать логи до переподключения) и старый агент ↔ новый оркестратор (нет `capabilities` →
  ему не шлётся `FlushLogs`, удаление сервера не ждёт логов). Новый `_tag` в `AgentReport` не вводить.
- Отправка логов — «как получится»: никогда не блокирует и не роняет агента, `agent.report`, запуск
  сессий, установки и тик скейлера.
- Секреты не логировать и не хранить: маскирование `maskSecrets` на агенте **и** при приёме в
  оркестраторе (JWT `eyJ…`/refresh-токены Steam `eyA…`, `Bearer …`, `cgw_…`, `password=`/`token=`/
  JSON-ключи с секретами, точные значения секретных переменных агента и `PASSWD` контейнера сессии).
- Уровни: от Info и выше (`Debug`/`Trace` — нет). Числа (спека «порядок»): буфер агента 20 000 строк /
  8 МБ, пачка 1 с / 500 строк, строка 8 КБ, потолок 200 строк/с на файл/контейнер и 500 строк/с на
  сервер, хвост прошлого запуска 200 строк, ожидание досылки 30 с, хранение 30 дней (`container` — 7),
  предел 20 ГБ (сначала удаляется `container`).
- Память оркестратора `mem_limit: 256m`: очередь логгера оркестратора ≤ 5000 строк / 2 МБ, при сбое БД
  строки выбрасываются, без повторов.

## Review Focus

1. **Старый оркестратор (srv5 до деплоя) и новый агент на облачном сервере** — `agent.logs`
   отвечает дефектом `Unknown request tag`: соединение и `agent.report` живут, агент одно
   предупреждение в консоль и больше не шлёт до переподключения, буфер не растёт сверх предела
   (тест в Task 5).
2. **Proton/Wine заливает stdout контейнера тысячами строк/с, пока связи нет** — буфер не
   превышает 20 000 строк / 8 МБ, в потоке «пропущено N строк», собственные строки агента
   (`Install failed`, `Session failed`) не вытесняются потолком скорости (тесты в Task 5 и Task 6).
3. **Postgres недоступен или медленный** — логгер оркестратора не копит память, не уходит в
   рекурсию (ошибка записи → лог → запись…), тики и RPC не ждут записи логов (тест в Task 4).
4. **`DEBUG=*` `steam-session` печатает refresh-токен в stdout контейнера установки/сессии** — в
   базе маска, даже если строку прислал агент без маскирования (старый/чужой) (тесты в Task 1 и Task 3).
5. **Облачный сервер удаляется, а агент завис или не подтверждает досылку** — удаление идёт
   через 30 с, тик скейлера (5 с) не блокируется; сервер, который так и не подключился, всё равно
   получает строки `boot` из консоли (тест в Task 9).

---

### Task 1: Общая схема строк лога, маскирование и протокол агента

**Files:**
- Create: `packages/rpc/src/logs.ts`, `packages/rpc/src/logBuffer.ts`; Modify: `packages/rpc/src/index.ts`
- Modify: `packages/rpc/src/agent.ts` (`AgentConnect`, `AgentCommand`, `AgentRpcs`)
- Test: `packages/rpc/test/logs.test.ts`, `packages/rpc/test/agent.test.ts`

**Interfaces:**
- Produces (`@cg/rpc`, `logs.ts`):
  - `LogSource` = `Schema.Literals(["agent","steam","container","boot","orchestrator"])`;
    `LogLevelName` = `Schema.Literals(["Info","Warn","Error","Fatal"])` (имена уровней Effect).
  - `LogLine` = `Schema.Struct({ at: String /* ISO */, source: LogSource, stream: optional(String),
    level: LogLevelName, message: String, fields: optional(Record(String, Unknown)),
    sessionId: optional(String), installJobId: optional(String) })`.
  - `AgentLogBatch` = `{ lines: Array(LogLine), flushed: optional(String) }` — `flushed` = `flushId`
    из `FlushLogs`, означает «это последняя пачка досылки».
  - Константы: `LOG_LINE_MAX_BYTES = 8192`, `LOG_FIELDS_MAX_BYTES = 4096`,
    `LOG_BATCH_MAX_LINES = 500`, `LOGS_CAPABILITY = "logs"`,
    `LOG_TRUNCATED_MARK = " …[обрезано]"`.
  - `droppedMessage(n: number): string` → `` `пропущено ${n} строк` ``.
  - `truncateLine(text: string, maxBytes = LOG_LINE_MAX_BYTES): string` — по байтам UTF-8, не
    разрывая символ, с `LOG_TRUNCATED_MARK` в конце.
  - `maskSecrets(text: string, extra: ReadonlyArray<string> = []): string` — замена на `***`:
    `\bey[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*` (JWT `eyJ…` и refresh Steam `eyAid…`),
    `Bearer\s+\S+`, `cgw_[A-Za-z0-9_-]{20,}`, значение после
    `(password|passwd|token|secret|refresh_token|access_token|api_key)` в формах `k=v`, `k: v`,
    `"k":"v"` (регистр не важен, ключ остаётся), и каждое значение из `extra` длиной ≥ 6.
  - `safeFields(value: unknown, extra?: ReadonlyArray<string>): Record<string, unknown> | undefined` —
    JSON-безопасная копия полей лога: `Redacted` → `"<redacted>"`, `Error` → `message`, `Cause` →
    `Cause.pretty`, `bigint` → строка, `Date` → ISO, глубина ≤ 4; строковые листья через
    `maskSecrets`; если JSON длиннее `LOG_FIELDS_MAX_BYTES` → `{ truncated: <первые 4096 байт JSON> }`.
  - `logMessageParts(message: unknown, cause?: Cause.Cause<unknown>): { message: string; fields?:
    Record<string, unknown> }` — разбор `options.message` Effect Logger (массив: `logInfo("msg", {…})` →
    `["msg", {…}]`): первый элемент — текст (не строка → JSON), один объект среди остальных → `fields`
    (`safeFields`), прочие дописываются к тексту через пробел; непустой `cause` → `fields.cause =
    Cause.pretty(cause)` (обрезка 4 КБ). Общий для логгеров агента (Task 5) и оркестратора (Task 4).
- Produces (`logBuffer.ts`, без Effect):
  ```ts
  export class LogBuffer<T> {
    constructor(opts: { maxItems: number; maxBytes: number; sizeOf: (item: T) => number;
      dropped: (count: number) => T });
    push(item: T): void;              // переполнение → выбросить самые старые, счётчик выброшенных
    take(max: number): T[];           // первым элементом — dropped(n), если были выброшенные
    putBack(items: ReadonlyArray<T>): void; // вернуть в голову (неудачная отправка), с тем же пределом
    get length(): number; get bytes(): number;
  }
  ```
- Produces (`agent.ts`): `AgentConnect.capabilities: Schema.optional(Schema.Array(Schema.String))`;
  `FlushLogs` (`Schema.TaggedStruct("FlushLogs", { flushId: Schema.String })`) в union `AgentCommand`;
  `Rpc.make("agent.logs", { payload: AgentLogBatch, error: AgentNotConnected })` в `AgentRpcs`.

- [ ] **Step 1: тесты** `packages/rpc/test/logs.test.ts`:
  - `maskSecrets hides jwt, steam refresh token, bearer, worker token and password pairs` —
    `"refresh eyAidHlwIjoiSldUIn0.eyJzdWIiOiI3NjU2MSJ9.sig"` → нет `eyAid`; `"Authorization: Bearer abc.def"` →
    `"Authorization: Bearer ***"`; `"WORKER_TOKEN=cgw_" + "a".repeat(43)` → нет `cgw_a`;
    `'{"password":"hunter22"}'` → `'{"password":"***"}'`; `"passwd: hunter22"` → нет `hunter22`;
  - `maskSecrets hides exact extra values but ignores short ones` — `extra ["s3cr3tValue","abc"]`:
    первое скрыто, `"abc"` в тексте остаётся;
  - `truncateLine cuts at 8 KB on a char boundary and marks it` — 9000 × `"я"` → байт ≤ 8192 +
    длина метки, оканчивается `LOG_TRUNCATED_MARK`, валидный UTF-8; короткая строка не меняется;
  - `safeFields redacts Redacted, flattens Error and caps size` — `{ t: Redacted.make("x"), e: new Error("boom") }`
    → `{ t: "<redacted>", e: "boom" }`; поле 10 КБ → `{ truncated: … }` длиной ≤ 4096;
  - `logMessageParts splits text, fields and cause` — `["Install failed", { jobId: "j" }]` + `Cause.fail("x")`
    → `message "Install failed"`, `fields.jobId "j"`, `fields.cause` содержит `x`; `["a", 1, "b"]` → `"a 1 b"`;
  - `LogBuffer drops oldest over limits and reports the count first` — `maxItems 3`, push 5 → `take(10)`
    = `[dropped(2), 3, 4, 5]`; `maxBytes` срабатывает раньше `maxItems`;
  - `LogBuffer putBack returns a failed batch to the head`.
  В `packages/rpc/test/agent.test.ts`:
  - `AgentConnect without capabilities decodes (old agent)` и `with capabilities ["logs"] decodes`;
  - `AgentCommand FlushLogs round-trips`.
- [ ] **Step 2:** `cd packages/rpc && bun run test test/logs.test.ts test/agent.test.ts` — FAIL (нет модулей).
- [ ] **Step 3:** реализовать `logs.ts`, `logBuffer.ts`, правки `agent.ts`, экспорт из `index.ts`.
- [ ] **Step 4:** тесты — PASS; `bun run check` — ошибки только там, где `AgentRpcs` теперь требует
  обработчик `agent.logs` (оркестратор) — заглушка `"agent.logs": () => Effect.void` в
  `apps/orchestrator/src/http.ts` до Task 3, чтобы check был зелёным.
- [ ] **Step 5:** `bun fmt` по изменённым файлам; commit `feat(rpc): строки лога, маскирование секретов и RPC agent.logs`.

### Task 2: Таблица `logs`, запись, выборка и очистка

**Files:**
- Create: `packages/db/src/schema/logs.ts`, `packages/db/src/logs.ts`
- Modify: `packages/db/src/schema/index.ts`, `packages/db/src/index.ts`
- Create: миграция `packages/db/migrations/<ts>_logs/` (drizzle-kit)
- Test: `packages/db/test/logs.test.ts`

**Interfaces:**
- Consumes: `LogSource`, `LogLevelName` (Task 1).
- Produces (`@cg/db`):
  - таблица `logs`: `id bigserial pk (mode "number")`, `at timestamptz not null`,
    `receivedAt timestamptz not null default now()`, `source text not null`, `stream text null`,
    `level text not null`, `message text not null`, `fields jsonb null`, `workerId`, `sessionId`,
    `installJobId`, `cloudServer` (text null, без внешних ключей — строки переживают удалённые
    серверы/сессии). Индексы: `logs_at_idx (at)`, `logs_worker_at_idx (worker_id, at)`,
    `logs_session_at_idx (session_id, at)`, `logs_install_at_idx (install_job_id, at)`,
    `logs_cloud_at_idx (cloud_server, at)`. Типы `LogRow`, `NewLogRow`.
  - `insertLogs(rows: ReadonlyArray<NewLogRow>): Effect<void, never, Db>` (пустой массив — без запроса).
  - `LOG_RETENTION = Duration.days(30)`, `CONTAINER_LOG_RETENTION = Duration.days(7)`,
    `LOG_SIZE_LIMIT_BYTES = 20 * 1024 ** 3`.
  - `pruneLogs(now: Date): Effect<number, never, Db>` — `container` старше 7 дней, остальное старше 30.
  - `pruneLogsBySize(limitBytes: number): Effect<number, never, Db>` — алгоритм ниже.
  - `type LogQuery = { workerId?: string; cloudServer?: string; sessionId?: string;
    installJobId?: string; sources?: ReadonlyArray<LogSource>; levels?: ReadonlyArray<LogLevelName>;
    text?: string; from: Date; to: Date; before?: { at: Date; id: number }; afterId?: number;
    limit: number }`.
  - `queryLogs(q: LogQuery): Effect<{ rows: ReadonlyArray<LogRow>; hasOlder: boolean }, never, Db>`:
    фильтры через AND; `cloudServer` = `cloud_server = X OR worker_id = X`; `text` — `ILIKE` подстроки
    с экранированием `%`, `_`, `\`; `at` в `[from, to]`. Без `afterId`: последние `limit` по
    `(at, id)` (с `before` — строго раньше курсора), отдаются по возрастанию, `hasOlder` — есть ли ещё
    раньше (выборка `limit + 1`). С `afterId`: `id > afterId` (ловит и поздно пришедшие строки
    агента), по возрастанию `(at, id)`, до `limit`, `hasOlder` = false.
  - `insertBootLines(cloudServer: string, lines: ReadonlyArray<{ at: Date; message: string }>):
    Effect<number, never, Db>` — пишет `source "boot"`, `level "Info"`, `cloudServer` и `workerId` =
    имя; повторное чтение консоли: для каждого текста вставляется столько строк, на сколько их в новом
    чтении больше, чем уже есть в базе у этого сервера (мультимножество по `message`). Возвращает
    число вставленных.

  Алгоритм `pruneLogsBySize` (файл не сжимается после DELETE — решать по живому объёму):
  1. `pg_total_relation_size('logs') <= limitBytes` → 0, больше ничего.
  2. Оценка живого объёма по часам: `date_trunc('hour', at)`, `source = 'container'`,
     `sum(octet_length(message) + coalesce(octet_length(fields::text), 0) + 150)`.
  3. Цель — `0.9 × limitBytes`. Идём от самого старого часа `container`, копим удаляемое, пока
     `итог − удалённое > цель`; `DELETE … WHERE source = 'container' AND at < граница`. Если
     контейнерных не хватило — так же по остальным строкам. Вернуть число удалённых.

- [ ] **Step 1: тесты** `packages/db/test/logs.test.ts` (временная БД из `testDb.ts`):
  - `insertLogs then queryLogs filters by session, source, level and text` — 6 строк с разными
    полями; `text "100%"` находит только строку с буквальным `100%`;
  - `queryLogs by cloudServer matches boot rows and agent rows of that worker`;
  - `queryLogs returns the newest page ascending and pages older by cursor` — 7 строк, `limit 3` →
    5,6,7 и `hasOlder true`; `before` = курсор строки 5 → 2,3,4; затем 1 и `hasOlder false`;
  - `queryLogs afterId returns rows inserted later even with older at` — строка с `at` раньше
    последней, но вставленная позже, приходит по `afterId`;
  - `pruneLogs keeps container 7 days and others 30 days` — `container` 8 дней → удалена, 6 дней →
    на месте; `agent` 29 дней → на месте, 31 → удалена;
  - `pruneLogsBySize deletes oldest container rows first` — 10 `container` (по 1000 байт, часы
    T−15…T−6 ч) и 10 `agent` (по 1000 байт, T−1 ч), `limitBytes 15_000` → `agent` 10 строк, `container`
    меньше 10, удалены самые старые; `limitBytes` больше размера таблицы → 0 удалённых;
  - `insertBootLines stores only lines not yet stored` — `["a","b","b"]`, затем `["a","b","b","b","c"]`
    → в базе `a ×1, b ×3, c ×1`, второй вызов вернул 2.
- [ ] **Step 2:** `cd packages/db && bun run test test/logs.test.ts` — FAIL.
- [ ] **Step 3:** схема, `bunx drizzle-kit generate --name logs`, функции в `packages/db/src/logs.ts`.
- [ ] **Step 4:** тест — PASS (и `test/schema.test.ts`); `bun run check` — без ошибок.
- [ ] **Step 5:** `bun fmt` по изменённым файлам; commit `feat(db): таблица логов, выборка и очистка по сроку и объёму`.

### Task 3: Приём логов агента в оркестраторе и досылка перед удалением

**Files:**
- Create: `apps/orchestrator/src/logs/ingest.ts`
- Modify: `apps/orchestrator/src/AgentHub.ts`, `apps/orchestrator/src/http.ts` (обработчик `agent.logs`)
- Modify: `apps/orchestrator/test/support.ts` (`makeFakeHub` — новые методы, вручную без `bun fmt`)
- Test: `apps/orchestrator/test/logsIngest.test.ts`, `apps/orchestrator/test/agentHub.test.ts`

**Interfaces:**
- Consumes: `AgentLogBatch`, `FlushLogs`, `LOGS_CAPABILITY`, `maskSecrets`, `truncateLine`, `safeFields`,
  `LOG_BATCH_MAX_LINES` (Task 1); `insertLogs`, `NewLogRow` (Task 2).
- Produces:
  - `fieldsToColumns(fields: Record<string, unknown> | undefined): { workerId?: string;
    sessionId?: string; installJobId?: string; cloudServer?: string }` — строковые `workerId`,
    `sessionId`, `jobId` → `installJobId`, `name` → `cloudServer` только если `/^sel-[0-9a-f]{6}$/`.
  - `ingestAgentLogs(workerId: string, batch: AgentLogBatch, receivedAt: Date): Effect<void, never, Db>`
    — первые 500 строк; строки с `source` не из `agent|steam|container` выбрасываются; `message` →
    `maskSecrets` + `truncateLine`, `fields` → `safeFields`; `at` не разбирается → `receivedAt`;
    `workerId` — из соединения (поле строки не доверяется); `sessionId`/`installJobId` строки, иначе из
    `fieldsToColumns`. Ошибка БД — дефект (агент вернёт пачку и повторит, Task 5). Каждую пачку не
    логирует (иначе логи о логах).
  - `AgentHubShape` += `requestLogFlush(workerId: string, now: Date): Effect<"wait" | "go">` и
    `logsFlushed(clientId: number, flushId: string): void`; `LOG_FLUSH_TIMEOUT = Duration.seconds(30)`.
    Правила `requestLogFlush`: нет соединения или в `info.capabilities` нет `"logs"` → `"go"`; первый
    вызов — `send(FlushLogs { flushId: randomUUID })`, запомнить `{ flushId, requestedAt }`, `"wait"`
    (не доставлено → `"go"`); подтверждено (`logsFlushed` с тем же `flushId`) или отключился → `"go"`;
    прошло ≥ 30 с → `"go"` и `Effect.logWarning("Log flush timed out", { workerId })`; иначе `"wait"`.
    Запись очищается после `"go"`. `WorkerInfo` += `capabilities?: ReadonlyArray<string>`.
  - `http.ts`: `"agent.logs": (batch, { client })` — `workerOf(client.id)` нет → `AgentNotConnected`;
    иначе `ingestAgentLogs` (Db из окружения обработчиков, как у `agent.profileCommit`), затем если есть
    `batch.flushed` → `hub.logsFlushed(client.id, batch.flushed)`.
  - `makeFakeHub`: `requestLogFlush` → `Effect.succeed(state.flush)` (`state.flush: "wait" | "go"`,
    по умолчанию `"go"`), `logsFlushed` — запись в `state.flushed: string[]`.

- [ ] **Step 1: тесты** `apps/orchestrator/test/logsIngest.test.ts` (тестовая БД, как `install.test.ts`):
  - `ingest stores lines under the connection worker, not the line's own workerId` — строка с
    `fields.workerId "other"` → `worker_id` = id соединения;
  - `ingest masks a steam refresh token sent unmasked` (Review Focus 4) — `message` с `eyAid…` →
    в базе нет `eyAid`;
  - `ingest truncates long lines and caps the batch at 500` — 600 строк по 10 КБ → 500 строк, каждая
    ≤ 8 КБ + метка;
  - `ingest drops boot/orchestrator lines from an agent and uses receivedAt for a bad at`;
  - `fieldsToColumns maps jobId and only sel- names` — `{ jobId: "j", name: "Green Hell" }` →
    `{ installJobId: "j" }`, `{ name: "sel-593e48" }` → `{ cloudServer: "sel-593e48" }`.
  В `apps/orchestrator/test/agentHub.test.ts` (реальный хаб и WebSocket, как соседние тесты):
  - `requestLogFlush sends FlushLogs once, waits, and goes after agent.logs with flushed` — агент с
    `capabilities ["logs"]`; два вызова → один `FlushLogs` в потоке команд, оба `"wait"`; агент шлёт
    `agent.logs { lines: [], flushed }` → `"go"`;
  - `requestLogFlush goes immediately for an old agent without capabilities` — ни одной команды
    `FlushLogs` (старый агент её не декодирует);
  - `requestLogFlush goes after 30 s without ack` — `now + 30 s` → `"go"`;
  - `agent.logs before agent.connect fails with AgentNotConnected`.
- [ ] **Step 2:** `cd apps/orchestrator && TEST_DATABASE_URL=postgres://cg:cg@127.0.0.1:5442/cloud_gaming bun test test/logsIngest.test.ts test/agentHub.test.ts` — FAIL.
- [ ] **Step 3:** реализовать `ingest.ts`, правки `AgentHub.ts` (состояние досылки в Map по `workerId`,
  сброс на `Disconnected`), обработчик в `http.ts` вместо заглушки Task 1, `makeFakeHub`.
- [ ] **Step 4:** тесты — PASS; весь `bun test` оркестратора — PASS; `bun run check`.
- [ ] **Step 5:** `bun fmt` по изменённым файлам (кроме `support.ts`); commit `feat(orchestrator): приём логов агентов и досылка логов по запросу`.

### Task 4: Логгер оркестратора в базу и ежедневная очистка

**Files:**
- Create: `apps/orchestrator/src/logs/DbLogger.ts`, `apps/orchestrator/src/logs/LogPruner.ts`
- Modify: `apps/orchestrator/src/main.ts`
- Test: `apps/orchestrator/test/dbLogger.test.ts`

**Interfaces:**
- Consumes: `LogBuffer`, `droppedMessage`, `maskSecrets`, `truncateLine`, `logMessageParts` (Task 1);
  `insertLogs`, `pruneLogs`, `pruneLogsBySize`, `LOG_SIZE_LIMIT_BYTES` (Task 2); `fieldsToColumns` (Task 3).
- Produces:
  - `toOrchestratorRow(options: Logger.Options<unknown>): NewLogRow | undefined` — `undefined` для
    уровней ниже Info; текст и поля — `logMessageParts(options.message, options.cause)`, затем
    `maskSecrets`/`truncateLine`; `source "orchestrator"`, колонки из `fieldsToColumns`; `at = options.date`.
  - `DbLogger.layer: Layer<never, never, Db>` — `LogBuffer` (5000 строк / 2 МБ, `dropped` →
    `Warn`-строка `droppedMessage(n)`), `Logger.layer([dbLogger], { mergeWithExisting: true })`
    (консоль остаётся), писатель `forkScoped`: раз в 1 с `take(500)` → `insertLogs`; ошибка →
    строки выброшены, `console.error` не чаще раза в минуту. Писатель работает с
    `Logger.CurrentLoggers` = только `Logger.defaultLogger` — его собственные логи не попадают в очередь.
    При остановке (finalizer) — последняя попытка записи.
  - `LogPruner.layer: Layer<never, never, Db>` — как `SteamLoginRunner`: при старте и каждые
    `LOG_PRUNE_INTERVAL = Duration.hours(24)` — `pruneLogs(now)`, затем
    `pruneLogsBySize(LOG_SIZE_LIMIT_BYTES)`; итог `Effect.logInfo("Logs pruned", { byAge, bySize })`;
    ошибки — в лог, цикл не падает.
  - `main.ts`: `DbLogger.layer` и `LogPruner.layer` после `Db.layer` (им нужен `Db`), логгер
    подключён к `Server` так, чтобы все фоновые слои (`Sessions`, `CloudScaler`, `AgentHub`, http)
    логировали через него.

- [ ] **Step 1: тесты** `apps/orchestrator/test/dbLogger.test.ts`:
  - `Effect.logInfo with fields lands in logs with columns` — `Effect.logInfo("Cloud server ordered",
    { name: "sel-abcdef", workerId: "sel-abcdef" })` в слое `DbLogger.layer` → через ≤ 2 с строка
    `source orchestrator`, `cloud_server sel-abcdef`, `fields.name`;
  - `debug lines are not stored`;
  - `logError with cause stores the pretty cause in fields`;
  - `a failing insert drops lines and does not recurse` (Review Focus 3) — `Db`, у которого insert
    всегда падает: 10 000 строк лога → процесс жив, длина буфера ≤ 5000, вызовов insert ≤ число
    тиков писателя (нет записи, вызванной логами писателя);
  - `writer never blocks the logging fiber` — `Db`, у которого insert висит: 100 `Effect.logInfo` в
    цикле завершаются ≤ 100 мс.
- [ ] **Step 2:** `cd apps/orchestrator && TEST_DATABASE_URL=postgres://cg:cg@127.0.0.1:5442/cloud_gaming bun test test/dbLogger.test.ts` — FAIL.
- [ ] **Step 3:** реализовать `DbLogger.ts`, `LogPruner.ts`, подключить в `main.ts`.
- [ ] **Step 4:** тест — PASS; весь `bun test` оркестратора — PASS; `bun run check`.
- [ ] **Step 5:** `bun fmt` по изменённым файлам; commit `feat(orchestrator): логи оркестратора в базу и очистка по сроку`.

### Task 5: Буфер логов агента, Logger и отправка `agent.logs`

**Files:**
- Create: `apps/agent/src/logs/LogSink.ts`, `apps/agent/src/logs/rateLimit.ts`
- Modify: `apps/agent/src/OrchestratorLink.ts`, `apps/agent/src/main.ts`
- Test: `apps/agent/test/logSink.test.ts`, `apps/agent/test/link.test.ts`

**Interfaces:**
- Consumes: `LogLine`, `AgentLogBatch`, `LogBuffer`, `maskSecrets`, `truncateLine`, `logMessageParts`,
  `droppedMessage`, `LOGS_CAPABILITY`, `LOG_BATCH_MAX_LINES`, `FlushLogs` (Task 1).
- Produces:
  - `rateLimit.ts`: `class RateLimiter { constructor(perSecond: number); allow(key: string,
    nowMs: number): boolean; takeDropped(key: string): number }` — окно 1 с на ключ;
    `TAIL_RATE_PER_SOURCE = 200`, `TAIL_RATE_PER_SERVER = 500`.
  - `LogSink.ts`:
    ```ts
    export interface LogSinkShape {
      readonly push: (line: LogLine) => void;                 // своя строка агента: без потолка скорости
      readonly pushTailed: (key: string, line: LogLine) => void; // хвост файла/контейнера: 200/с на key, 500/с всего
      readonly addSecret: (value: string) => void;
      readonly take: (max: number) => LogLine[];
      readonly putBack: (lines: ReadonlyArray<LogLine>) => void;
      readonly pending: () => number;
    }
    export class LogSink extends Context.Service<LogSink, LogSinkShape>()("cg/agent/LogSink") {
      static readonly layer: Layer.Layer<LogSink, never, AgentConfig>; // секреты: workerToken и прочие Redacted конфига
      static readonly make: (secrets?: ReadonlyArray<string>) => LogSinkShape; // для тестов
    }
    export const LOG_BUFFER_MAX_LINES = 20_000, LOG_BUFFER_MAX_BYTES = 8 * 1024 * 1024;
    export const agentLogger: (sink: LogSinkShape) => Logger.Logger<unknown, void>;
    export const loggerLayer: Layer.Layer<never, never, LogSink>; // Logger.layer([agentLogger], { mergeWithExisting: true })
    ```
    Все строки проходят `maskSecrets(…, secrets)` и `truncateLine`. Сброшенные потолком строки — по
    ключу, при следующей пропущенной строке этого ключа вставляется `Warn`-строка `droppedMessage(n)`
    (с тем же `source`/`stream`). `agentLogger`: уровни ниже Info — нет; `source "agent"`;
    текст и поля — `logMessageParts`; `sessionId` и `jobId` (→ `installJobId`) из полей.
  - `OrchestratorLink`: `agent.connect` шлёт `capabilities: [LOGS_CAPABILITY]`; в `connection` рядом с
    отчётами `Effect.forkScoped` цикла `shipLogs(client, sink)`: раз в 1 с или сразу при ≥ 500 строк —
    `take(500)` → `client["agent.logs"]({ lines })`, одна пачка за раз. Ошибка: в `Cause.pretty` есть
    `"Unknown request tag"` → выключить отправку до конца соединения и одно
    `Effect.logWarning("Orchestrator does not accept logs, sending disabled until reconnect")`;
    иначе — `putBack(lines)`, пауза 5 с. Цикл никогда не завершает соединение (ошибки поглощаются, не
    входит в `raceFirst`). `route` += `case "FlushLogs"`: отправить всё накопленное пачками, последнюю
    (возможно пустую) — с `flushed: flushId`; при выключенной отправке — ничего.
    `export const isUnknownRpc: (cause: Cause.Cause<unknown>) => boolean`.
  - `main.ts`: `LogSink.layer` (provideMerge, ему нужен `AgentConfig`) и `loggerLayer` над всем
    `Agent`, чтобы логи всех слоёв, включая fiber'ы, запущенные при сборке слоёв, шли в буфер.

- [ ] **Step 1: тесты** `apps/agent/test/logSink.test.ts`:
  - `agent logger stores Info+ with sessionId and jobId columns` — `Effect.logInfo("Install finished",
    { jobId: "j1", appId: 1 })` → строка `installJobId "j1"`, `fields.appId 1`; `logDebug` — нет;
  - `logger masks the worker token from config` — `LogSink.make(["cgw_…"])`, лог с токеном → `***`;
  - `buffer keeps at most 20 000 lines and reports dropped` (Review Focus 2) — 25 000 `pushTailed`
    с разными ключами и сдвигом времени → `pending() ≤ 20 000`, первая строка `take` — «пропущено 5000 строк»;
  - `tailed lines over 200/s per source are dropped, agent lines are not` — 1000 `pushTailed("c1")`
    за одну секунду + `push(Install failed)` → из `c1` ≤ 200 и строка «пропущено 800 строк»,
    `Install failed` есть;
  - `server-wide cap 500/s across sources` — 3 ключа × 300 за секунду → ≤ 500.
  В `apps/agent/test/link.test.ts` (настоящий RPC-сервер, как соседние тесты):
  - `logs are shipped in batches with capabilities in connect` — 1200 строк → пачки ≤ 500, все дошли,
    `AgentConnect.capabilities` = `["logs"]`;
  - `old orchestrator without agent.logs: reports still flow, logs disabled` (Review Focus 1) —
    сервер на группе без `agent.logs` (`AgentRpcs.omit("agent.logs")` или те же три `Rpc.make`):
    соединение живо, `agent.report` доходят, ровно одно предупреждение, больше вызовов не было;
  - `failed batch is put back and resent` — первый вызов `agent.logs` падает дефектом → те же строки
    приходят следующей пачкой, без дублей и потерь;
  - `FlushLogs ships everything and acks with flushed` — 50 строк в буфере, команда `FlushLogs { flushId: "f1" }`
    → последняя пачка с `flushed "f1"`, буфер пуст;
  - `logs survive a reconnect` — строки, записанные без связи, приходят после переподключения.
- [ ] **Step 2:** `cd apps/agent && bun test test/logSink.test.ts test/link.test.ts` — FAIL.
- [ ] **Step 3:** реализовать `rateLimit.ts`, `LogSink.ts`, правки `OrchestratorLink.ts`, `main.ts`.
- [ ] **Step 4:** тесты — PASS; весь `bun test` агента — PASS (строка `Connected to orchestrator`, которую
  ждёт install.sh, не изменилась); `bun run check`.
- [ ] **Step 5:** `bun fmt` по изменённым файлам; commit `feat(agent): буфер логов и отправка на оркестратор`.

### Task 6: Хвосты файлов Steam и вывода контейнеров с дочитыванием перед удалением

**Files:**
- Create: `apps/agent/src/logs/tails.ts`
- Modify: `apps/agent/src/DockerClient.ts` (`logLines`), `apps/agent/test/fakes.ts` (`unusedDocker.logLines` → `Stream.empty`)
- Modify: `apps/agent/src/Installer.ts` (`download`, `finish`, `fail`), `apps/agent/src/SessionSupervisor.ts`
  (`launch`, `adoptRunning`, `cleanupOnce`, `sessionPassword` → `addSecret`)
- Test: `apps/agent/test/tails.test.ts`, `apps/agent/test/dockerClient.test.ts`,
  `apps/agent/test/installer.test.ts`, `apps/agent/test/supervisor.test.ts`

**Interfaces:**
- Consumes: `LogSink` (Task 5), `LogLine` (Task 1), `Overlays`, `STEAM_DIR` (`Overlay.ts`).
- Produces:
  - `DockerClient.logLines(name: string, opts: { follow: boolean; since?: number; until?: number;
    tail?: number }): Stream.Stream<DockerLogLine, DockerError>`, `DockerLogLine = { stream: "stdout" |
    "stderr"; at: string; text: string }` — `GET /containers/{name}/logs?stdout=1&stderr=1&timestamps=1`
    (+ `follow`, `since`/`until` — unix-секунды с дробью, `tail`), `demux` кадров, разбор префикса
    времени RFC3339Nano, деление на строки с переносом хвоста между кадрами. 404 → пустой поток.
    `compareDockerTs(a: string, b: string): number` — по (секунды, наносекунды), не по строке.
  - `tails.ts`:
    - `STEAM_LOG_FILES = { install: ["content_log", "connection_log"], session: ["content_log",
      "connection_log", "cloud_log"] }`, путь `<layer>/logs/<file>.txt`; `TAIL_POLL = "1 second"`.
    - `readNew(path: string, state: FileTailState): Effect<{ lines: string[]; state: FileTailState }>` —
      `FileTailState = { offset: number; partial: string }`; нет файла → пусто; размер меньше
      `offset` (Steam начал файл заново) → читать с 0; неполная последняя строка ждёт в `partial`.
    - `initialOffset(lowerPath: string): Effect<number>` — размер того же файла в lower (после copy-up
      в upper оказывается содержимое шаблона), нет — 0.
    - `startTails(spec: TailSpec): Effect<TailHandle, never, Scope | DockerClient>`,
      `TailSpec = { container: string; overlays: Overlays; files: ReadonlyArray<string>; meta:
      { sessionId?: string; installJobId?: string }; fromNow: boolean }`,
      `TailHandle = { finish: Effect<void> }`. Файлы — опрос раз в 1 с, строки
      `source "steam"`, `stream` = имя файла, ключ `"<container>:<file>"`; вывод контейнера —
      `logLines(follow)`, `source "container"`, `stream` = `stdout`/`stderr`, `level "Info"`, ключ
      `"<container>:out"`, запоминает время последней строки. `fromNow` (подхваченная после рестарта
      агента сессия) — файлы с текущего размера, контейнер с `since = сейчас`. `finish`: прервать
      follow, `logLines({ follow: false, since: последнее })` и отбросить строки с временем ≤
      последнего, дочитать файлы до конца (вместе с `partial`). Без сервиса `LogSink`
      (`Effect.serviceOption`) — ничего не делает; любые ошибки поглощаются (`Effect.ignore` + одно
      предупреждение), установку и сессию не роняют.
  - Встраивание: `Installer.download` — `startTails` после старта контейнера (файлы `install`,
    `installJobId`); `finish` и `fail` — `handle.finish` **до** `docker.remove`/`removeScratch`/
    `cleanupLogged`. `SessionSupervisor.launch` — `startTails` (файлы `session`, `sessionId`);
    `adoptRunning` — с `fromNow: true`; `cleanupOnce` — `handle.finish` до `docker.remove` и `cleanup`;
    пароль контейнера (`sessionPassword()`) → `LogSink.addSecret` при наличии сервиса.

- [ ] **Step 1: тесты** `apps/agent/test/tails.test.ts` (временный каталог, фейковый Docker с потоком строк):
  - `readNew returns whole lines and keeps the partial tail`;
  - `readNew restarts from 0 when the file shrank`;
  - `copy-up: lines from the lower template are not re-sent` — lower 3 строки, upper = те же 3 + 2
    новые → отправлены 2;
  - `finish reads the rest of the file and container output after the last timestamp` — после
    последнего опроса дописать в файл 2 строки и отдать 2 новые строки контейнера (и одну старую с тем
    же временем) → в `LogSink` ровно 4 новые строки;
  - `container stdout spam respects 200 lines/s` (Review Focus 2) — 5000 строк в секунду → ≤ 200 и
    «пропущено …»;
  - `fromNow skips existing file content`;
  - `no LogSink service → finish is a no-op`.
  В `dockerClient.test.ts`: `logLines demuxes stdout/stderr, parses timestamps and joins split lines`;
  `logLines on missing container is empty`.
  В `installer.test.ts`: `failed install flushes Steam logs before removing the container` —
  порядок вызовов фейка: последнее чтение `content_log` и `logLines(follow false)` раньше `remove`;
  строки с `installJobId` в `LogSink`.
  В `supervisor.test.ts`: `session cleanup flushes tails before docker remove` и
  `session password is masked in shipped lines`.
- [ ] **Step 2:** `cd apps/agent && bun test test/tails.test.ts test/dockerClient.test.ts test/installer.test.ts test/supervisor.test.ts` — FAIL.
- [ ] **Step 3:** реализовать `logLines`, `tails.ts`, встроить в `Installer`/`SessionSupervisor`.
- [ ] **Step 4:** тесты — PASS; весь `bun test` агента — PASS; `bun run check`.
- [ ] **Step 5:** `bun fmt` по изменённым файлам; commit `feat(agent): логи Steam и контейнеров с дочитыванием перед удалением`.

### Task 7: Хвост прошлого запуска агента

**Files:**
- Create: `apps/agent/src/logs/previousRun.ts`
- Modify: `apps/agent/src/main.ts`
- Test: `apps/agent/test/previousRun.test.ts`

**Interfaces:**
- Consumes: `DockerClient.logLines`, `compareDockerTs` (Task 6), `LogSink` (Task 5).
- Produces:
  - `AGENT_CONTAINER_NAME = "cg-agent"` (`container_name` в `deploy/compose.worker.yaml`),
    `PREVIOUS_RUN_LINES = 200`.
  - `shipPreviousRun(startedAt: Date): Effect<void, never, DockerClient | LogSink>` —
    `logLines(AGENT_CONTAINER_NAME, { follow: false, tail: 400 })` (у Docker `tail` применяется до
    фильтра `until`, поэтому с запасом), оставить строки со временем раньше `startedAt`, последние 200 →
    `push` как `source "agent"`, `stream "previous-run"`, `level "Info"`, `at` = время Docker. Контейнера
    нет (агент запущен не из compose) или ошибка — тихо ничего.
  - `main.ts`: `startedAt` берётся при старте процесса; `shipPreviousRun` запускается фоном
    (`forkScoped`) при сборке слоёв, не задерживая подключение.

- [ ] **Step 1: тесты** `apps/agent/test/previousRun.test.ts`:
  - `ships only lines before agent start, at most 200` — 300 строк до `startedAt` и 5 после → ровно 200
    последних «до», с `stream "previous-run"` и временем Docker;
  - `fatal Bun output on stderr is kept as a line` — строка stderr `error: Out of memory` есть;
  - `missing container ships nothing and does not fail`.
- [ ] **Step 2:** `cd apps/agent && bun test test/previousRun.test.ts` — FAIL.
- [ ] **Step 3:** реализовать `previousRun.ts`, подключить в `main.ts`.
- [ ] **Step 4:** тест — PASS; `bun run check`.
- [ ] **Step 5:** `bun fmt` по изменённым файлам; commit `feat(agent): вывод прошлого запуска агента в логи`.

### Task 8: Больше логов в установке и сессии

**Files:**
- Modify: `apps/agent/src/Installer.ts` (`watch`), `apps/agent/src/SessionSupervisor.ts` (`reportStage`, `fail`, `finish`)
- Test: `apps/agent/test/installer.test.ts`, `apps/agent/test/sessionStage.test.ts`

**Interfaces:**
- Consumes: существующие `watch(job)`, `STALL_TIMEOUT`, `reportStage`, `fail`, `finish`.
- Produces:
  - `INSTALL_PROGRESS_LOG_EVERY = Duration.minutes(1)`.
  - `dirBytes(path: string): Effect<number>` (рекурсивная сумма размеров файлов, ошибки → 0) — размер
    `<apps upper>/downloading/<appId>`.
  - В `watch`: раз в минуту `Effect.logInfo("Install progress", { jobId, appId, bytesDownloaded,
    bytesToDownload, bytesStaged, bytesToStage, stateFlags, downloadingBytes, bytesPerMinute })`
    (`bytesPerMinute` — прирост `bytesDownloaded` за минуту); перед `Abort` по застою —
    `Effect.logWarning("Install stalled", { jobId, appId, ...последнее состояние манифеста,
    downloadingBytes, stalledForSeconds })`. Нет манифеста — поля `null`.
  - `reportStage`: `Effect.logInfo("Session stage", { sessionId, stage })`.
  - Итог сессии: «Session failed» (`logError`) и «Session stopped» (`logInfo`) содержат `sessionId` и
    `reason` (добавить, где нет).

- [ ] **Step 1: тесты** (логи ловятся тестовым логгером, `Logger.layer([...], { mergeWithExisting: true })`):
  - `installer.test.ts`: `install logs progress once a minute with manifest bytes and speed` —
    `TestClock` +3 мин, манифест растёт на 60 МБ/мин → 3 строки `Install progress`, `bytesPerMinute`
    = 60 МБ; `stalled install logs last manifest state before abort` — `Install stalled` с
    `stalledForSeconds ≥ 600` и `bytesDownloaded` последнего состояния, затем «Загрузка остановилась».
  - `sessionStage.test.ts`: `every stage change is logged with sessionId`;
    `session failure log carries the reason`.
- [ ] **Step 2:** `cd apps/agent && bun test test/installer.test.ts test/sessionStage.test.ts` — FAIL.
- [ ] **Step 3:** добавить логи.
- [ ] **Step 4:** тесты — PASS; весь `bun test` агента — PASS; `bun run check`.
- [ ] **Step 5:** `bun fmt` по изменённым файлам; commit `feat(agent): подробные логи установки и этапов сессии`.

### Task 9: Консоль облачного сервера, досылка перед удалением и логи решений скейлера

**Files:**
- Create: `apps/orchestrator/src/cloud/bootConsole.ts`
- Modify: `apps/orchestrator/src/cloud/Selectel.ts` (`consoleOutput`), `apps/orchestrator/src/cloud/cloudRows.ts`
  (`TickContext.memo`, `teardown`, `failRow`), `apps/orchestrator/src/cloud/CloudScaler.ts` (`tick`, `advance`
  booting→ready, решение `planScale`; правки руками), `apps/orchestrator/src/cloud/reconcile.ts`
- Modify: `apps/orchestrator/test/support.ts` (`makeFakeSelectel.consoleOutput`, руками)
- Test: `apps/orchestrator/test/bootConsole.test.ts`, `apps/orchestrator/test/cloudScaler.test.ts` (руками),
  `apps/orchestrator/test/cloudReconcile.test.ts`, `apps/orchestrator/test/selectel.test.ts`

**Interfaces:**
- Consumes: `insertBootLines` (Task 2), `AgentHub.requestLogFlush` (Task 3), `makeFakeHub.state.flush` (Task 3).
- Produces:
  - `Selectel.consoleOutput(osServerId: string): Effect<string, SelectelError>` —
    `POST servers/<id>/action {"os-getConsoleOutput":{}}` → `output`; 404 → `""`.
  - `parseConsole(text: string, readAt: Date): ReadonlyArray<{ at: Date; message: string }>` — без
    `\r` и ANSI-последовательностей, пустые строки пропускаются; строка `^(\d\d):(\d\d):(\d\d) (.*)` →
    время UTC той же даты, что `readAt` (позже `readAt` → минус сутки), `message` — остаток; иначе
    `at = readAt`, строка целиком. Искажённый не-ASCII — как есть.
  - `captureBootConsole(name: string, osServerId: string, now: Date): Effect<void, never, Db | Selectel>`
    — `consoleOutput` → `parseConsole` → `insertBootLines(name, …)`; ошибка Selectel —
    `Effect.logWarning("Cloud console read failed", { name, kind, message })`, дальше как обычно.
  - `TickContext.memo: Set<string>` (живёт в `CloudScaler.layer` рядом со `startedAt`);
    `CloudScaler.tick(now, startedAt, memo = new Set())`.
  - `prepareDelete(ctx: TickContext, row: CloudRow): Effect<boolean, never, Db | Selectel | AgentHub>` —
    `row.workerId` есть → `requestLogFlush(workerId, now)`, `"wait"` → `false`; затем, если в `memo` нет
    `console:<row.id>` и есть `osServerId`, — `captureBootConsole` и отметка в `memo`; `true`.
  - `teardown`: после проверки `workerBusy` и до первого `deleteServer` — `if (!(yield* prepareDelete(ctx, row))) return;`
    (тик не ждёт: следующая попытка — через 5 с). Предупреждение «delete postponed» — один раз на строку
    (`memo` `postponed:<row.id>`).
  - `advance` booting→ready: `captureBootConsole` и `Effect.logInfo("Cloud server ready", { name,
    workerId, bootSeconds })`; `failRow`: `Effect.logWarning("Cloud server failed", { name, reason, state })`.
  - Решение скейлера: `create > 0` или `drain` не пуст → `Effect.logInfo("Cloud scale decision",
    { create, drain, waiting, freeSlots, live, spare, min, max })`; при «ничего не делаю» — без лога.
    Ошибки Selectel API уже логируются (`Cloud server step failed`, `create failed`) — проверить, что
    у каждой есть `kind`, `status`, `message`.
  - `reconcile`: перед удалением сироты — `captureBootConsole(server.name, server.id, now)`.

- [ ] **Step 1: тесты** `apps/orchestrator/test/bootConsole.test.ts`:
  - `parseConsole takes UTC time from stamped lines and read time for the rest` — `"10:15:02 + docker
    pull"` при `readAt 2026-12-07T10:20Z` → `2026-12-07T10:15:02Z`; `"[    1.234] Linux version"` →
    `readAt`; `"23:59:58 x"` при `readAt 00:00:05Z` → предыдущие сутки;
  - `capture twice stores each console line once`;
  - `console read error is logged and does not fail`.
  В `cloudScaler.test.ts`:
  - `idle server delete waits for the agent's log flush, then deletes` (Review Focus 5) —
    `fake.state.flush = "wait"` → после тика `deleteServer` не вызван, тик завершился; `"go"` →
    следующий тик удаляет, перед `deleteServer` вызван `consoleOutput`, строки `boot` у `sel-…`;
  - `server that never connected gets boot lines before delete` — `booting` дольше таймаута подключения
    → `failed` → `teardown`: `consoleOutput` до `deleteServer`, строки в `logs`;
  - `console is read once per row even while Nova is still deleting` — 3 тика ожидания Nova →
    `consoleOutput` 1 раз;
  - `booting → ready captures console and logs Cloud server ready`;
  - `no decision log on idle ticks` — 5 тиков без изменений → ни одной строки `Cloud scale decision`.
  В `cloudReconcile.test.ts`: `orphan server console is captured before delete`.
  В `selectel.test.ts`: `consoleOutput posts os-getConsoleOutput and 404 returns empty`.
- [ ] **Step 2:** `cd apps/orchestrator && TEST_DATABASE_URL=postgres://cg:cg@127.0.0.1:5442/cloud_gaming bun test test/bootConsole.test.ts test/cloudScaler.test.ts test/cloudReconcile.test.ts test/selectel.test.ts` — FAIL.
- [ ] **Step 3:** реализовать `consoleOutput`, `bootConsole.ts`, правки `cloudRows.ts`, `CloudScaler.ts`,
  `reconcile.ts`, `support.ts`.
- [ ] **Step 4:** тесты — PASS; весь `bun test` оркестратора — PASS; `bun run check`.
- [ ] **Step 5:** `bun fmt` только по `bootConsole.ts`, `Selectel.ts`, `cloudRows.ts`, `reconcile.ts` и новым
  тестам; commit `feat(orchestrator): консоль облачного сервера в логи, досылка перед удалением`.

### Task 10: RPC `admin.logs.list` в api

**Files:**
- Modify: `packages/rpc/src/admin.ts`
- Create: `apps/api/src/admin/logs.ts`; Modify: `apps/api/src/admin/rpc.ts`
- Test: `apps/api/test/adminLogs.test.ts`

**Interfaces:**
- Consumes: `LogSource`, `LogLevelName` (Task 1); `queryLogs`, `LogQuery` (Task 2).
- Produces (`@cg/rpc`):
  - `AdminLogsQuery` = `{ workerId?, cloudServer?, sessionId?, installJobId?: String (≤ 64);
    sources?: Array(LogSource); minLevel?: LogLevelName; text?: String (≤ 200); from: String; to: String
    (ISO); before?: { at: String; id: Int }; afterId?: Int; limit?: Int 1..1000 }`.
  - `AdminLogLine` = `{ id: Int; at: String; source: LogSource; stream: NullOr(String); level:
    LogLevelName; message: String; fields: NullOr(Unknown); workerId, sessionId, installJobId,
    cloudServer: NullOr(String) }`; `AdminLogsPage` = `{ lines: Array(AdminLogLine); hasOlder: Boolean }`.
  - `Rpc.make("admin.logs.list", { payload: AdminLogsQuery, success: AdminLogsPage })` в `AdminRpcs`
    (доступ — тем же групповым middleware админа, что у остальных `admin.*`).
  - `adminLogsList(query: AdminLogsQuery): Effect<AdminLogsPage, never, Db>` в `apps/api/src/admin/logs.ts`
    — `limit` по умолчанию 300; `minLevel` → `levels` (`Info` → все, `Warn` → Warn/Error/Fatal,
    `Error` → Error/Fatal); `from`/`to` не разбираются или `from > to` → пустая страница; период
    больше 31 дня обрезается до 31 дня до `to`.

- [ ] **Step 1: тесты** `apps/api/test/adminLogs.test.ts` (по образцу `adminCloud.test.ts`):
  - `player gets Forbidden on admin.logs.list` (как `player gets Forbidden on every admin.cloud method`);
  - `filters by session and minLevel Warn` — строки Info/Warn/Error одной сессии → Warn и Error;
  - `cloudServer filter returns boot and agent lines of sel-xxxxxx`;
  - `paging older via before and new lines via afterId`;
  - `bad period returns an empty page, not an error`.
- [ ] **Step 2:** `cd apps/api && bun run test test/adminLogs.test.ts` — FAIL.
- [ ] **Step 3:** схемы в `admin.ts`, обработчик в `logs.ts`, регистрация в `rpc.ts`.
- [ ] **Step 4:** тест — PASS; `bun run test` в `apps/api` — PASS; `bun run check`.
- [ ] **Step 5:** `bun fmt` по изменённым файлам; commit `feat(api): чтение логов для админки`.

### Task 11: Вкладка «Логи» и ссылки «Логи» в админке

**Files:**
- Create: `apps/web/src/components/admin/LogsTab.tsx`, `apps/web/src/components/admin/logsSearch.ts`
- Modify: `apps/web/src/routes/admin.tsx` (`ADMIN_TABS`, `validateSearch`), `apps/web/src/rpc.ts`,
  `apps/web/test/moduleStubs.ts`
- Modify: `apps/web/src/components/admin/WorkerCard.tsx`, `CloudServersList.tsx`, `AdminSessionsTable.tsx`,
  `InstallsTab.tsx` (ссылка «Логи»)
- Test: `apps/web/test/adminLogs.test.tsx`, `apps/web/test/logsSearch.test.ts`

**Interfaces:**
- Consumes: `admin.logs.list`, `AdminLogsQuery`, `AdminLogLine`, `AdminLogsPage` (Task 10).
- Produces:
  - `rpc.ts`: `adminLogsListAtom = Api.mutation("admin.logs.list")` — вызывается императивно
    (`useAtomSet(…, { mode: "promiseExit" })`), страницы копятся в состоянии вкладки; `reactivityKeys`
    не передаются. В `rpcStub()` — `adminLogsListAtom: mutation()`.
  - `ADMIN_TABS` += `["logs", "Логи"]` (после «Установки»).
  - `logsSearch.ts`:
    ```ts
    export type LogsSearch = { worker?: string; cloud?: string; session?: string; install?: string;
      source?: LogSource; level?: LogLevelName; q?: string; from?: string; to?: string };
    export const LOGS_LINK_MARGIN_MS = 5 * 60_000;
    export const parseLogsSearch: (search: Record<string, unknown>) => LogsSearch; // неверное — отбрасывается
    export const logsLink: (filter: Pick<LogsSearch, "worker" | "cloud" | "session" | "install">,
      start: Date | string, end: Date | string | null) => { tab: "logs" } & LogsSearch;
      // from = start − 5 мин, to = end + 5 мин; end null (объект жив) → без to
    export const toQuery: (s: LogsSearch, now: Date) => AdminLogsQuery; // без from → now − 1 ч; без to → now
    export const mergeLines: (a: ReadonlyArray<AdminLogLine>, b: ReadonlyArray<AdminLogLine>) => AdminLogLine[];
      // без дублей по id, порядок (at, id)
    ```
    `validateSearch` возвращает `{ tab } & LogsSearch` (поля только для `tab = "logs"`).
  - `LogsTab`: фильтры — сервер, облачный сервер, сессия, установка (текстовые поля), источник, уровень
    (select), текст, период (`datetime-local`); применение — в URL search. Список моноширинный, новые
    снизу, при открытии прокручен вниз; верх списка в зоне видимости → запрос с `before` курсором первой
    строки, пока `hasOlder`; переключатель «следить» (по умолчанию включён, если в URL нет `to`) — раз в
    `LOGS_FOLLOW_INTERVAL_MS = 3000` запрос `afterId` = максимальный id, `mergeLines`, автопрокрутка вниз
    только если пользователь был внизу. Строка: время (локальное, с секундами), уровень цветом, источник
    (+ `stream`), сессия/установка/сервер короткими метками, текст; `fields` раскрываются по клику.
    Пусто — «Логов за этот период нет». Ошибка — сообщение и «Повторить».
  - Ссылки «Логи» (`<Link to="/admin" search={logsLink(...)}>`): `WorkerCard` — `{ worker: id }`,
    последний час (start = now − 1 ч, end null); `CloudServersList` — `{ cloud: name }`, `createdAt` …
    `deletedAt`; `AdminSessionsTable` — `{ session: id }`, `createdAt` … `endedAt`; `InstallsTab` —
    `{ install: id }`, `createdAt` … (`updatedAt` для завершённых, null для активных).

- [ ] **Step 1: тесты** `apps/web/test/logsSearch.test.ts`:
  - `logsLink adds 5 minute margins and omits to for live objects`;
  - `toQuery defaults to the last hour`;
  - `parseLogsSearch drops unknown source and level`;
  - `mergeLines dedupes by id and orders by at then id`.
  `apps/web/test/adminLogs.test.tsx` (мок `../src/rpc` через `...rpcStub()`, как `adminInstalls.test.tsx`):
  - `logs tab lists lines newest at the bottom with level and source`;
  - `opening from a session link sends sessionId and the session period` — `?tab=logs&session=s1&from=…&to=…`
    → первый вызов `adminLogsListAtom` с `sessionId "s1"`, `from`/`to` из URL, follow выключен;
  - `follow polls with afterId and appends new lines` (фейковые таймеры);
  - `empty result shows «Логов за этот период нет»`;
  - `session row has a «Логи» link to the logs tab` (в `adminSessions.test.tsx` или здесь).
  `moduleStubs.test.ts` — без правок, должен пройти с новым именем в `rpcStub()`.
- [ ] **Step 2:** `cd apps/web && bun test test/logsSearch.test.ts test/adminLogs.test.tsx` — FAIL.
- [ ] **Step 3:** реализовать `logsSearch.ts`, `LogsTab.tsx`, вкладку и ссылки, атом и заглушку.
- [ ] **Step 4:** тесты — PASS; весь `bun test` web — PASS (в т.ч. `moduleStubs.test.ts`); `bun run check`.
- [ ] **Step 5:** `bun fmt` по изменённым файлам; commit `feat(web): вкладка «Логи» и ссылки на логи в админке`.

### Task 12: Итоговая проверка

**Files:** — (только проверки; правки — по найденному, в задаче-владельце)

- [ ] **Step 1:** `bun run check` в корне — без ошибок.
- [ ] **Step 2:** все тесты: `packages/rpc`, `packages/db`, `apps/api` — `bun run test`; агент —
  `cd apps/agent && bun test`; оркестратор — из `apps/orchestrator`
  `TEST_DATABASE_URL=postgres://cg:cg@127.0.0.1:5442/cloud_gaming bun test`; web — `cd apps/web && bun test`.
  Ожидается: 0 fail.
- [ ] **Step 3:** миграция: `cd packages/db && bunx drizzle-kit generate --name check_logs` — «No schema
  changes» (если создала каталог — удалить, значит схема и миграция разошлись: исправить в Task 2).
- [ ] **Step 4:** сверка со спекой по пунктам: цели 1–7 (каждой — задача и тест), анти-цели (секреты —
  Task 1/3/5/6, блокировки — Task 4/5/9, память/диск — Task 2/4/5, совместимость — Task 3/5).
  `git grep -n "console.log" apps/agent/src/logs apps/orchestrator/src/logs` — пусто.
- [ ] **Step 5:** `git status` чистый, `git log --oneline main..` — коммиты задач 1–11; не пушить.
