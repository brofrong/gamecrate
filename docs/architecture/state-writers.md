# Кто пишет состояние сессий, установок, общей библиотеки и пакетов «Из ящика»

Таблицы `sessions` и `install_jobs` пишут два процесса: `apps/api` и `apps/orchestrator`.
Колонку `sessions.state` меняет только оркестратор: через автомат `lifecycle.decide` и
`SessionRepo.apply`, а в планировщике ещё и напрямую (`queued` → `starting` и откат). api
создаёт сессию в `queued` и дальше пишет только флаги и отметки: запрос остановки, heartbeat,
ссылку на сессию. `install_jobs.state` целиком ведёт оркестратор, api ставит только отметку
отмены. Общие условия выборки (`isActive`, `holdsSlot`, `isActiveInstallJob`) — в
`packages/db/src/conditions.ts`. Версии общей библиотеки облачных серверов тоже ведёт
оркестратор; api только помечает версию к удалению.

## Сессии (`sessions`)

| Файл | Функция | Что пишет |
| --- | --- | --- |
| api `session/SessionCommands.ts` | `startSession` | insert: новая сессия в `queued` |
| api `session/SessionCommands.ts` | `heartbeat` | `clientSeenAt` (в очереди — только у `queued`), `lastInputAt`; состояние не меняет |
| api `session/SessionCommands.ts` | `stopSession` (`requestStop`, `adminStop`) | `stopRequestedAt` у активной; сам переход в `stopping` делает оркестратор |
| api `admin/users.ts` | `setBlocked` | `stopRequestedAt` у всех активных сессий блокируемого |
| api `share/accessVersion.ts`, `share/ShareOwner.ts` | `bumpAccessVersion`, `createLink`, `revoke` | `shareCode`, `accessVersion + 1` |
| api `share/ShareGuest.ts` | `guestHeartbeat` | `lastInputAt` по вводу гостя |
| orch `sessions/SessionRepo.ts` | `apply` (из `transition`) | все переходы `state` автомата (`stateSince`, `endedAt` при `ended`/`failed`), `failReason`, `limitGraceUntil` |
| orch `sessions/SessionRepo.ts` | `releaseSlot`, `releaseStaleSlots` | `slotReleasedAt` (слот выпущен; строка может быть уже терминальной) |
| orch `sessions/SessionRepo.ts` | `recordHeartbeat` | `agentSeenAt` у активных сессий воркера |
| orch `sessions/SessionRepo.ts` | `setStreamUrl` | `streamUrl`, `streamProtected`, `streamSharedKeyboard` |
| orch `sessions/SessionRepo.ts` | `markAccessApplied`, `resetAccessApplied` | `accessAppliedVersion` |
| orch `sessions/SessionRepo.ts` | `setStage` | `stage` вперёд-только (`forwardOnly`) |
| orch `sessions/SessionRepo.ts` | `setSteamDialog` | `steamDialogTitle`/`Last`/`Since` |
| orch `scheduler/Scheduler.ts` | `placeOne` | `queued` → `starting` (`workerId`, `slot`, `agentSeenAt`, `sharedVersionId` — версия общей библиотеки или `null`); ставит и снимает резерв `reservedWorkerId`/`reservedSlot` |
| orch `scheduler/Scheduler.ts` | `unplace` | `starting` → `queued` (откат размещения: агент не принял `StartSession`), `sharedVersionId = null` |
| orch `scheduler/Scheduler.ts` | `startInstall`, `startEgsUpdate` | `installJobId`; затем `transition` `InstallStarted` (`queued` → `installing`) |
| orch `scheduler/QueueSnapshot.ts` | `refreshQueue` | `queuePosition`/`Total`/`EtaMinutes`/`CloudSince` у `queued`, сброс у остальных |

Таблицу `session_state_marks` код не пишет: триггер `session_state_mark()` добавляет строку на
insert сессии (`created_at`) и на каждую смену `state` (`clock_timestamp()`). Читают её
статистика «Запуски» в админке (api `admin/launches.ts`) и ачивки (`achievements/FactsRepo.ts`).

## Замеры стрима (`session_stream_points`, `session_game_frames`)

| Файл | Функция | Что пишет |
| --- | --- | --- |
| api `session/StreamHealth.ts` | `record` (RPC `session.reportStream`) | insert `session_stream_points`: средние за 5 с из браузера игрока, время — сервера |
| orch `sessions/GameFramesRepo.ts` | `insertFrames` (отчёт `GameFrames`) | insert `session_game_frames`: кадры, которые игра показала (`cg-game-fps` в контейнере) |
| orch `logs/LogPruner.ts` | `pruneStreamHealth` | delete строк обеих таблиц старше 30 дней |

Причину лага никто не хранит: её считает web (`shared/lib/lag.ts`) — одна функция и для плашки
в плеере, и для графика «Лаги» в админке.

## Задачи установки (`install_jobs`)

