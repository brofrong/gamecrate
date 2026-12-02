# Автомасштабирование серверов в Selectel — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** оркестратор сам арендует GPU-серверы RTX 4090 в Selectel, когда не хватает мест, и удаляет
пустые в конце оплаченного часа; игра качается на свободный сервер с резервом места; админка
управляет и показывает облако; игрок видит «Запускаем для вас сервер».

**Architecture:** новый фоновый слой оркестратора `CloudScaler` (тик 5 с) рядом с планировщиком:
чистая функция `planScale` решает «сколько создать / что удалить», исполнитель ведёт строки
`cloud_servers` по состояниям через клиент `Selectel` (OpenStack API на `effect/http`). Админка (api)
не ходит в Selectel: пишет настройки и намерения в БД, оркестратор пишет состояние облака в
`settings["cloudStatus"]`. Планировщик резервирует слот сессии, пока на этом сервере ставится игра.

**Tech Stack:** Bun, Effect 4.0.5 (`effect/http` HttpClient, `Schedule.spaced`), drizzle + Postgres,
React (web), bash (скрипт образа).

**Spec:** `docs/superpowers/specs/2026-12-02-selectel-autoscale-design.md` — читать вместе с планом.

## Global Constraints

- srv5 и brofrong не трогать; полный тест на Selectel — только с согласия владельца (Task 12).
- Секреты Selectel — только в `.env` главного (переменные Task 6) и в Bitwarden, папка `AI agents`.
  Не в БД, не в репозитории, не в логах. В user_data — только одноразовый код подключения.
- Только объекты Selectel с меткой установки `cg-managed=<CLOUD_INSTALL_TAG>`; чужие не трогать.
- 1 облачный сервер = 1 GPU = 1 место, UDP-порт 59000.
- Пул `ru-6a`, флейвор по умолчанию `3101` (`GL10.8-32768-0-1GPU`), диск `universal2.ru-6a`, по
  умолчанию 200 ГБ; HTTP к Selectel по образцу `deploy/selectel/measure-instance-start.sh` (Nova
  microversion `2.67`, volume API без id проекта).
- Квота: 12 плавающих IP → максимум облачных серверов не больше `квота − 1`.
- Окно удаления по умолчанию xx:50–xx:58; таймауты: ACTIVE 3 мин, подключение агента 10 мин;
  пауза создания после ошибки — с нарастанием от 30 с до 10 мин.
- Оценка расхода — 97 ₽/ч за сервер (настройка), «оценка, не счёт».
- Код и комментарии — по-русски, в стиле соседних файлов; миграции — `bunx drizzle-kit generate`
  в `packages/db`; тесты — `bun test` пакета с тестовой БД из `.env` (как остальные тесты).
