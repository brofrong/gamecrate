# Ссылка на сессию: смотреть, играть вторым геймпадом, передать клавиатуру и мышь — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Владелец из меню стрима отправляет одну ссылку `/w/<код>`; гость без регистрации
вводит имя и смотрит стрим; владелец на лету выдаёт и забирает геймпад (места 2–4) и клавиатуру с
мышью, выгоняет гостя, отзывает ссылку.

**Architecture:** Защищённый режим Selkies 2.0.0: у каждого зрителя свой токен, главный ключ
`SELKIES_MASTER_TOKEN` придумывает и держит агент. Права гостей лежат в базе (`session_guests`,
версия `sessions.access_version`), оркестратор по `LISTEN session_access_changed` и таймеру
собирает полную таблицу токенов и шлёт агенту `SetStreamAccess`, агент делает `POST /api/tokens` в
свой контейнер. Прокси api узнаёт человека (владелец по cookie Better Auth, гость по cookie
`cg_guest`) и ставит апстриму `Authorization: Bearer <его токен>`.

**Tech Stack:** Bun, Effect 4.0.5 (`effect/unstable/rpc`, `effect/unstable/http`, `effect/unstable/socket`),
drizzle-orm 1.0.0-rc.4 + drizzle-kit, Postgres LISTEN/NOTIFY, React 19, `@effect/atom-react`,
TanStack Router, lucide-react, sonner, bun:test + Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-08-session-share-design.md`

Рабочая папка: `/Users/dmitiigorshkov/.t3/worktrees/imt-cloud-gaming/session-share`, ветка
`feat/session-share`. Перед первым запуском тестов — `bun install`.

## Global Constraints

- Главный ключ Selkies не покидает агент: его нет в протоколе, базе, логах, ответах api и аргументах
  `docker exec`. Токены владельца и гостей — `Schema.RedactedFromValue(Schema.String)` в протоколе
  агента, `LogSink.addSecret` на агенте.
- Совместимость в обе стороны: старый агент игнорирует `StartSession.streamToken` и стримит как
  сейчас; новый агент без `streamToken` не включает защищённый режим; сессия с
  `stream_protected = false` — прокси пускает владельца как сейчас, гостей нет, `canShare = false`.
- Значения из спеки: токен зрителя и главный ключ — 24 случайных байта base64url; секрет гостя —
  32 байта, в базе только sha256; код ссылки — 12 символов base62; `MAX_GUESTS_ONLINE = 8`,
  `MAX_GUEST_JOINS = 50`, онлайн = `last_seen_at` моложе 15 с; имя гостя 1–24 символа после
  обрезки, пусто — «Гость N»; места гостей 2–4, владелец — `controller`, `slot: 1`.
- Cookie гостя: `cg_guest=<guestId>.<секрет>; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=86400`.
- Гость не трогает `sessions.client_seen_at` и не тратит минуты; проверки тарифа у «Поделиться» нет;
  жизненный цикл сессии в оркестраторе не меняется.
- Тексты интерфейса — дословно из спеки (§7, §8); иконки — `lucide-react` (`Eye`, `Gamepad2`,
  `Keyboard`, `Mouse`, `X`), эмодзи в макетах — условность.
- Миграции — только через drizzle-kit (`cd packages/db && bunx drizzle-kit generate --name X`,
  свой SQL — `--custom --name X`), снапшоты руками не править.
- Тесты: `cd packages/db && bun test --env-file=../../.env`, то же для `apps/api` и
  `apps/orchestrator`; `apps/web`, `apps/agent`, `packages/rpc` — `bun test`; типы — `bun run check`
  из корня. В конце каждой задачи — тесты затронутых пакетов и `bun run check`.
- Форматировать только тронутые файлы (`bun fmt <файлы>`); не форматированы и правятся руками:
  `apps/web/src/components/Player.tsx`, `apps/orchestrator/src/config.ts`,
  `apps/orchestrator/test/support.ts`, `CloudScaler.ts`, `cloudScaler.test.ts`.
- Тесты web подменяют `../src/rpc` через `mock.module` на весь прогон: при новых экспортах `rpc.ts`
  держать полную форму экспорта в `apps/web/test/moduleStubs.ts` и в местах `mock.module("../src/rpc"`.
  Фикстуры `SessionView` (`satisfies SessionView`) во всех тестах получают `streamToken`.
- brofrong — прод-воркер: не трогать контейнеры `cg.session`, `/opt/cloud-gaming`, UDP 59000, не
  перезагружать. Стенд — только контейнер `share-spike` и файлы в `/raid/share-spike`.
- Комментарии и сообщения коммитов — по-русски; коммит кончается строкой
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Не пушить без слова владельца.

## Review Focus

1. Вошедший на сайт пользователь GameCrate, который не владелец, открывает ссылку гостя: GET, join и
   прокси пускают его как гостя по `cg_guest` (не 403 «чужая сессия»). Тесты — задачи 8 и 9.
2. RPC-сокет сайта открыт до того, как появилась cookie `cg_guest` (заголовки берутся из
   WebSocket-апгрейда): гость получил бы `Unauthorized`. Страница гостя создаёт отдельный `GuestApi`
   только после успешного join. Тест — задача 11.
3. Повтор iframe после 5xx или перезагрузка теряют `?token=` или `#shared`: владелец без токена не
   войдёт, гость без `#shared` выбьет остальных. Тесты — задачи 10 и 11.
4. Перезапуск агента во время показа: усыновление не должно слать таблицу «только владелец» (она
   выгнала бы гостей), таблицу присылает оркестратор после `Connected`. Тесты — задачи 4 и 6.
5. Два одновременных `share.setGuest` на последнее свободное место: один получает место, второй —
   `NoFreeGamepad`, без 500 и без дубля места. Тест — задача 7.

---

### Task 1: Проверка на стенде (6 пунктов спеки)

**Files:**
- Modify: `docs/superpowers/specs/2026-12-08-session-share-design.md` (новый раздел «Что показал стенд»)
- Ledger: `progress.md` исполнения — по строке «Решение:» на каждый пункт, который не подтвердился
- brofrong (вне репозитория): `/raid/share-spike/proxy.ts`

**Interfaces:**
- Produces: решения, которые меняют задачи 3, 5, 7, 8, 11 (таблица в шаге 9). Позже задачи читают
  ledger; без записанного решения от плана не отходить.

- [ ] **Step 1: Подготовить стенд.** `ssh brofrong 'docker ps --filter name=share-spike'`; если
  контейнера нет — `/raid/share-spike/run.sh` (он поднимает `share-spike` с `SELKIES_MASTER_TOKEN` из
  `tokens.env`, порт `127.0.0.1:18091`). `docker ps --filter label=cg.session` — только посмотреть,
  есть ли игроки на проде; пункт 4 делать, когда их нет.
- [ ] **Step 2: Пункт 6, проба.** С brofrong: `curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:18091/api/status`
  без заголовка и с `Authorization: Bearer $MASTER` (переменная из `tokens.env`, не печатать).
  Затем ровно команда пробы из задачи 4 внутри контейнера:
  `docker exec share-spike sh -c 'curl -fsS -o /dev/null --max-time 5 -H "Authorization: Bearer $SELKIES_MASTER_TOKEN" http://localhost:8080/api/status'; echo $?`.
  Ожидается: с ключом 200 и код выхода 0. Записать, что отвечает без ключа.
- [ ] **Step 3: Прокси-имитация.** `/raid/share-spike/proxy.ts` (Bun, `127.0.0.1:18092`): как наш
  прокси — режет `cookie` и `authorization` браузера, ставит `Authorization: Bearer <токен из
  ?as=owner|ga|gb>`, пробрасывает HTTP и WebSocket на `18091`, `url.search` уходит как есть. Доступ —
  `ssh -L 18092:127.0.0.1:18092 brofrong`. Relay и тоннель не участвуют: по коду они
  `Authorization` пропускают (`droppedRequestHeaders` в `apps/agent/src/TunnelClient.ts`, relay
  оркестратора); полная цепочка проверяется в задаче 12.
- [ ] **Step 4: Пункт 1.** Владелец: `http://localhost:18092/?token=<OWNER>` (Bearer владельца) —
  стрим идёт, клавиатура и мышь работают. Bearer владельца + чужой `?token=` — стрим идёт (Bearer
  первым). Без Bearer с выдуманным `?token=` — 401. Скриншоты — в `/tmp/share-spike`, тем же способом,
  что в пробнике.
- [ ] **Step 5: Пункт 2.** Гость A через прокси с `?token=<GA>#shared`, в таблице `slot: null`;
  затем `post` таблицы с `GA: slot 2` (`tables.sh`). Кнопки геймпада гостя A приходят во второй
  виртуальный геймпад без перезагрузки iframe — проверка как в пробнике.
- [ ] **Step 6: Пункт 3.** Владелец и гость подключены; та же таблица `post` 5 раз с паузой 2 с.
  В логах контейнера (`docker logs share-spike --since 1m`) нет новых подключений/закрытий
  WebSocket, у клиентов нет переподключения, ввод не прерывается.
- [ ] **Step 7: Пункт 4.** `nvidia-smi --query-gpu=encoder.stats.sessionCount --format=csv` при 1, 2
  и 3 зрителях. Растёт на каждого — Selkies кодирует на каждого зрителя; записать, сколько
  выдерживает GTX 1650 Super (сессии NVENC и `encoder.stats.averageFps`).
- [ ] **Step 8: Пункт 5 и служебные адреса.** Найти в коде Selkies в контейнере обработчики
  сообщений смены битрейта/разрешения и маршруты HTTP (`docker exec share-spike grep -rn ...`).
  Гость-`viewer` шлёт эти сообщения (консоль страницы гостя) — у владельца битрейт и разрешение не
  меняются. Записать все HTTP-пути, которым нужен главный ключ, кроме `/api/tokens`.
- [ ] **Step 9: Решения.** Для каждого пункта — строка в разделе спеки «Что показал стенд» и, при
  отклонении, «Решение:» в ledger:

  | Пункт не подтвердился | Решение |
  |---|---|
  | 1 | стоп, эскалация владельцу: дизайн прокси не работает |
  | 2 | задача 11: при выдаче места страница гостя перезагружает iframe с `#player<N>` вместо `#shared` |
  | 3 | задача 5: без повтора раз в 30 с; агент шлёт таблицу снова, только когда проба увидела перезапуск Selkies |
  | 4 (на каждого) | задачи 7–8: `MAX_GUESTS_ONLINE` = измеренный предел минус владелец; текст «Гости · N из M» берёт константу |
  | 5 (зритель меняет) | эскалация владельцу: запрет через окружение Selkies или принять |
  | 6 | проба с ключом остаётся в любом случае; если с ключом не 200 — эскалация |
  | ещё служебные пути (шаг 8) | задача 3: добавить их в `isSelkiesAdminPath` |

- [ ] **Step 10: Убрать за собой.** Остановить `proxy.ts`; `share-spike` оставить или остановить
  (`docker stop share-spike`), прод не трогать.
- [ ] **Step 11: Commit**

```bash
git add docs/superpowers/specs/2026-12-08-session-share-design.md
git commit -m "docs(spec): итоги стенда для ссылки на сессию"
```

---

### Task 2: База: колонки сессии, `session_guests`, уведомления

**Files:**
- Modify: `packages/db/src/schema/sessions.ts` (колонки `sessions` ~строка 222, новая таблица `sessionGuests`)
- Create: `packages/db/migrations/<ts>_session_share/` (generate), `packages/db/migrations/<ts>_session_share_notify/` (`--custom`)
- Test: `packages/db/test/sessionGuests.test.ts`, `packages/db/test/sessions.test.ts`

**Interfaces:**
- Produces: `sessions.streamToken: text | null`, `shareCode: text unique | null`,
  `accessVersion: integer not null default 0`, `accessAppliedVersion: integer | null`,
  `streamProtected: boolean not null default false`; таблица `sessionGuests` — `id` (text pk),
  `sessionId` (→ `sessions.id` on delete cascade), `name`, `secretHash`, `streamToken` (unique),
  `slot` (int null, check 2..4), `mkControl` (bool default false), `joinedAt`, `lastSeenAt`,
  `kickedAt` (timestamptz null); индексы `session_guests_slot_idx` (unique `(session_id, slot)`
  where `slot is not null and kicked_at is null`), `session_guests_mk_idx` (unique `(session_id)`
  where `mk_control and kicked_at is null`), `session_guests_session_idx`. Каналы:
  `session_access_changed` (payload — id сессии), `session_changed` (payload — id сессии, как сейчас).

- [ ] **Step 1: Написать падающие тесты** в `sessionGuests.test.ts` (хелперы `testDb.ts`):
  - «второй гость с тем же местом в сессии — ошибка уникальности»; «место выгнанного гостя можно занять»;
  - «mk_control у двух не выгнанных гостей одной сессии — ошибка»;
  - «slot 1 или 5 — ошибка check»;
  - «удаление сессии удаляет её гостей»;
  - «смена access_version шлёт session_access_changed с id сессии; смена last_input_at — нет»;
  - «вставка гостя и смена name/slot/mk_control/kicked_at шлют session_changed с id сессии; смена last_seen_at — нет».

  В `sessions.test.ts`: «смена share_code, access_version, access_applied_version, stream_protected
  шлёт session_changed» (иначе спиннер и ссылка у владельца не обновятся).
- [ ] **Step 2: Запустить — падают.** `cd packages/db && bun test --env-file=../../.env test/sessionGuests.test.ts test/sessions.test.ts`
- [ ] **Step 3: Схема и миграции.** Колонки и таблица в `sessions.ts` (хелпер `timestamptz`), затем
  `bunx drizzle-kit generate --name session_share`. Потом `--custom --name session_share_notify`:
  функция `session_access_changed_notify()` + триггер `AFTER UPDATE ON sessions WHEN (OLD.access_version IS DISTINCT FROM NEW.access_version)`;
  функция `session_guest_changed_notify()` (`pg_notify('session_changed', NEW.session_id)`) +
  триггеры на INSERT и на UPDATE с `WHEN` по `name, slot, mk_control, kicked_at`; пересоздать
  `session_changed_update_trigger` — список `WHEN` из `20261027075851_sessions_notify_stage` плюс
  `share_code, access_version, access_applied_version, stream_protected`.
- [ ] **Step 4: Запустить — проходят**, плюс весь `packages/db` и `bun run check`.
- [ ] **Step 5: Commit** — `feat(db): гости сессии, токены стрима и уведомления о доступе`

---

### Task 3: Протокол агента и общие помощники доступа

**Files:**
- Create: `packages/rpc/src/streamAccess.ts`
- Modify: `packages/rpc/src/agent.ts`, `packages/rpc/src/index.ts` (`export * from "./streamAccess"`)
- Test: `packages/rpc/test/agent.test.ts`, `packages/rpc/test/streamAccess.test.ts`

**Interfaces:**
- Produces (`streamAccess.ts`): `STREAM_ACCESS_CAPABILITY = "stream-access"`;
  `StreamAccessRole = Schema.Literals(["controller", "viewer"])`;
  `StreamAccessEntry = Schema.Struct({ token: Schema.RedactedFromValue(Schema.String), role: StreamAccessRole, slot: Schema.NullOr(Int 1..4), mkControl: Schema.Boolean })`;
  `isSelkiesAdminPath(path: string): boolean` — путь после префикса сессии;
  `maskStreamToken(text: string): string` — `token=<что угодно до & # пробела кавычки>` → `token=***`.
- Produces (`agent.ts`): `StartSession.streamToken: Schema.optional(Schema.RedactedFromValue(Schema.String))`;
  команда `SetStreamAccess { sessionId, version: Int ≥ 0, tokens: Array<StreamAccessEntry> }`;
  отчёты `StreamAccessApplied { sessionId, version }`, `StreamAccessFailed { sessionId, version, reason: String }`;
  `StreamReady.protected: Schema.optional(Schema.Boolean)`.

- [ ] **Step 1: Падающие тесты.**
  - `agent.test.ts`: «StartSession без streamToken декодируется (старый оркестратор)»; «streamToken
    декодируется в Redacted, кодируется обратно в строку»; «StreamReady без protected декодируется»;
    «SetStreamAccess со slot 0 или 5 — ошибка декодирования»; «StreamAccessApplied/Failed в AgentReport».
  - `streamAccess.test.ts`, таблица: `true` для `/api/tokens`, `/api/tokens/`, `/API/Tokens`,
    `//api//tokens`, `/api/%74okens`, `/api/tokens/x`, `/%zz` (не декодируется — считаем служебным);
    `false` для `/`, `/index.html`, `/api/status`, `/api/tokensx`, `/websocket`. Плюс пути из
    решения задачи 1, шаг 8.
  - `maskStreamToken("GET /stream/x/?token=abc&y=1")` → `"GET /stream/x/?token=***&y=1"`; без
    `token=` строка не меняется.
- [ ] **Step 2: Запустить — падают.** `cd packages/rpc && bun test`
- [ ] **Step 3: Реализовать.** `isSelkiesAdminPath`: `decodeURIComponent` (исключение → `true`),
  схлопнуть `/+`, в нижний регистр, убрать хвостовой `/`, совпадение с `/api/tokens` или префиксом
  `/api/tokens/`.
- [ ] **Step 4: Запустить — проходят**, `bun run check` (оркестратор и агент собираются: новые теги
  в union ещё не обработаны — `switch` с `default` их пропускает; если где-то исчерпывающий
  `switch` — добавить ветку-заглушку с логом).
- [ ] **Step 5: Commit** — `feat(rpc): протокол доступа к стриму для агента`

---

### Task 4: Агент: защищённый старт, проба с ключом, усыновление

**Files:**
- Create: `apps/agent/src/StreamAccess.ts`
- Modify: `apps/agent/src/SessionSupervisor.ts` (`failReasons` :173, `sessionSpec` :334, `commands.probe` :398, `Session` :477, `waitReady` ~683, `launch` ~1547, `lifecycle` ~1561, повтор StartSession ~1697, `adoptRunning` ~1852, `cleanupOnce` ~1150), `images/session/README.md` (таблица «Контракт контейнера», строка после `PASSWD` ~171)
- Test: `apps/agent/test/streamAccess.test.ts`, `apps/agent/test/supervisor.test.ts`

**Interfaces:**
- Consumes: `StartSession.streamToken`, `StreamReady.protected`, `StreamAccessEntry` (задача 3).
- Produces (`StreamAccess.ts`): `streamMasterToken(): string` (24 байта base64url);
  `selkiesTokenTable(tokens: ReadonlyArray<StreamAccessEntry>): Record<string, { role: "controller" | "viewer"; slot: number | null; mk_control: boolean }>`;
  `postTokens(base: string, master: string, table: SelkiesTokenTable): Effect<void, StreamAccessError>`
  — `fetch(`${base}/api/tokens`, POST, Bearer, таймаут 5 с)`, не-2xx → `StreamAccessError { status }`
  (без ключа и токенов в тексте). `base` — `TunnelUpstream` (в тестах — фейковый Selkies на `Bun.serve`).
- Produces (`SessionSupervisor.ts`): поля `Session.masterToken: string | undefined`,
  `Session.access: { version: number; tokens: ReadonlyArray<StreamAccessEntry> } | undefined`;
  `failReasons.streamAccess = "Не удалось включить защищённый стрим"`;
  `commands.probeWithKey = ["sh", "-c", 'curl -fsS -o /dev/null --max-time 5 -H "Authorization: Bearer $SELKIES_MASTER_TOKEN" http://localhost:8080/api/status']`;
  `sessionSpec(config, command, password, masterToken?: string)` кладёт `SELKIES_MASTER_TOKEN`.

- [ ] **Step 1: Падающие тесты** (`streamAccess.test.ts`): «selkiesTokenTable: ключи — значения
  токенов, mk_control булев»; «postTokens шлёт Bearer ключа и JSON таблицы»; «401 → StreamAccessError
  со status, в сообщении нет ключа».
- [ ] **Step 2: Падающие тесты** (`supervisor.test.ts`, фейки из `fakes.ts`):
  - «StartSession со streamToken: в окружении контейнера SELKIES_MASTER_TOKEN длиной 32, не равный streamToken»;
  - «таблица “только владелец” уходит в Selkies до StreamReady»: фейк записал один POST с Bearer =
    ключ из окружения и телом `{ [owner]: { role: "controller", slot: 1, mk_control: true } }`, затем
    отчёт `StreamReady { protected: true }`;
  - «/api/tokens отвечает 500 до таймаута старта — Failed с failReasons.streamAccess, StreamReady нет» (TestClock);
  - «защищённая сессия пробуется commands.probeWithKey, ключа в аргументах docker exec нет»;
  - «без streamToken: окружения ключа нет, проба commands.probe, StreamReady.protected = false»;
  - «усыновление с ключом в docker inspect: POST не шлётся, StreamReady.protected = true; без ключа — false» (Review Focus 4);
  - «повторный StartSession готовой сессии повторяет StreamReady с тем же protected»;
  - «главный ключ передан в LogSink.addSecret при старте и при усыновлении, снят в cleanupOnce».
- [ ] **Step 3: Запустить — падают.** `cd apps/agent && bun test test/supervisor.test.ts test/streamAccess.test.ts`
- [ ] **Step 4: Реализовать.** В `launch`: `streamToken` есть → `masterToken = streamMasterToken()`,
  `addSecret` ключа и токена владельца. В `lifecycle` после `waitReady`: при `masterToken` —
  `postTokens` таблицы владельца с повтором каждые `READY_POLL` до дедлайна `READY_TIMEOUT`, затем
  `StreamReady { streamUrl, protected }`. Усыновление: `envValue(inspected?.env, "SELKIES_MASTER_TOKEN")`,
  POST нет. Строка README: `SELKIES_MASTER_TOKEN` — главный ключ защищённого режима Selkies, задаёт
  агент, если оркестратор прислал токен владельца; не задан — стрим без токенов, как раньше.
- [ ] **Step 5: Запустить — проходят**, весь `apps/agent`, `bun run check`.
- [ ] **Step 6: Commit** — `feat(agent): защищённый стрим Selkies с ключом у агента`

---

### Task 5: Агент: `SetStreamAccess`, повтор таблицы, способность, отказ тоннеля

**Files:**
- Modify: `apps/agent/src/SessionSupervisor.ts` (`SessionCommand` :199, `handle` ~2113), `apps/agent/src/OrchestratorLink.ts` (capabilities :155), `apps/agent/src/TunnelClient.ts` (отказ по пути; `maskStreamToken` в `cause` логов ~451–472)
- Test: `apps/agent/test/supervisor.test.ts`, `apps/agent/test/link.test.ts`, `apps/agent/test/tunnelClient.test.ts`

**Interfaces:**
- Consumes: `SetStreamAccess`, `StreamAccessApplied/Failed`, `STREAM_ACCESS_CAPABILITY`,
  `isSelkiesAdminPath`, `maskStreamToken` (задача 3); `postTokens`, `selkiesTokenTable`, `Session.access` (задача 4).
- Produces: `SessionCommand = Extract<AgentCommand, { _tag: "StartSession" | "StopSession" | "SetStreamAccess" }>`;
  `ACCESS_REPOST_INTERVAL = Duration.seconds(30)`; агент объявляет `capabilities: [LOGS_CAPABILITY, STREAM_ACCESS_CAPABILITY]`.

- [ ] **Step 1: Падающие тесты** (`supervisor.test.ts`):
  - «SetStreamAccess: полная таблица уходит в Selkies, отчёт StreamAccessApplied с той же версией»;
  - «версия старше применённой игнорируется: POST и отчёта нет»;
  - «та же версия повторно — POST и Applied (оркестратор сбросил applied после Connected)»;
  - «Selkies 500 — StreamAccessFailed с версией, в reason нет токенов»;
  - «чужая или незащищённая сессия — StreamAccessFailed, POST нет»;
  - «каждые 30 с повторяет последнюю таблицу (TestClock.adjust(30 s)); усыновлённая без таблицы — POST нет»;
  - «токены гостей переданы в addSecret; выбывший из таблицы токен снят removeSecret».
- [ ] **Step 2: Падающие тесты:** `link.test.ts` — «agent.connect объявляет logs и stream-access»;
  `tunnelClient.test.ts` — «отказывает в /api/tokens, /API/tokens/ и /api/%74okens даже своей
  сессии» (по образцу «refuses a session it does not run»).
- [ ] **Step 3: Запустить — падают.** `cd apps/agent && bun test`
- [ ] **Step 4: Реализовать.** `SetStreamAccess` идёт в `supervisor.handle` через `default` в
  `OrchestratorLink.route`. Повтор — fiber в `scope` сессии, стартует после `StreamReady` защищённой
  сессии. Если решение задачи 1 по пункту 3 — «не повторять», вместо таймера повтор после того, как
  проба увидела перезапуск Selkies.
- [ ] **Step 5: Запустить — проходят**, `bun run check`.
- [ ] **Step 6: Commit** — `feat(agent): применение таблицы доступа к стриму`

---

### Task 6: Оркестратор: таблица доступа, версии, флаг `stream_protected`

**Files:**
- Create: `apps/orchestrator/src/StreamAccess.ts`
- Modify: `apps/orchestrator/src/SessionRepo.ts` (`setStreamUrl` :384 и новые методы), `apps/orchestrator/src/SessionRunner.ts` (`handle`, `tick`), `apps/orchestrator/src/Scheduler.ts` (`StartSession` :688), `apps/orchestrator/src/main.ts` (:84), `apps/orchestrator/src/relay.ts` (`maskStreamToken` в `cause` логов)
- Test: `apps/orchestrator/test/streamAccess.test.ts`, `apps/orchestrator/test/runner.test.ts`, `apps/orchestrator/test/scheduler.test.ts`

**Interfaces:**
- Consumes: колонки и `sessionGuests` (задача 2); протокол (задача 3).
- Produces:
  - `accessTable(owner: { streamToken: string }, guests: ReadonlyArray<{ streamToken: string; slot: number | null; mkControl: boolean }>, shareActive: boolean): ReadonlyArray<StreamAccessEntry>`
    — владелец `controller`, `slot: 1`, `mkControl: !guests.some(g => g.mkControl)`; гости `viewer` —
    только при `shareActive`; выгнанных репозиторий не отдаёт.
  - `SessionRepo.setStreamUrl(workerId, sessionId, streamUrl, streamProtected: boolean)`;
    `pendingAccess(sessionId?: string): Effect<ReadonlyArray<PendingAccess>>` — активные, `stream_url`
    не null, `stream_protected`, `stream_token` не null, `access_applied_version` null или меньше
    `access_version`; `PendingAccess = { sessionId, workerId, version, streamToken, shareActive, guests }`;
    `markAccessApplied(workerId, sessionId, version)` — `greatest(coalesce(applied, -1), version)`;
    `resetAccessApplied(workerId)` — null у активных сессий сервера.
  - `syncAccess(sessionId?: string): Effect<void, never, SessionRepo | AgentHub>` — шлёт
    `SetStreamAccess` только агентам с `STREAM_ACCESS_CAPABILITY` (`hub.info(workerId)?.capabilities`).
  - `StreamAccessListener.layer` — `LISTEN session_access_changed` через `db.$client.listen` с
    повтором раз в 1 с (по образцу `apps/api/src/session/SessionEvents.ts`) → `syncAccess(payload)`.

- [ ] **Step 1: Падающие тесты** (`streamAccess.test.ts`): «только владелец — controller, slot 1,
  mkControl true»; «гость с mk — у владельца mkControl false, гость viewer с mkControl»; «гость с
  местом 3 — viewer slot 3»; «ссылка отозвана — только владелец».
- [ ] **Step 2: Падающие тесты** (`runner.test.ts`, хелперы `support.ts`):
  - «StreamReady protected=true пишет stream_protected = true; без protected — false»;
  - «StreamAccessApplied 5 после 7 оставляет access_applied_version = 7»;
  - «Connected сбрасывает access_applied_version сессий этого сервера, следующий тик снова шлёт SetStreamAccess» (Review Focus 4);
  - «тик шлёт SetStreamAccess с полной таблицей и текущей версией; при applied == version — не шлёт»;
  - «серверу без способности stream-access не шлёт»;
  - «UPDATE access_version → SetStreamAccess без ожидания тика (слушатель)»;
  - «StreamAccessFailed — предупреждение в логе с sessionId и версией».
  
  `scheduler.test.ts`: «StartSession со streamToken только агенту со способностью stream-access;
  старому агенту и сессии без stream_token — без поля».
- [ ] **Step 3: Запустить — падают.** `cd apps/orchestrator && bun test --env-file=../../.env test/streamAccess.test.ts test/runner.test.ts test/scheduler.test.ts`
- [ ] **Step 4: Реализовать.** `SessionRunner.handle`: `Connected` → `resetAccessApplied` перед
  `reconcile`; `StreamReady` → `setStreamUrl(..., report.protected === true)`; `StreamAccessApplied`
  → `markAccessApplied`; `tick` → `syncAccess()`. Слушатель — в `main.ts` рядом с `SessionRunner.layer`.
- [ ] **Step 5: Запустить — проходят**, весь `apps/orchestrator`, `bun run check`.
- [ ] **Step 6: Commit** — `feat(orchestrator): рассылка таблицы доступа к стриму агентам`

---

### Task 7: api, сторона владельца: токен при старте, `SessionView.streamToken`, RPC «Поделиться»

**Files:**
- Create: `packages/rpc/src/share.ts`, `apps/api/src/share/tokens.ts`, `apps/api/src/share/ShareRepo.ts`, `apps/api/src/share/rpc.ts`
- Modify: `packages/rpc/src/session.ts` (`SessionView`), `packages/rpc/src/index.ts` (`AppRpcs` + `ShareRpcs`), `apps/api/src/session/SessionRepo.ts` (`startSession` :507, вид сессии ~383), `apps/api/src/http.ts` (`RpcHandlers`)
- Modify (фикстуры): `apps/web/test/*` с `satisfies SessionView`, `apps/api/test/session.test.ts`
- Test: `apps/api/test/share.test.ts`, `apps/api/test/session.test.ts`

**Interfaces:**
- Produces (`packages/rpc/src/share.ts`): `MAX_GUESTS_ONLINE = 8`, `MAX_GUEST_JOINS = 50`,
  `GUEST_ONLINE_MS = 15_000`, `GUEST_COOKIE = "cg_guest"`, `GUEST_NAME_MAX = 24`,
  `SHARE_CODE_LENGTH = 12`, `isShareCode(s): boolean` (`/^[0-9A-Za-z]{12}$/`);
  `ShareGuestRow = { id, name, online: boolean, slot: number | null, mkControl: boolean }`;
  `ShareOwnerView = { canShare: boolean, unavailable: "old_session" | "old_server" | null, code: string | null, guests: ShareGuestRow[], pending: boolean }`;
  ошибки `ShareUnavailable { reason }`, `NoFreeGamepad`, `GuestNotFound`;
  `ShareRpcs` (`.middleware(AuthMiddleware)`): `share.watch {sessionId}` (поток `ShareOwnerView`),
  `share.create {sessionId}` → `{ code }`, `share.revoke {sessionId}`,
  `share.setGuest {guestId, gamepad, mkControl}`, `share.kick {guestId}`, `share.takeBackInput {sessionId}`.
- Produces (`SessionView`): `streamToken: Schema.NullOr(Schema.String)` — `stream_token`, если
  `stream_protected`, иначе `null`.
- Produces (`apps/api/src/share/tokens.ts`): `newStreamToken()`, `newShareCode()`, `newGuestSecret()`, `sha256Hex(s)`.
- Правила: `canShare = active && stream_token != null && (stream_url == null || stream_protected)`;
  `unavailable = stream_token == null ? "old_session" : stream_url != null && !stream_protected ? "old_server" : null`;
  `pending = access_applied_version == null || access_applied_version < access_version`. Сайт строит
  адрес сам: `${location.origin}/w/${code}` (сервер не знает домен витрины). Каждая правка доступа —
  одна транзакция с `select … for update` строки сессии и `access_version + 1`.

- [ ] **Step 1: Падающие тесты** (`share.test.ts`, как `session.test.ts`):
  - «share.create: код из 12 символов base62, повторно тот же; access_version +1 один раз»;
  - «share.create в очереди (stream_url null) — можно»;
  - «сессия без stream_token — ShareUnavailable; watch: canShare false, unavailable old_session»;
  - «стрим готов, stream_protected false — watch: unavailable old_server»;
  - «чужая или завершённая сессия — SessionNotFound во всех share.*»;
  - «setGuest gamepad: места 2, 3, 4 по порядку; четвёртому — NoFreeGamepad»;
  - «два параллельных setGuest на последнее место: одно место выдано, второй — NoFreeGamepad, место не задвоено» (Review Focus 5);
  - «setGuest mkControl переносит клавиатуру от прежнего гостя; gamepad и mkControl вместе»;
  - «kick: kicked_at, место и mk сняты, гость пропал из watch»;
  - «revoke: share_code null, все гости выгнаны, версия +1»;
  - «takeBackInput снимает mk у всех»;
  - «watch: online по last_seen_at моложе 15 с; pending по версиям; новое значение после входа гостя».
  
  В `session.test.ts`: «session.start кладёт stream_token из 32 символов base64url»;
  «SessionView.streamToken null, пока stream_protected false».
- [ ] **Step 2: Запустить — падают.** `cd apps/api && bun test --env-file=../../.env test/share.test.ts test/session.test.ts`
- [ ] **Step 3: Реализовать** `ShareRepo` (методы `ownerView`, `createLink`, `revoke`, `setGuest`,
  `kick`, `takeBackInput`), хендлеры и поток `share.watch` (по образцу `session.watchActive`:
  `SessionEvents` + перечит раз в 5 с). Нарушение уникального индекса места (`23505`) → `NoFreeGamepad`.
  Фикстуры `SessionView` — `streamToken: null`.
- [ ] **Step 4: Запустить — проходят**, плюс `cd apps/web && bun test`, `bun run check`.
- [ ] **Step 5: Commit** — `feat(api): ссылка на сессию и права гостей для владельца`

---

### Task 8: api, сторона гостя: HTTP-вход, cookie, `GuestMiddleware`, поток гостя

**Files:**
- Create: `apps/api/src/share/guestCookie.ts`, `apps/api/src/share/routes.ts`
- Modify: `packages/rpc/src/share.ts`, `packages/rpc/src/index.ts` (`AppRpcs` + `ShareGuestRpcs`), `apps/api/src/share/ShareRepo.ts`, `apps/api/src/share/rpc.ts`, `apps/api/src/auth/currentUser.ts` (`GuestMiddlewareLive` в `RpcMiddlewares`), `apps/api/src/http.ts` (`ShareRoute` в `HttpApp`), `apps/api/src/session/SessionRepo.ts` (экспорт `clampInputAge`)
- Test: `apps/api/test/shareGuest.test.ts`

**Interfaces:**
- Produces (`packages/rpc/src/share.ts`): `CurrentGuest = { guestId, sessionId }`;
  `GuestMiddleware = RpcMiddleware.Service<GuestMiddleware, { provides: CurrentGuest }>()("@cg/rpc/GuestMiddleware", { error: Unauthorized })`;
  `ShareGuestView = { sessionId, sessionState, streamReady, linkActive, name, slot, mkControl, kicked, streamToken: string | null }`;
  `ShareGuestRpcs` (`.middleware(GuestMiddleware)`): `share.watchGuest` (без параметров, поток),
  `share.guestHeartbeat { inputAgeMs }`.
- Produces (`guestCookie.ts`): `type GuestCookie = { guestId: string; secret: string }`,
  `parseGuestCookie(cookieHeader: string | null): GuestCookie | null`,
  `guestSetCookie(guestId, secret): string`.
- Produces (`ShareRepo`): `shareInfo(code, userId | null, cookie)`, `join(code, name, cookie)`,
  `guestByCookie(cookie): Effect<GuestRow | null>` (сравнение sha256 через `timingSafeEqual`, выгнанные
  тоже — решают хендлеры), `guestView(guestId, now)`, `guestHeartbeat(guestId, inputAgeMs, now)`.
- HTTP: `GET /api/share/:code` → `{ state: "ok" | "ended" | "revoked" | "full" | "kicked", game: { title, cover } | null, joined: boolean, ownerSessionId?: string }`
  (неизвестный код — `revoked`: после отзыва код не хранится, текст тот же; `ownerSessionId` — только
  вошедшему владельцу). `POST /api/share/:code/join {name}` → `200 { sessionId }` + `Set-Cookie`;
  отказ — `409 { state }`, выгнанный — `403 { state: "kicked" }`, чужой Origin — 403.
- `linkActive = share_code != null && (stream_url == null || stream_protected)`; `streamToken` гостю —
  только при `streamReady && stream_protected && linkActive && !kicked`.

- [ ] **Step 1: Падающие тесты** (`shareGuest.test.ts`):
  - «GET неизвестного и кривого кода — revoked, game null»;
  - «GET действующей — ok с title и cover, в ответе нет userId, email, имени владельца»;
  - «GET после конца сессии — ended»;
  - «join: Set-Cookie `cg_guest=<id>.<секрет>; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=86400`; в базе sha256 секрета, самого секрета нет; access_version +1»;
  - «пустое имя — «Гость 1», затем «Гость 2»; имя длиннее 24 обрезается до 24»;
  - «9-й вход при 8 онлайн — 409 full; гость с last_seen_at 16 с назад не считается»;
  - «51-й вход — 409 full»;
  - «join без Origin или с чужим Origin — 403»;
  - «повторный join с живой cookie этой сессии — тот же sessionId, новой строки нет»;
  - «выгнанный с cookie: GET kicked, join 403»;
  - «вошедший на сайт не владелец: GET ok без ownerSessionId, join выдаёт cookie гостя» (Review Focus 1);
  - «вошедший владелец: GET с ownerSessionId»;
  - «watchGuest без cookie или с чужим секретом — Unauthorized»;
  - «watchGuest: streamToken null, пока стрим не готов или не защищён; kicked после kick; linkActive false после revoke»;
  - «guestHeartbeat зрителя: last_seen_at обновлён, last_input_at и client_seen_at — нет»;
  - «guestHeartbeat гостя с местом: last_input_at = greatest(прежний, now − inputAgeMs)»;
  - «guestHeartbeat выгнанного ничего не меняет».
- [ ] **Step 2: Запустить — падают.** `cd apps/api && bun test --env-file=../../.env test/shareGuest.test.ts`
- [ ] **Step 3: Реализовать.** `join` — транзакция с `for update` строки сессии: активна,
  `share_code = code`, онлайн < `MAX_GUESTS_ONLINE`, всего < `MAX_GUEST_JOINS`. Origin на POST — та же
  проверка, что у `/rpc` в `http.ts`. `GuestMiddlewareLive` читает `cookie` из заголовков RPC.
  `share.watchGuest` — `SessionEvents` по `sessionId` гостя + перечит раз в 5 с.
- [ ] **Step 4: Запустить — проходят**, весь `apps/api`, `bun run check`.
- [ ] **Step 5: Commit** — `feat(api): вход гостя по ссылке и его состояние`

---

### Task 9: Прокси стрима: владелец и гость с Bearer, служебные пути закрыты

**Files:**
- Modify: `apps/api/src/session/streamProxy.ts` (`forwardRequestHeaders`, `proxyWebSocket`, `handle`, логи :241, :275, :297), `apps/api/src/share/ShareRepo.ts`
- Test: `apps/api/test/streamProxy.test.ts`

**Interfaces:**
- Consumes: `isSelkiesAdminPath`, `maskStreamToken` (задача 3); `parseGuestCookie`, `guestByCookie` (задача 8).
- Produces: `ShareRepo.streamAccessOf(userId: string | null, cookie: GuestCookie | null, sessionId): Effect<{ streamUrl: string; bearer: string | null } | null>`
  — сначала владелец (`bearer = stream_protected ? stream_token : null`), иначе гость этой сессии, не
  выгнан, `share_code` не null, `stream_protected` → его токен; иначе `null` (403).
  `forwardRequestHeaders(request, relaySecret, bearer: string | null)`.

- [ ] **Step 1: Падающие тесты** (фейковый апстрим записывает заголовки):
  - «владелец защищённой сессии: Authorization: Bearer <stream_token> на HTTP и на открытии WebSocket»;
  - «незащищённая сессия: владелец без Authorization, как раньше» (старые тесты зелёные);
  - «гость своей сессии по cg_guest: Bearer его токена; cookie браузера апстриму не уходит»;
  - «гость чужой сессии, выгнанный, после отзыва ссылки, с неверным секретом, в незащищённой сессии — 403»;
  - «вошедший на сайт не владелец с cookie гостя — пускается как гость» (Review Focus 1);
  - «/stream/<id>/api/tokens, /API/Tokens/, /api/%74okens — 403 на GET и POST даже владельцу»;
  - «Authorization из браузера не доходит до апстрима»;
  - «в логе сбоя апстрима нет значения token=».
- [ ] **Step 2: Запустить — падают.** `cd apps/api && bun test --env-file=../../.env test/streamProxy.test.ts`
- [ ] **Step 3: Реализовать.** Проверка служебного пути — после проверок пути и id, до авторизации.
  `cg_guest` читается из заголовка `cookie` до того, как он режется. Origin — как сейчас.
- [ ] **Step 4: Запустить — проходят**, весь `apps/api`, `bun run check`.
- [ ] **Step 5: Commit** — `feat(api): прокси стрима с токеном для владельца и гостей`

---

### Task 10: Сайт, владелец: токен в iframe, раздел «Поделиться», плашка, тост

**Files:**
- Create: `apps/web/src/lib/streamSrc.ts`, `apps/web/src/components/session/SharePanel.tsx`, `apps/web/src/components/session/InputTakenBar.tsx`, `apps/web/src/components/session/useShare.ts`
- Modify: `apps/web/src/rpc.ts` (`shareWatchAtom`, мутации), `apps/web/src/components/Player.tsx` (`StreamFrame`, вручную, без `bun fmt`), `apps/web/src/components/session/SessionControls.tsx` (:341), `apps/web/src/components/session/SessionMenu.tsx`, `apps/web/src/routes/session.$id.tsx`, `apps/web/test/moduleStubs.ts`
- Test: `apps/web/test/streamSrc.test.ts`, `apps/web/test/sharePanel.test.tsx`, `apps/web/test/sessionMenu.test.tsx`, `apps/web/test/player.test.tsx` (создать)

**Interfaces:**
- Consumes: `ShareRpcs`, `ShareOwnerView`, `SessionView.streamToken` (задача 7).
- Produces: `streamFrameSrc(sessionId: string, token: string | null, viewer: boolean): string` —
  `/stream/<id>/`, `/stream/<id>/?token=<encodeURIComponent(token)>`, у зрителя ещё `#shared`;
  `StreamFrame({ sessionId, token, viewer, hidden, onLoad, ref })` — повтор после 5xx ставит тот же
  `streamFrameSrc` (не голый `/stream/<id>/`); `shareWatchAtom = Atom.family((sessionId) => …"share.watch")`,
  `shareCreateAtom`, `shareRevokeAtom`, `shareSetGuestAtom`, `shareKickAtom`, `shareTakeBackAtom`
  (`Api.mutation`); `useShare(sessionId): ShareController` (вид + действия + тост по разнице id гостей,
  первое значение — без тоста); проп `share?: ShareController` идёт `Player` → `SessionControls` → `SessionMenu`.

- [ ] **Step 1: Падающие тесты:**
  - `streamSrc.test.ts`: три вида адреса и экранирование токена;
  - `player.test.tsx`: «iframe защищённой сессии — src с ?token=; после 5xx повтор сохраняет ?token=» (Review Focus 3);
  - `sharePanel.test.tsx`:
    - «ссылки нет — «Создать ссылку» и «Друзья смогут смотреть или играть вместе с вами», клик → share.create»;
    - «заголовок «Гости · 3 из 8» (MAX_GUESTS_ONLINE); выгнанные не показываются»;
    - «после отзыва — кнопка «Новая ссылка» → share.create»;
    - «ссылка — location.origin + /w/<код>; «Копировать» → navigator.clipboard.writeText; отказ — выделенное поле»;
    - «строка гостя: ● онлайн / ○ нет, номер места на геймпаде; клик геймпада → setGuest {gamepad: true, mkControl: false}; повторный клик снимает»;
    - «три места заняты — геймпад неактивен с подсказкой «Все геймпады заняты»»;
    - «✕ → share.kick; «Отозвать ссылку» → share.revoke»;
    - «unavailable old_session — «Для этой сессии недоступно: запустите игру заново»; old_server — «Сервер ещё не обновлён»»;
    - «pending — спиннер на нажатой иконке»;
    - «новый гость в потоке — toast «Вася подключился»; первое значение — без тоста»;
    - «клавиатура у гостя — плашка поверх стрима с «Вернуть себе» → share.takeBackInput»;
  - `sessionMenu.test.tsx`: «раздел «Поделиться» над «Закончить игру»».
- [ ] **Step 2: Запустить — падают.** `cd apps/web && bun test test/streamSrc.test.ts test/sharePanel.test.tsx test/sessionMenu.test.tsx test/player.test.tsx`
- [ ] **Step 3: Реализовать.** Плашка: «Клавиатура и мышь у гостя {имя} · Вернуть себе» (имя гостя не
  склоняется, поэтому не «у Маши»). Esc-меню владельца не меняется.
- [ ] **Step 4: Запустить — проходят**, весь `apps/web`, `bun run check`.
- [ ] **Step 5: Commit** — `feat(web): раздел «Поделиться» и токен стрима владельца`

---

### Task 11: Сайт, гость: страница `/w/$code`

**Files:**
- Create: `apps/web/src/routes/w.$code.tsx`, `apps/web/src/guest/GuestApi.ts`, `apps/web/src/guest/GuestStream.tsx`
- Modify: `apps/web/src/main.tsx` (маршрут в `rootRoute.addChildren`), `apps/web/test/router.tsx` (если перечисляет маршруты)
- Test: `apps/web/test/guestPage.test.tsx`

**Interfaces:**
- Consumes: HTTP `/api/share/:code` и `/join`, `ShareGuestRpcs`, `ShareGuestView` (задача 8);
  `streamFrameSrc`, `StreamFrame` (задача 10); `listenForInput` / `createGamepadWatcher` (`src/lib/inputActivity.ts`).
- Produces: `class GuestApi extends AtomRpc.Service<GuestApi>()("@cg/web/GuestApi", { group: ShareGuestRpcs, protocol: … })`
  — тот же протокол, что `Api` в `src/rpc.ts`, но создаётся только после успешного join (компонент с
  ним монтируется по `joined`), поэтому сокет открывается уже с cookie `cg_guest`.

- [ ] **Step 1: Падающие тесты:**
  - «форма: обложка, «Вас пригласили в игру Megabonk», поле «Ваше имя», «Смотреть», «Без регистрации. Играть дадут, если владелец выдаст геймпад или клавиатуру»»;
  - ««Смотреть» → POST /api/share/<код>/join {name}, затем iframe /stream/<id>/?token=<t>#shared без selkiesBridge»;
  - «GuestApi создаётся только после успешного join» (Review Focus 2);
  - «joined = true — без формы; ownerSessionId — переход на /session/<id>»;
  - «revoked / ended / full / kicked — «Ссылка больше не действует» / «Сессия завершена» / «Все места заняты, попробуйте позже» / «Владелец отключил вас от сессии»»;
  - «watchGuest: kicked → «Владелец отключил вас от сессии»; linkActive false → «Ссылка больше не действует»; стрим не готов → «Игра ещё запускается…»»;
  - «sessionState disconnected или idle_warning — стрим остаётся, плашка «Владелец отошёл — сессия может завершиться»»;
  - «плашка: «👁 Вы смотрите · Вася»; место 2 — «🎮 Вы игрок 2 — нажмите любую кнопку геймпада»; mk — «⌨️🖱 У вас клавиатура и мышь — кликните по игре»; гаснет через 4 с без движения мыши»;
  - «выдали место — плашка «Вам дали геймпад: вы игрок 2» на 4 с»;
  - ««На весь экран» → requestFullscreen; «Выйти» → лендинг витрины»;
  - «heartbeat раз в 5 с с inputAgeMs; после «Выйти» не шлётся»;
  - «повтор iframe после 5xx сохраняет ?token= и #shared» (Review Focus 3);
  - «/w/$code открывается без входа на сайт»; на экранах без стрима — ссылка на лендинг витрины.
- [ ] **Step 2: Запустить — падают.** `cd apps/web && bun test test/guestPage.test.tsx`
- [ ] **Step 3: Реализовать.** Если решение задачи 1 по пункту 2 — «слот на лету не применяется»:
  при смене `slot` iframe перезагружается с `#player<N>` вместо `#shared` (тест «выдали место —
  src с #player2»).
- [ ] **Step 4: Запустить — проходят**, весь `apps/web`, `bun run check`.
- [ ] **Step 5: Commit** — `feat(web): страница гостя по ссылке на сессию`

---

### Task 12: Сквозная проверка на srv5 (после слова владельца)

**Files:** — (только проверка; находки — в ledger и отдельными исправлениями)

- [ ] **Step 1: Спросить владельца** про пуш ветки и выкладку rc на srv5. Без «да» задача ждёт.
- [ ] **Step 2: Выложить rc** по заметкам выкладки srv5 (свой `DOCKER_CONFIG`, миграции применяются
  при старте api). brofrong-воркер остаётся на старом агенте.
- [ ] **Step 3: Проверить на Selectel-воркере** (новый агент): владелец в браузере, гость — в окне
  инкогнито и с телефона; вход по ссылке, просмотр, геймпад гостю (место 2), клавиатура гостю и
  «Вернуть себе», ✕, «Отозвать ссылку», «Новая ссылка», ссылка с домена Beeline.
- [ ] **Step 4: Совместимость.** Сессия на brofrong (старый агент) — стрим как раньше, в разделе
  «Сервер ещё не обновлён»; сессия, начатая до выкладки, — «Для этой сессии недоступно: запустите игру заново».
- [ ] **Step 5: Логи.** Во вкладке админки «Логи» и в логах api/оркестратора/агента нет главного
  ключа и значений `token=`.
- [ ] **Step 6: Записать итог** в ledger и в заметку проекта.