| Файл | Функция | Что пишет |
| --- | --- | --- |
| api `admin/installs.ts` | `cancelInstall` | `cancelRequestedAt` у активной задачи; дальше её гасит оркестратор |
| orch `installs/InstallRepo.ts` | `createJob` (из `Scheduler.startInstall`) | insert: новая задача в `queued`; `library = 'shared'`, если цель — облачный сервер общего режима |
| orch `installs/InstallRepo.ts` | `claimNext` | `queued` → `running` |
| orch `installs/InstallRepo.ts` | `unclaim` | `running` → `queued` (агенту не доставлен `InstallGame`) |
| orch `installs/InstallRepo.ts` | `recordProgress` | `bytesDownloaded`, `bytesTotal` у `running` |
| orch `installs/InstallRepo.ts` | `recordStage` | `stage` вперёд-только у `running` |
| orch `installs/InstallRepo.ts` | `finish` | → `done`; ждущие сессии получают `InstallFinished`. Задача хранилища без опубликованной версии — `fail` |
| orch `installs/SharedLibraryRepo.ts` | `requestSpace` (отчёт `InstallNeedsSpace`) | `sharedSpaceBytes` у `running`-задачи хранилища, пока нет разрешения |
| orch `installs/SharedLibraryRepo.ts` | `grant` (из `SharedLibrary.grantSpace`) | `sharedGrantedAt`: копирование в хранилище разрешено, место учтено |
| orch `installs/InstallRepo.ts` | `fail` | → `failed` + `error` (в том числе отмена админом) |
| orch `installs/InstallRepo.ts` | `abandon` | `queued` → `failed` + `error`: задачу больше не ждёт ни одна сессия |

## Общая библиотека (`shared_versions`, `shared_runtimes`)

Строки пишет оркестратор, файлы в хранилище меняет агент только по его командам. api ставит
лишь пометку удаления и настройки облака. Версия с `deleteError` не вытесняется автоматически,
пока админ не вмешается (удаление в админке снимает `deleteError`)
(`SharedLibraryRepo.failingVersionIds`). Версию с `deletingAt` не запускают и не считают ни
устаревшей, ни самой свежей.

| Файл | Функция | Что пишет |
| --- | --- | --- |
| orch `installs/InstallRepo.ts` | `finish` → `publishShared` | insert `shared_runtimes` (новые рантаймы установки) и `shared_versions` (`path`, `sizeBytes`, `buildId`, `egsCatalogBuild`, `prefixProton`, `runtimes`, `publishedAt`); та же сборка уже есть — ничего |
| orch `installs/SharedLibraryRepo.ts` | `markDeleting` (вытеснение в `SharedLibrary.grantSpace`) | `deletingAt`, `deleteError = null` — только у незанятых версий, занятость перепроверяется под блокировкой строк |
| api `admin/games.ts` | `deleteShared` | `deletingAt`, `deleteError = null` у незанятой версии; команду агенту отдаёт оркестратор (`SharedLibrary.deliverDeletes`) |
| orch `installs/SharedLibraryRepo.ts` | `removeVersion` (отчёт `SharedVersionDeleted`) | delete строки, только если она помечена `deletingAt` |
| orch `installs/SharedLibraryRepo.ts` | `clearDeleting` (отчёт `SharedVersionDeleteFailed`) | `deletingAt = null`, `deleteError` — причина |
| orch `installs/SharedLibraryRepo.ts` | `dropMissing` (отчёт `SharedLibrarySwept`) | delete строк `shared_versions` и `shared_runtimes`, чьих папок нет в хранилище |

Удаление строки версии обнуляет `sessions.sharedVersionId` (`on delete set null`).

Режим общей библиотеки у облачного сервера — `cloud_servers.sharedLibrary`: снимок настройки на
момент создания, пишет orch `cloud/cloudRows.ts` `createServer` (и также api `admin/cloud.ts`
`addCloudServer` при вставке вручную, с дефолтным значением `false`) и дальше не меняет. Сама
настройка (`sharedLibrary` в `settings` под ключом `cloud`) — api `admin/cloud.ts`
`updateCloudSettings`.

## Пакеты «Из ящика» (`own_game_versions`, `own_game_copies`)

Версии заводит и ведёт до `ready` api: загрузка из админки, CLI выкладки и проверка пакета.
Копии по местам (сервер `gamestore` или общая библиотека облака) ведёт оркестратор; api только
возвращает неудачную копию в `placing` по «Повторить». Агент строк не пишет: он раскладывает и
удаляет пакеты по командам `PlaceOwnGame`/`RemoveOwnGame` и отвечает отчётами
`OwnGamePlaced`/`OwnGamePlaceFailed`/`OwnGameRemoved`/`OwnGameRemoveFailed`/`OwnGameNeedsSpace`.
Текущая версия игры — `own_games.version`: её двигает только готовая версия с большим `seq`
(`promoteIfNewer` в `apps/api/src/ownGames/uploads.ts`).