- Коммиты оканчиваются строкой `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Ветка `feat/selectel-autoscale` (worktree `~/.t3/worktrees/imt-cloud-gaming/selectel-autoscale`);
  не пушить без просьбы владельца.

## Review Focus

1. **Рестарт оркестратора посреди создания** (строка `creating` без `os_server_id`, или сервер
   создан, а id не записан) — ни дубля, ни забытого сервера: сверка находит сервер по метке и
   доводит или удаляет (тест в Task 5).
2. **Сессия, размещённая между проверкой «пусто» и удалением** — сервер с сессией не удаляется
   никогда: удаление в две фазы (`draining` → повторная проверка через тик) (тест в Task 4).
3. **Selectel раз за разом отвечает ошибкой** (квота, нет GPU) — пауза растёт, создающихся не
   больше максимума, игроки в обычной очереди (тест в Task 4).
4. **Админ выключил облако или снизил максимум, пока серверы заняты** — заняты не удаляются,
   уходят по правилам окна, когда опустеют (тест в Task 3).
5. **Игрок отменил запуск, пока на зарезервированном месте ставится игра** — резерв исчезает с
   концом сессии, место свободно и для удаления (тест в Task 7).

---

### Task 1: Настройки облака, таблица `cloud_servers`, общие функции БД

**Files:**
- Create: `packages/rpc/src/cloud.ts`; Modify: `packages/rpc/src/index.ts` (экспорт)
- Modify: `packages/db/src/schema/sessions.ts` (таблица), Create: `packages/db/src/cloud.ts`,
  Modify: `packages/db/src/index.ts`
- Create: миграция `packages/db/migrations/<ts>_cloud_servers/`
- Test: `packages/db/test/cloud.test.ts`, `packages/rpc` — проверки схемы в том же тесте

**Interfaces:**
- Produces (`@cg/rpc`):
  - `cloudSettingsKey = "cloud"`, `cloudStatusKey = "cloudStatus"`
  - `CloudSettings` (Schema.Struct): `enabled: boolean`, `minServers`, `maxServers`,
    `spareSlots` — Int 0..11; `imageId: string`, `flavorId: string`, `volumeType: string`,
    `volumeGb` Int 50..2000, `deleteWindowStartMinute`/`deleteWindowEndMinute` Int 0..59,
    `activeTimeoutMinutes` Int 1..30, `enrollTimeoutMinutes` Int 3..60, `pricePerHourRub` Int 1..10000,
    `classId: NullOr(String)`, `regionId: NullOr(String)`; проверка `minServers <= maxServers` и
    `start <= end` окна.
  - `defaultCloudSettings`: `enabled false, min 0, max 2, spare 0, imageId "", flavorId "3101",
    volumeType "universal2.ru-6a", volumeGb 200, окно 50..58, 3, 10, 97, classId null, regionId null`.
  - `withCloudSettingsDefaults(value: unknown): unknown` — как `withSessionSettingsDefaults`.
  - `CloudInfra` = `{ networkId, subnetId, routerId, securityGroupId, externalNetworkId }` (строки).
  - `CloudProviderStatus` = `{ checkedAt: string; error: NullOr(string); pausedUntil: NullOr(string);
    tokenExpiresAt: NullOr(string); floatingIpQuota: NullOr(Int); infra: NullOr(CloudInfra) }`.
  - `CloudServerState` = `"requested" | "creating" | "booting" | "ready" | "draining" |
    "deleting" | "deleted" | "failed"`.
- Produces (`@cg/db`):
  - таблица `cloudServers` (`cloud_servers`): `id uuid pk`, `name text unique not null`,
    `workerId text unique null → workers.id`, `state text not null`, `osServerId`, `volumeId`,
    `floatingIpId`, `publicIp` (text null), `imageId`, `flavorId` (text not null), `error text null`,
    `deleteRequestedAt`, `drainingAt`, `activeAt`, `readyAt`, `deletingAt`, `deletedAt`
    (timestamptz null), `createdAt timestamptz not null default now()`.
  - `LIVE_CLOUD_STATES` = `["requested","creating","booting","ready","draining"]`.
  - `enrollCloudWorker(workerId: string, opts: { classId: string; regionId: string; codeTtlMs: number }):
    Effect<string /* код */, never, Db>` — строка `workers` (`publicIp ""`, `slots 0`, класс, регион)
    и `worker_credentials` с хэшем нового кода (`newEnrollCode`, `sha256Hex`).
  - `retireWorker(workerId: string, now: Date): Effect<void, never, Db>` — отзыв токена и кода
    (`revokedAt = now`), удаление строк `gamestore_apps` сервера, `draining = true`.
  - `cloudWorkerIds(): Effect<ReadonlySet<string>, never, Db>` — `workerId` живых строк.
  - `workerBusy(workerId: string): Effect<boolean, never, Db>` — есть сессия с `holdsSlot`, активный
    резерв (Task 7 добавит колонку; до неё — без резерва) или задача установки `queued`/`running`.
  - `loadCloudSettings`, `saveCloudSettings(value)`, `loadCloudStatus`, `saveCloudStatus(value)` —
    по образцу `apps/api/src/admin/settings.ts` (запись неверна → значения по умолчанию + warning).
    Перенести сюда, чтобы api и оркестратор читали одно.

- [ ] **Step 1: тесты** `packages/db/test/cloud.test.ts`:
  - `enrollCloudWorker creates worker with class, region and a code that hashes to credentials` —
    `workers.slots = 0`, `classId/regionId` как переданы, `sha256Hex(code) = enrollCodeHash`,
    `enrollExpiresAt ≈ now + codeTtlMs`.
  - `retireWorker revokes credentials, drains and clears library` — `tokenHash null`, `revokedAt`,
    `draining true`, строк `gamestore_apps` сервера 0, чужие строки на месте.
  - `workerBusy is true for slot holder or running install, false otherwise`.
  - `cloud settings: missing row → defaults; partial row keeps saved fields; min > max rejected by schema`.
- [ ] **Step 2:** `cd packages/db && bun test test/cloud.test.ts` — FAIL (нет модулей).
- [ ] **Step 3:** схема `cloud.ts` в rpc, таблица, `bunx drizzle-kit generate --name cloud_servers`,
  функции в `packages/db/src/cloud.ts`.
- [ ] **Step 4:** тест — PASS; `bun run check` в `packages/db` и `packages/rpc` — без ошибок.
- [ ] **Step 5:** commit `feat(db): таблица облачных серверов и настройки облака`.

### Task 2: Клиент Selectel

**Files:**
- Create: `apps/orchestrator/src/cloud/Selectel.ts`
- Test: `apps/orchestrator/test/selectel.test.ts`

**Interfaces:**
- Consumes: `CloudInfra` (Task 1).
- Produces:
  - `class SelectelError extends Schema.TaggedError` с `kind: "auth" | "quota" | "capacity" |
    "notConfigured" | "api"`, `message: string`, `status: NullOr(Int)`. 403 с `quota` в тексте /
    413 → `quota`; ответ Nova `No valid host` / статус ERROR с `fault` о ресурсах → `capacity`;
    401 → `auth`.
  - `SelectelCredentials` = `{ _tag: "Password"; accountId; projectId; username; password: Redacted }
    | { _tag: "Token"; token: Redacted; projectId }` — из конфига Task 6.
  - `ServerInfo` = `{ id; name; status: string; metadata: Record<string,string>; volumeIds: string[];
    fault: string | null }`.
  - `class Selectel extends Context.Service<Selectel, {...}>`, методы (все — `Effect<_, SelectelError>`):
    `createFloatingIp(externalNetworkId, tag) → { id, address }`,
    `associateFloatingIp(fipId, serverId)` (ищет порт `network/v2.0/ports?device_id=`),
    `createServer(req: { name; flavorId; imageId; volumeGb; volumeType; zone; networkId;
      securityGroupId; userData: string; metadata: Record<string,string> }) → { id }`
      (загрузка с тома, `block_device_mapping_v2`, `delete_on_termination: false`),
    `getServer(id) → Option<ServerInfo>`, `listServers() → ServerInfo[]`, `deleteServer(id)`,
    `tagVolume(id, metadata)`, `listVolumes() → { id; status; metadata }[]`, `deleteVolume(id)`,
    `listFloatingIps(tag) → { id; address; portId: string | null }[]`, `deleteFloatingIp(id)`,
    `floatingIpQuota() → number`, `ensureInfra(tag) → CloudInfra`, `tokenExpiresAt() → Date | null`.
    Удаления: 404 — успех.
  - `Selectel.layer(credentials: Option<SelectelCredentials>, region = "ru-6"):
    Layer<Selectel, never, HttpClient>`; без учётных данных каждый метод — `notConfigured`.
  - Токен: Keystone `POST https://cloud.api.selcloud.ru/identity/v3/auth/tokens` (домен —
    `accountId`, scope — проект), `X-Subject-Token`, кэш до `expires_at − 5 мин`, один повтор
    запроса после 401. Режим `Token` — токен как есть, срок — из `GET auth/tokens`
    (`X-Subject-Token` = он же).
  - `ensureInfra(tag)`: ищет по тегу `cg-managed=<tag>` сеть, подсеть (10.77.0.0/24), роутер
    (внешний шлюз — сеть с `router:external=true`), группу безопасности (вход UDP 59000–59099 и
    ICMP); создаёт недостающее с этим тегом (`PUT …/tags/<tag>`); повторный вызов ничего не создаёт.

