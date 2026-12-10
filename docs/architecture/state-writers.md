# Кто пишет состояние сессий и установок

Таблицы `sessions` и `install_jobs` пишут два процесса: `apps/api` и `apps/orchestrator`.
Колонку `sessions.state` меняет только оркестратор: через автомат `lifecycle.decide` и
`SessionRepo.apply`, а в планировщике ещё и напрямую (`queued` → `starting` и откат). api
создаёт сессию в `queued` и дальше пишет только флаги и отметки: запрос остановки, heartbeat,
ссылку на сессию. `install_jobs.state` целиком ведёт оркестратор, api ставит только отметку
отмены. Общие условия выборки (`isActive`, `holdsSlot`, `isActiveInstallJob`) — в
`packages/db/src/conditions.ts`.

## Сессии (`sessions`)

| Файл | Функция | Что пишет |
| --- | --- | --- |
| api `session/SessionCommands.ts` | `startSession` | insert: новая сессия в `queued` |
| api `session/SessionCommands.ts` | `heartbeat` | `clientSeenAt` (в очереди — только у `queued`), `lastInputAt`; состояние не меняет |
| api `session/SessionCommands.ts` | `stopSession` (`requestStop`, `adminStop`) | `stopRequestedAt` у активной; сам переход в `stopping` делает оркестратор |
| api `admin/users.ts` | `setBlocked` | `stopRequestedAt` у всех активных сессий блокируемого |
| api `share/accessVersion.ts`, `share/ShareOwner.ts` | `bumpAccessVersion`, `createLink`, `revoke` | `shareCode`, `accessVersion + 1` |
| api `share/ShareGuest.ts` | `guestHeartbeat` | `lastInputAt` по вводу гостя |
| orch `SessionRepo.ts` | `apply` (из `transition`) | все переходы `state` автомата (`stateSince`, `endedAt` при `ended`/`failed`), `failReason`, `limitGraceUntil` |
| orch `SessionRepo.ts` | `releaseSlot`, `releaseStaleSlots` | `slotReleasedAt` (слот выпущен; строка может быть уже терминальной) |
| orch `SessionRepo.ts` | `recordHeartbeat` | `agentSeenAt` у активных сессий воркера |
| orch `SessionRepo.ts` | `setStreamUrl` | `streamUrl`, `streamProtected`, `streamSharedKeyboard` |
| orch `SessionRepo.ts` | `markAccessApplied`, `resetAccessApplied` | `accessAppliedVersion` |
| orch `SessionRepo.ts` | `setStage` | `stage` вперёд-только (`forwardOnly`) |
| orch `SessionRepo.ts` | `setSteamDialog` | `steamDialogTitle`/`Last`/`Since` |
| orch `Scheduler.ts` | `placeOne` | `queued` → `starting` (`workerId`, `slot`, `agentSeenAt`); ставит и снимает резерв `reservedWorkerId`/`reservedSlot` |
| orch `Scheduler.ts` | `unplace` | `starting` → `queued` (откат размещения: агент не принял `StartSession`) |
| orch `Scheduler.ts` | `startInstall`, `startEgsUpdate` | `installJobId`; затем `transition` `InstallStarted` (`queued` → `installing`) |
| orch `QueueSnapshot.ts` | `refreshQueue` | `queuePosition`/`Total`/`EtaMinutes`/`CloudSince` у `queued`, сброс у остальных |

## Задачи установки (`install_jobs`)

| Файл | Функция | Что пишет |
| --- | --- | --- |
| api `admin/installs.ts` | `cancelInstall` | `cancelRequestedAt` у активной задачи; дальше её гасит оркестратор |
| orch `InstallRepo.ts` | `createJob` | insert: новая задача в `queued` |
| orch `InstallRepo.ts` | `claimNext` | `queued` → `running` |
| orch `InstallRepo.ts` | `unclaim` | `running` → `queued` (агенту не доставлен `InstallGame`) |
| orch `InstallRepo.ts` | `recordProgress` | `bytesDownloaded`, `bytesTotal` у `running` |
| orch `InstallRepo.ts` | `recordStage` | `stage` вперёд-только у `running` |
| orch `InstallRepo.ts` | `finish` | → `done`; ждущие сессии получают `InstallFinished` |
| orch `InstallRepo.ts` | `fail` | → `failed` + `error` (в том числе отмена админом) |
| orch `InstallRepo.ts` | `abandon` | `queued` → `failed` + `error`: задачу больше не ждёт ни одна сессия |