| Файл | Функция | Что пишет |
| --- | --- | --- |
| api `ownGames/uploads.ts` | `insertVersion` (из `startUpload` и `cli.ts` `addVersion`) | insert версии: `seq`, `version` (нет — `String(seq)`), из админки — `uploading` с `s3UploadId`, из CLI — сразу `ready` с `sha256` и `uploadedAt`; готовая — `own_games.version` |
| api `ownGames/uploads.ts` | `completeUpload` | `uploadedAt`, `s3UploadId = null`: multipart закрыт, ждёт проверки |
| api `ownGames/uploads.ts` | `cancelUpload` | `uploading` → `failed` («Загрузка отменена») |
| api `ownGames/uploads.ts` | `markReady` (из `PackageVerifier`) | собранная `uploading` → `ready`, `sha256`, `error = null`; `own_games.version` |
| api `ownGames/PackageVerifier.ts` | `failVersion` | `uploading` → `failed` + `error`: размер не сошёлся или загрузка брошена (старше суток) |
| api `ownGames/OwnGamesAdmin.ts` | `retryOwnGameCopy` | копия `failed` → `placing`, `error`, `writerId` и запрос места обнуляются |
| api `ownGames/OwnGamesAdmin.ts` | `deleteOwnGame` | `own_games.published = false`, `deletingAt`; версии и копии убирает оркестратор |
| orch `ownGames/OwnGameRepo.ts` | `insertCopy` | insert копии в `placing`, или сразу `ready`, если агент уже сообщает пакет у себя |
| orch `ownGames/OwnGameRepo.ts` | `assignWriter` | `writerId` — кому ушла команда; запрос и разрешение места прежнего писателя обнуляются |
| orch `ownGames/OwnGameRepo.ts` | `moveCopy` | `placing` → `ready` (`OwnGamePlaced`) или `failed` + `error` (`OwnGamePlaceFailed`); `placing`/`ready` → `removing` с новым `writerId`; `removing` → `ready` + `error` (`OwnGameRemoveFailed`) |
| db `ownGamePlaces.ts` | `deleteCopy` (из orch `OwnGamePlacer`) | delete копии: `OwnGameRemoved`, сервер удалён из админки, у ненужной версии — `failed` или `placing` без отправленной команды |
| db `ownGamePlaces.ts` | `requestCopySpace` (отчёт `OwnGameNeedsSpace`) | `spaceBytes`, `spaceRequestedAt` у копии общей библиотеки |
| db `ownGamePlaces.ts` | `grantCopySpace` (из orch `SharedLibrary.grantSpace`) | `spaceGrantedAt`: место в хранилище разрешено |
| orch `ownGames/OwnGameRepo.ts` | `deleteVersion` (после удаления объекта S3) | delete версии без копий: устаревшей или удаляемой игры |
| orch `ownGames/OwnGameRepo.ts` | `deleteOwnGameRow` | delete `own_games` с `deletingAt` без версий; строка `games` остаётся |
| db `cloud.ts` | `retireWorker` (из orch `cloud/cloudRows.ts`) | delete копий удаляемого облачного сервера |

## Ачивки (`user_achievements`, `achievement_facts`, `achievement_players`)

Пишет только api, папка `achievements/`. Полученную ачивку никто не отзывает и не удаляет.

| Файл | Функция | Что пишет |
| --- | --- | --- |
| `AchievementRepo.ts` | `award` (проход, список, поток, открытие) | insert `user_achievements`: повтор отсекает первичный ключ |
| `AchievementRepo.ts` | `open` (RPC `achievements.open`) | `openedAt`, один раз |
| `AchievementRepo.ts` | `addFacts` (из `SteamFacts.ts`, `LiveFacts.ts` и `PlayerFacts.ts`) | insert `achievement_facts`: то, чего задним числом не узнать |
| `AchievementRepo.ts` | `rememberTimeZone` (список, поток) | `achievement_players.timeZone` |
| `AchievementRepo.ts` | `markChecked` (проход) | `achievement_players.checkedAt` после удачной проверки игрока |
| `AchievementRepo.ts` | `startedAt` (старт api) | ключ `achievementsStartedAt` в `settings`, один раз |

`session_state_marks` и `session_stage_marks` ачивки только читают.

Для ачивок пишут и две чужие колонки: `session_guests.friend_key` — `share/ShareGuest.ts` (вход гостя
и регистрация), `feedback.confirmed_at` — `admin/feedback.ts` («Подтвердить ошибку»).

## Удалённые аккаунты (`profile_deletions`)

Аккаунт удаляет api одной транзакцией (`profile/AccountDeletion.ts`): почти всё уходит каскадом от
`user`, токен Epic переезжает в `epic_revocations`, профили игр — в `profile_deletions`. Ключи S3
профилей есть только у оркестратора, поэтому файлы стирает он. Внешнего ключа на `user` у таблицы
нет: строка живёт дольше аккаунта.

| Файл | Функция | Что пишет |
| --- | --- | --- |
| api `profile/AccountDeletion.ts` | `deleteAccount` | insert строки вместе с удалением `user` |
| orch `profiles/ProfileEraser.ts` | `eraseOne` | `objectsDeletedAt` после удаления объектов S3 и рассылки `ForgetProfile`; при ошибке — `retryAt` через 10 минут |
| orch `profiles/ProfileEraser.ts` | `tick` | delete строк старше 15 дней: дольше копия профиля на диске сервера не живёт |

Пока строка есть, `ForgetProfile` получает каждый подключившийся сервер: он мог быть выключен.