- [ ] **Step 1: тесты** на подменённом `HttpClient` (записывает запросы, отвечает фикстурами):
  - `password auth caches token until 5 min before expiry and retries once on 401`;
  - `createServer sends boot-from-volume with volume type, zone, metadata and base64 user_data`;
  - `delete of missing server, volume or ip succeeds`;
  - `quota response maps to SelectelError kind quota`;
  - `ensureInfra twice creates network, subnet, router, sg only once` (второй вызов — только GET);
  - `no credentials → notConfigured without any request`.
- [ ] **Step 2:** `cd apps/orchestrator && bun test test/selectel.test.ts` — FAIL.
- [ ] **Step 3:** реализовать `Selectel.ts` (пути и тела — как в `deploy/selectel/measure-instance-start.sh`).
- [ ] **Step 4:** тест — PASS, `bun run check`.
- [ ] **Step 5:** commit `feat(orchestrator): клиент Selectel (OpenStack API)`.

### Task 3: Решение «сколько создать, что удалить» — `planScale`

**Files:**
- Create: `apps/orchestrator/src/cloud/planScale.ts`
- Test: `apps/orchestrator/test/planScale.test.ts`

**Interfaces:**
- Consumes: `CloudSettings`, `CloudServerState` (Task 1).
- Produces:
  ```ts
  type ScaleServer = { id: string; state: CloudServerState; createdAt: Date;
    busy: boolean; deleteRequested: boolean };
  type ScaleInput = { settings: CloudSettings; now: Date; paused: boolean;
    waiting: number;     // Steam-сессии в очереди, которым негде встать (Task 4)
    freeSlots: number;   // свободные места на онлайн-серверах, своих и облачных `ready`
    servers: ReadonlyArray<ScaleServer> };  // только живые состояния
  type ScaleDecision = { create: number; drain: ReadonlyArray<string> };
  export const planScale: (input: ScaleInput) => ScaleDecision;
  export const inDeleteWindow: (now: Date, s: CloudSettings) => boolean; // минута в [start, end]
  ```
- Правила (спека «Сколько серверов нужно»): `enabled = false` → `min = spare = 0`, `create = 0`.
  `pending` = серверы `requested|creating|booting`; `live` = все переданные;
  `free = freeSlots + pending`; `need = max(0, waiting + spare − free)`;
  `create = paused ? 0 : max(0, min(max − live, max(need, min − live)))`.
  `drain`: сначала `deleteRequested && !busy` (вне окна и минимума); затем, только в окне и при
  `waiting = 0`, — `ready && !busy` в порядке «самый старый первым», пока
  `free − 1 >= spare` и `live − 1 >= min` (каждое удаление уменьшает `free` и `live`).

- [ ] **Step 1: тесты** (чистые, без БД):
  - `creates for waiting players up to max` — waiting 3, spare 0, free 0, max 2 → create 2;
  - `servers being created count as free` — waiting 1, один `booting` → create 0;
  - `keeps spare free slots` — spare 1, free 0 → create 1; free 1 → 0;
  - `min servers kept even without demand` — min 1, live 0 → create 1;
  - `paused creates nothing` ;
  - `drains idle ready server only inside the delete window` — 14:30 → []; 14:52 → [id];
  - `never drains a busy server, even when disabled or over max` (Review Focus 4) —
    enabled false, max 0, сервер `busy` → drain [];
  - `disabled drains idle servers in the window regardless of min`;
  - `drain keeps spare and min` — 2 пустых, spare 1 → drain 1 (старший);
  - `delete requested drains outside the window once idle`;
  - `waiting players block window drain`.
- [ ] **Step 2:** `bun test test/planScale.test.ts` — FAIL.
- [ ] **Step 3:** реализовать `planScale`, `inDeleteWindow`.
- [ ] **Step 4:** PASS.
- [ ] **Step 5:** commit `feat(orchestrator): решение автомасштабирования`.

### Task 4: Цикл `CloudScaler` — создание, загрузка, удаление

**Files:**
- Create: `apps/orchestrator/src/cloud/CloudScaler.ts`, `apps/orchestrator/src/cloud/userData.ts`
- Test: `apps/orchestrator/test/cloudScaler.test.ts`, фейк `Selectel` в `apps/orchestrator/test/support.ts`
  (`makeFakeSelectel()` — серверы/IP/тома в памяти, управляемые статусы, внедряемые ошибки).

**Interfaces:**
- Consumes: Task 1 (`enrollCloudWorker`, `retireWorker`, `workerBusy`, настройки/статус), Task 2
  (`Selectel`), Task 3 (`planScale`), `AgentHub` (`connected()`, `info()`),
  `OrchestratorConfig.publicUrl` и `cloudInstallTag` (Task 6; до Task 6 — параметр слоя).
- Produces:
  - `CLOUD_INTERVAL = "5 seconds"`;
  - `tick(now: Date): Effect<void, never, Db | AgentHub | Selectel | OrchestratorConfig>`;
  - `layer` — фоновый цикл, как `Scheduler.layer`;
  - `userData(opts: { publicUrl: string; code: string; publicIp: string }): string` —
    `#cloud-config` с `runcmd`, который выполняет
    `curl -fsSL <publicUrl>/agent/install.sh | bash -s -- <code> --public-ip <ip>`
    с выводом в `/var/log/cg-install.log`;
  - `waitingDemand(now): Effect<number>` — сессии `waitingInQueue` + `placeableGame` без
    `userBlocked`, не своих игр (`!isOwnAppId`), без активного резерва (Task 7), в очереди дольше
    `2 × SCHEDULER_INTERVAL` (планировщик успел попробовать).
  - `freeSlots(): Effect<number>` — по подключённым серверам с ролью `worker`, не `draining`, с
    классом и шаблоном Steam: `slots − занятые − резервы`.

- Тик по порядку:
  1. Настройки, статус. Selectel `notConfigured`/`auth` → статус `error`, выход.
  2. `infra` нет в статусе → `ensureInfra(tag)`, `floatingIpQuota()`, записать в статус.
  3. Довести каждую живую строку:
     - `requested` → создание (п. 5) без проверки спроса, но не сверх максимума;
     - `creating`: `getServer` — `ACTIVE` → `associateFloatingIp`, `tagVolume(volumeIds,
       {cg-managed, cg-server: id})`, `volumeId`, `activeAt`, `booting`; `ERROR` (`fault`) или
       `now − createdAt > activeTimeout` → `failed` с причиной;
     - `booting`: агент подключён и `steamClientBuiltAt` есть → `ready`, `readyAt`, пауза
       сбрасывается; `now − activeAt > enrollTimeout` → `failed` («агент не подключился»);
     - `draining` (выставлен в прошлом тике или админом): `workerBusy` → для `deleteRequested`
       ждать; иначе вернуть в `ready` (`workers.draining = false`); не занят → `deleting`;
     - `failed`/`deleting` → удалить сервер (тома с него — до удаления сервера), затем тома, IP,
       `retireWorker`, `deleted`, `deletedAt`. Ошибка удаления — лог, повтор в следующем тике.
  4. `planScale` с `waitingDemand`, `freeSlots`, `busy = workerBusy(workerId)`, `paused =
     pausedUntil > now`.
  5. Создание `create` серверов, по одному: `id = uuid`, `name/workerId = "sel-" + 6 hex`;
     нет `imageId`/`classId`/`regionId` → статус `error` («не задан образ / класс / регион»), выход;
     транзакция `enrollCloudWorker(codeTtl = enrollTimeout + activeTimeout)` + строка `creating`;
     `createFloatingIp` → `floatingIpId`, `publicIp`; `createServer` (`userData` с этим IP,
     `metadata { "cg-managed": tag, "cg-server": id }`) → `osServerId`. Ошибка Selectel → строка
     `failed` с `error`, `pausedUntil = now + backoff` (30 с, ×2, ≤ 10 мин; шаг в статусе), остальные
     в этом тике не создаются.
  6. `drain` из решения: `workers.draining = true`, `drainingAt = now`, состояние `draining`
     (сам `deleting` — только в следующем тике после повторной проверки, Review Focus 2).

- [ ] **Step 1: тесты** (БД + фейки):
  - `creates a server for a waiting player: worker row, fip, user_data with code and ip` —
    очередь 1 сессия Steam, серверов нет, enabled, max 1 → строка `creating`, у фейка 1 сервер с
    метаданными, user_data содержит `--public-ip <адрес фейка>` и код, `sha256Hex(код)` в
    `worker_credentials`;
  - `active server gets fip and becomes booting, then ready when agent connects with steam client`;
  - `server stuck before ACTIVE fails after 3 min and is deleted with volume and ip`;
  - `agent not connected 10 min after ACTIVE → failed, deleted`;
  - `idle server is drained in the window and deleted only on the next tick`;
  - `session placed after drain mark keeps the server` (Review Focus 2) — после `draining`
    вставить сессию с `holdsSlot` на этот воркер → следующий тик: строка `ready`, `draining false`,
    фейк не получил удаления;
  - `selectel quota error pauses creation with growing backoff` (Review Focus 3) — три ошибки
    подряд: `pausedUntil` 30 с, 60 с, 120 с; живых строк не больше max; строки `failed` удалены;
  - `requested row from admin is created even without demand`;
  - `missing image id reports error and creates nothing`;
  - `own game sessions do not create servers`.
- [ ] **Step 2:** `bun test test/cloudScaler.test.ts` — FAIL.
- [ ] **Step 3:** реализовать `CloudScaler.ts`, `userData.ts`, фейк.
- [ ] **Step 4:** PASS; прогнать весь `bun test` оркестратора — без новых падений.
- [ ] **Step 5:** commit `feat(orchestrator): цикл автомасштабирования облачных серверов`.

### Task 5: Сверка с Selectel

**Files:**
- Create: `apps/orchestrator/src/cloud/reconcile.ts`; Modify: `CloudScaler.ts` (раз в 12 тиков)
- Test: `apps/orchestrator/test/cloudReconcile.test.ts`

**Interfaces:**
- Consumes: `Selectel.listServers/listVolumes/listFloatingIps`, таблица `cloud_servers`.
- Produces: `reconcile(now: Date, tag: string): Effect<void, never, Db | Selectel>`; `RECONCILE_EVERY = 12`.
- Правила: сервер с `metadata["cg-managed"] = tag`, у которого `cg-server` нет в таблице или строка
  `deleted` → удалить (с томами). Живая строка без `osServerId` старше 2 мин: сервер с её
  `cg-server` есть → записать `osServerId`, продолжить; нет → `failed`. Живая строка с
  `osServerId`, которого нет в списке, → `deleting` (доберёт тома, IP, отзыв). Тома `available` с
  нашей меткой и IP с нашим тегом без порта, не принадлежащие живой строке, → удалить. Объекты без
  метки не трогать.

- [ ] **Step 1: тесты:**
  - `orphan server with our tag and no row is deleted with its volume`;
  - `server of another install tag is left alone`;
  - `row creating without os id adopts the server found by cg-server after restart` (Review Focus 1);
  - `row whose server vanished goes to deleting and frees ip and credentials`;
  - `loose tagged ip and available tagged volume are deleted`.
- [ ] **Step 2:** FAIL. **Step 3:** реализовать. **Step 4:** PASS.
- [ ] **Step 5:** commit `feat(orchestrator): сверка облачных серверов с Selectel`.

### Task 6: Конфиг и подключение слоя

**Files:**
- Modify: `apps/orchestrator/src/config.ts`, `apps/orchestrator/src/main.ts`,
  `apps/orchestrator/test/support.ts` (`TestOrchestratorConfig`), `.env.example`,
  `deploy/compose.main.yaml`, `deploy/compose.srv5.yaml` (только проброс переменных; srv5 не
  деплоить), `deploy/README.md` (раздел «Облако Selectel»)
- Create test: `apps/orchestrator/test/config.test.ts`

**Interfaces:**
- Produces в `orchestratorConfig`: `selectel: Option<SelectelCredentials>` из `SELECTEL_ACCOUNT_ID`,
  `SELECTEL_PROJECT_ID`, `SELECTEL_USERNAME`, `SELECTEL_PASSWORD` (Redacted) или `SELECTEL_TOKEN`
  (Redacted, отладка) + `SELECTEL_PROJECT_ID`; частичный набор — ошибка конфига с именами
  недостающих; `selectelRegion` (`SELECTEL_REGION`, по умолчанию `ru-6`); `cloudInstallTag`
  (`CLOUD_INSTALL_TAG`, по умолчанию хост `publicUrl`).
- `main.ts`: `CloudScaler.layer` в `Sessions`, `Selectel.layer(...)` + `FetchHttpClient.layer`.

- [ ] **Step 1: тесты:** `no selectel env → none`; `password set → Password credentials`;
  `token only → Token credentials`; `username without password → config error naming SELECTEL_PASSWORD`;
  `install tag defaults to public url host`.
- [ ] **Step 2:** FAIL. **Step 3:** реализовать, подключить слой. **Step 4:** PASS, весь `bun test`
  оркестратора, `bun run check`.
- [ ] **Step 5:** commit `feat(orchestrator): конфиг Selectel и запуск цикла облака`.

### Task 7: Резерв места и установка на свободный сервер

**Files:**
- Modify: `packages/db/src/schema/sessions.ts` (колонки), миграция `<ts>_session_reservation`,
  `packages/db/src/cloud.ts` (`workerBusy` учитывает резерв), `apps/orchestrator/src/Scheduler.ts`
- Test: `apps/orchestrator/test/scheduler.test.ts`

**Interfaces:**
- Produces: `sessions.reservedWorkerId` (`reserved_worker_id text null → workers.id`),
  `sessions.reservedSlot` (`reserved_slot int null`); уникальный частичный индекс
  `(reserved_worker_id, reserved_slot) where reserved_worker_id is not null and state in
  ('queued','installing')`; `export const activeReservation: SQL` в `Scheduler.ts` — то же условие.
  Концом сессии резерв гаснет сам (условие по состоянию) — колонки не чистить в `lifecycle`.
- Consumes: `cloudWorkerIds()` (Task 1).
- Новый порядок `placeOne` для Steam-сессии (спека «Скачивание на свободный сервер»):
  1. Занятые слоты = `holdsSlot` + `activeReservation` других сессий.
  2. У сессии резерв, его сервер в `eligible` и игра там стоит → разместить на `reservedSlot`
     (тот же апдейт обнуляет резерв). Сервер не в `eligible` или игры там нет и активной задачи на
     нём нет → обнулить резерв и идти дальше по списку.
  3. Игра стоит на сервере из `eligible` со свободным слотом → разместить; порядок: свои серверы,
     потом облачные.
  4. Есть `eligible`-сервер с ролью `gamestore`, без строки библиотеки этой игры, со свободным
     слотом (облачные первыми) и установку игры не отменяют → записать резерв
     (`reservedWorkerId`, `reservedSlot`) и `startInstall(now, session, [target], [target])` —
     копия на этот сервер, к задачам на других серверах не присоединяться.
  5. Иначе — как сейчас: игры нет ни на одном `eligible` → установка на занятый `gamestore` без
     резерва (или присоединение к активной задаче); игра где-то есть → ждать.

- [ ] **Step 1: тесты** (переписать `waits when the game is installed only on a busy worker` в):
  - `installs a second copy on a free worker with a reserved slot when the game is only on a busy one` —
    `s1` → `installing`, `reservedWorkerId w2`, `reservedSlot 0`, задача на `w2`;
  - `reserved slot is not given to another queued session` — второй игрок с игрой, стоящей на `w2`,
    остаётся в очереди;
  - `after install the session starts on its reserved slot` — задача завершена (`InstallFinished`),
    тик → `starting` на `w2` слот 0, резерв пуст;
  - `cancelled session frees its reservation` (Review Focus 5) — `UserStop` в `installing` → `ended`;
    `workerBusy(w2)` после конца задачи — `false`, слот берёт другая сессия;
  - `prefers own worker with the game over a cloud one`;
  - `prefers a free cloud worker for a new copy`;
  - существующие тесты библиотеки — обновить ожидания, где изменился смысл (`joins the active install
    on another eligible worker` — только когда свободного места без игры нет).
- [ ] **Step 2:** `bun test test/scheduler.test.ts` — новые FAIL.
- [ ] **Step 3:** миграция, колонки, правка `placeOne`, `workerBusy`.
- [ ] **Step 4:** PASS; весь `bun test` оркестратора (`install.test.ts`, `runner.test.ts`) — зелёный.
- [ ] **Step 5:** commit `feat(scheduler): игра качается на свободный сервер с резервом места`.

### Task 8: API админки облака

**Files:**
- Create: `apps/api/src/admin/cloud.ts`; Modify: `packages/rpc/src/admin.ts`,
  `apps/api/src/admin/rpc.ts`, `apps/api/src/admin/workers.ts` (`cloud` в `AdminWorker`)
- Create: `packages/rpc/src/cloudBilling.ts` (`billedHours`)
- Test: `apps/api/test/adminCloud.test.ts`, `packages/rpc` — тест `billedHours` там же

**Interfaces:**
- Produces RPC: `admin.cloud.get → { settings: CloudSettings; status: NullOr(CloudProviderStatus);
  servers: AdminCloudServer[]; spend: { todayRub: Int; monthRub: Int } }`;
  `admin.cloud.update(CloudSettings) → CloudSettings | "maxAboveQuota" | "classNotFound" |
  "regionNotFound"` (максимум > `floatingIpQuota − 1`, если квота известна);
  `admin.cloud.addServer → "ok" | "atMax"` (строка `requested`, если живых меньше `maxServers`);
  `admin.cloud.deleteServer({ id }) → "ok" | "notFound"` (`deleteRequestedAt = now`).
- `AdminCloudServer` = `{ id; name; workerId: NullOr; state: CloudServerState; publicIp: NullOr;
  createdAt; readyAt: NullOr; deletedAt: NullOr; error: NullOr; busy: Boolean;
  deleteRequested: Boolean }` (строки — живые + удалённые за 7 дней).
- `AdminWorker.cloud: Boolean`.
- `billedHours(start: Date, end: Date): number` — число часов по часам, которых касается отрезок
  (13:55–14:05 → 2; 13:05–13:50 → 1); расход = Σ часов × `pricePerHourRub` за сегодня / месяц
  (MSK), отрезок обрезается границей периода.
- Доступ — как у остальных `admin.*` (middleware админа).

- [ ] **Step 1: тесты:** `get returns defaults and empty list`; `update saves and get returns it`;
  `update above ip quota is rejected`; `addServer inserts requested row and refuses at max`;
  `deleteServer marks deleteRequestedAt`; `non-admin is denied`; `billedHours counts clock hours`.
- [ ] **Step 2:** FAIL. **Step 3:** реализовать (настройки — через функции Task 1). **Step 4:** PASS.
- [ ] **Step 5:** commit `feat(api): админка облака Selectel`.

### Task 9: Блок «Облако Selectel» в админке

**Files:**
- Create: `apps/web/src/components/admin/CloudPanel.tsx`; Modify: `apps/web/src/routes/admin.tsx`
  (вкладка «Серверы», над списком), `apps/web/src/components/admin/WorkerCard.tsx` (метка «облако»)
- Test: `apps/web/test/adminCloud.test.tsx` (по образцу `adminTariffs.test.tsx`)

**Interfaces:**
- Consumes: RPC Task 8.
- Вид (решение исполнителя в пределах спеки): переключатель «Автомасштабирование»; поля минимум,
  максимум, запас, образ, диск ГБ, окно удаления, таймауты, класс, регион, цена ₽/ч; строка
  состояния (ошибка / пауза до HH:MM / токен истекает HH:MM / квота IP); список серверов: имя,
  состояние по-русски («заказан», «создаётся», «загружается», «готов», «освобождается»,
  «удаляется», «удалён», «ошибка»), возраст, IP, «занят»; «Удалить сейчас» с подтверждением
  (занятый — «удалится, когда освободится»); «Добавить сервер сейчас»; расход «≈ N ₽ сегодня ·
  M ₽ за месяц (оценка)».

- [ ] **Step 1: тесты:** `shows status error and servers with russian states`;
  `saving settings sends admin.cloud.update`; `add server button calls addServer and shows atMax`;
  `delete asks for confirmation`; `cloud worker card has the cloud badge`.
- [ ] **Step 2:** FAIL. **Step 3:** реализовать. **Step 4:** PASS, `bun run check` в web.
- [ ] **Step 5:** commit `feat(web): блок облака Selectel в админке`.

### Task 10: «Запускаем для вас сервер» на экране загрузки

**Files:**
- Modify: `packages/db/src/schema/sessions.ts` (`queue_cloud_since timestamptz null`), миграция,
  `apps/orchestrator/src/QueueSnapshot.ts`, `packages/rpc/src/session.ts` (`SessionQueue`),
  `apps/api/src/session/SessionRepo.ts` (`queueOf`), `apps/web/src/lib/queueText.ts`
- Test: `apps/orchestrator/test/queueSnapshot.test.ts`, `apps/web/test/queueText.test.ts`
  (или существующий тест `loadingSteps`)

**Interfaces:**
- `SessionQueue.cloudStartingSince: NullOr(String)` (ISO).
- `refreshQueue` пишет `queue_cloud_since` каждой ждущей сессии Steam-игры = самый ранний
  `createdAt` облачной строки `requested|creating|booting`, если такая есть и облако включено;
  иначе `null`.
- `queueLine(queue, now: Date)`: есть `cloudStartingSince` → `«Запускаем для вас сервер · ≈ N мин»`,
  `N = max(1, ceil((since + 120 с − now) / 60 с))`; прошло больше 2 мин —
  `«Запускаем для вас сервер · почти готово»`. Нет — прежняя строка очереди. Вызывающий
  (`loadingSteps.ts`) передаёт текущее время, как другие таймеры экрана.

- [ ] **Step 1: тесты:** `snapshot marks waiting sessions while a cloud server is booting`;
  `snapshot clears the mark when no server is starting`; `queueLine: cloud starting 30 s ago → «≈ 2 мин»`;
  `queueLine: 3 min ago → «почти готово»`; `queueLine without cloud → old text`.
- [ ] **Step 2:** FAIL. **Step 3:** реализовать. **Step 4:** PASS (оркестратор, api, web).
- [ ] **Step 5:** commit `feat: экран загрузки — «Запускаем для вас сервер»`.

### Task 11: Скрипт готового образа диска

**Files:**
- Create: `deploy/selectel/build-image.sh`; Modify: `deploy/README.md` (как собрать и куда вписать id)

**Interfaces:**
- `build-image.sh <тег релиза> [--base-image 340a58bb-d9b6-4af4-b2cf-5438b7fbaddb] [--keep]`;
  токен — `OS_TOKEN` из окружения (или те же `SELECTEL_*`, что у оркестратора), проект —
  `SELECTEL_PROJECT_ID`; на выходе одна строка stdout — id образа, всё остальное в stderr.
- Шаги: временные сеть/IP/ключ ssh (как `measure-instance-start.sh`), сервер из базового образа;
  по ssh: `docker pull` `cg-app:<тег>` и `cg-session:595.91.07-<тег>` (вход в реестр — переменные
  `REGISTRY_*`, не в образ), каталоги и шаблон клиента Steam через `build-steam-client.sh` с путями
  `install.sh` (`/srv/cloud-gaming/...`), затем `docker logout`, `cloud-init clean --logs --seed`,
  удалить `/etc/ssh/ssh_host_*`, `authorized_keys`, историю shell, `/opt/cloud-gaming/.env`;
  `shutdown`; образ из тома (`os-volume_upload_image`), ждать `active`; удалить временное
  (`--keep` — оставить). Ловушка `EXIT` удаляет временное и при ошибке.
- Проверка `install.sh` на сервере из этого образа — Task 12.

- [ ] **Step 1:** `bash -n deploy/selectel/build-image.sh` и `shellcheck` (если есть) — без ошибок;
  `build-image.sh --help` печатает использование и выходит 0; без тега — выход 2.
- [ ] **Step 2:** commit `feat(selectel): скрипт сборки готового образа диска`.

### Task 12: Ручной полный тест (с владельцем)

Не код — проверка перед включением на проде. Перед началом спросить владельца, где (временный
стенд с релизом `v0.1.8-rc.2`+ или прод) и подтвердить бюджет.

- [ ] Собрать образ (Task 11), записать время сборки и id.
- [ ] На стенде: `.env` с `SELECTEL_*` (сервисный пользователь или токен панели), `CLOUD_INSTALL_TAG`
  стенда; в админке — образ, класс, регион, max 1, enabled.
- [ ] Запустить игру при занятых местах: замерить время от очереди до `ready` и до игры, строку
  «Запускаем для вас сервер», установку игры на облачный сервер, видео по UDP.
- [ ] Выйти из игры, дождаться окна xx:50: сервер удалён, в Selectel нет сервера, тома и IP.
- [ ] Убить оркестратор посреди создания, поднять: сверка довела или удалила.
- [ ] Итоги — в спеку (раздел «Итог исполнения») и память проекта.

---

## Итог исполнения

(заполняется по ходу)
