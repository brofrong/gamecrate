# Окна Steam при запуске, профиль до 1 ГиБ, cg-net в логах — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** игрок видит, что Steam ждёт его ответа, и может открыть экран. Сессия с окном Steam не умирает через 15 минут. Окна шейдеров нет. Профиль до 1 ГиБ сохраняется. Строки `cg-net` попадают в админские логи.

**Architecture:** `cg-session-stage` второй строкой печатает `dialog <заголовок>`. Агент сглаживает это значение (2 опроса) и шлёт его полем `dialog` в RPC `SessionStage`. Оркестратор хранит окно в колонках `sessions` и поднимает лимит старта до потолка. API отдаёт `steamDialog` в `SessionView`, сайт сразу предлагает «Показать экран» с подсказкой. Независимо от этого: лимит профиля, память агента, таймауты RustFS по размеру и дочитывание консоли облачного сервера после `ready` до маркера `cg-net done`.

**Tech Stack:** Bun, TypeScript, Effect 4.0.5, drizzle 1.0.0-rc.4 (Postgres), React (TanStack), bash (скрипты образа сессии).

**Spec:** `docs/superpowers/specs/2026-12-08-steam-dialogs-design.md`

## Global Constraints

- Работа только в worktree `~/.t3/worktrees/imt-cloud-gaming/steam-dialogs`, ветка `feat/steam-dialogs`. Общий checkout `~/work/imt-cloud-gaming` не трогать.
- brofrong не трогать. Живые проверки только на облачном сервере Selectel, и каждый запуск сервера согласует владелец (это делает контроллер, а не исполнитель задачи).
- Не печатать токены, пароли и URL БД. Не пушить без просьбы владельца.
- Не запускать `bun fmt` по всему репозиторию: только по тронутым файлам. Файлы, которые уже не отформатированы (`CloudScaler.ts`, `cloudScaler.test.ts`, `support.ts`, `config.ts`, `Player.tsx`), правятся вручную в их стиле.
- Коммиты на русском с префиксом `feat(...)`/`fix(...)`/`test(...)`, в конце строка `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Миграции: `cd packages/db && bunx drizzle-kit generate --name <имя>`, результат в `packages/db/migrations/<ts>_<имя>/migration.sql`.
- Тесты:
  - оркестратор: `cd apps/orchestrator && TEST_DATABASE_URL=postgres://cg:cg@127.0.0.1:5442/cloud_gaming bun test`;
  - агент: `cd apps/agent && bun test`;
  - веб: `cd apps/web && bun test`;
  - API: `cd apps/api && TEST_DATABASE_URL=... bun test`;
  - всё вместе: `bun run test` и `bun run check` в корне.
  
  Если нет `node_modules`, сначала выполнить `bun install` в корне worktree.
- `PROFILE_MAX_BYTES = 1024 * 1024 * 1024`. `mem_limit` агента `3g`.
- Потолок старта с окном Steam: настройка `startDialogCeilingMinutes`, по умолчанию 30, диапазон 10–120.
- Консоль облачного сервера после `ready` читается не чаще раза в 30 с и не дольше 10 мин, до строки `cg-net done`.
- Окно Steam считается появившимся после 2 опросов подряд с одним заголовком и пропавшим после 2 опросов подряд без окна. Заголовок не длиннее 120 символов, без переводов строк.
- Тексты сайта на русском и на «вы», как на нынешнем экране загрузки. Заголовок: «Steam ждёт вашего ответа». Ruling: в спеке было «твоего», но сайт везде на «вы».

## Review Focus

1. **Обычные окна Steam:** главное окно, список друзей, всплывашки и окно самой игры (`steam_app_*`) не дают строку `dialog`. Тест — Task 7, шаг 1.
2. **Разные версии агента и оркестратора:** `SessionStage` без поля `dialog` (старый агент) не трогает сохранённое окно. Поле optional, старый оркестратор лишнее поле игнорирует. Тест — Task 3, шаг 1.
3. **Перезапуск оркестратора, пока висит окно:** лимит берётся из колонки `steam_dialog_last`, а не из памяти. Тест — Task 3, шаг 1 (`snapshotOf` читает колонку).
4. **Окно было, потом игра стала `visible`:** агент шлёт `dialog: null`, сайт убирает подсказку, а лимит остаётся 30 мин (`steam_dialog_last` не сбрасывается). Тесты — Task 4, шаг 1, и Task 3, шаг 1.
5. **Облачный сервер поднят до релиза (маркера нет):** консоль дочитывается 10 мин и перестаёт, Selectel не опрашивается вечно. Тест — Task 2, шаг 1.

---

### Task 1: Профиль до 1 ГиБ, память агента, таймауты по размеру, крупные каталоги в ошибке

**Files:**
- Modify: `apps/agent/src/profile/HomeProfile.ts` (константа на строке ~32, комментарий ~28, `checkPackedSize`)
- Modify: `apps/agent/src/profile/ProfileStore.ts` (`GET_TIMEOUT`, `PUT_TIMEOUT`, `get`, `put`)
- Modify: `images/session/cg-profile-pack` (новый режим `--top`)
- Modify: `deploy/compose.worker.yaml:117` (`mem_limit: 3g`, комментарий «профиль до 1 ГиБ…»)
- Test: `apps/agent/test/supervisor.test.ts` (тесты около 2679, 2869, 2911, 2915), `apps/agent/test/profilePack.test.ts`, тест `ProfileStore` (если его нет, создать `apps/agent/test/profileStore.test.ts` только для `transferTimeout`)

**Interfaces:**
- Produces: `export const transferTimeout = (bytes: number): Duration.Duration` в `ProfileStore.ts`.
- Produces: `cg-profile-pack --top` печатает до 5 строк `<MiB>\t<путь>`, по убыванию размера.

- [ ] **Step 1: Переписать тесты лимита и написать новые**
  - В `supervisor.test.ts` сдвинуть границы на 1 ГиБ:
    - «profile archive over 1 GiB is not loaded»;
    - «exactly 1 GiB is still saved»;
    - `toContain("limit 1024 MiB")`;
    - «legacy cg-home over 1 GiB».
  - Новый тест «oversize error lists largest directories»: фейковый `cg-profile-pack --top` отдаёт `300\t.local/share/Steam/userdata/1/892970\n` → `reason` ошибки содержит `largest: 300 MiB .local/share/Steam/userdata/1/892970`.
  - Новый тест «oversize error without --top output keeps the base message»: `--top` падает → сообщение как раньше, без `; largest`.
  - `profilePack.test.ts`: на tar с файлами в `a/b/c/d/e/f/big` (3 МиБ) и `x/small` (1 МиБ) режим `--top` печатает первой строкой `3\ta/b/c/d/e`.
  - `transferTimeout(0)` = 2 мин, `transferTimeout(1024 * 1024 * 1024)` = 2 мин + 512 с.
- [ ] **Step 2: Запустить тесты и убедиться, что они падают**
  Run: `cd apps/agent && bun test test/supervisor.test.ts test/profilePack.test.ts`
  Expected: FAIL на новых границах и новых тестах.
- [ ] **Step 3: Реализовать**
  - `PROFILE_MAX_BYTES = 1024 * 1024 * 1024`. Комментарий про память: пик ≈ 2–3× архива, поэтому `mem_limit: 3g`.
  - `cg-profile-pack --top` читает `tar -tvf /tmp/cg-profile.tar`, суммирует размеры по префиксу пути до глубины 5 и печатает топ-5 в МиБ (целые, округление вверх).
  - `checkPackedSize`: при превышении лимита вызывает `--top` в том же контейнере. Если вызов удался и вывод не пуст, добавляет к сообщению `; largest: <MiB> MiB <путь>, ...`. Ошибку `--top` глотает.
  - `ProfileStore.put` берёт таймаут `transferTimeout(sealed.byteLength)`.
  - `ProfileStore.get` сначала узнаёт размер объекта (`client.file(key).stat()`, таймаут 30 с), потом качает с таймаутом `transferTimeout(size)`. Отсутствующий объект обрабатывается так же, как сейчас.
  - В compose `mem_limit: 3g`.
- [ ] **Step 4: Запустить тесты и убедиться, что они проходят**
  Run: `cd apps/agent && bun test`
  Expected: PASS
- [ ] **Step 5: Коммит**
  `feat(agent): профиль до 1 ГиБ, mem_limit 3g, таймауты RustFS по размеру, крупные каталоги в ошибке`

### Task 2: Строки `cg-net` после `ready`

**Files:**
- Modify: `apps/orchestrator/src/cloud/userData.ts:91` (`netProbe`)
- Modify: `apps/orchestrator/src/cloud/bootConsole.ts:90` (`captureBootConsole`)
- Modify: `apps/orchestrator/src/cloud/CloudScaler.ts` (`case "ready"`, ~376; вызов в `booting` ~339)
- Modify: `packages/db/src/schema/sessions.ts:188` (`cloudServers`) + миграция `cloud_console_tail`
- Test: `apps/orchestrator/test/bootConsole.test.ts`, `apps/orchestrator/test/cloudScaler.test.ts` (счётчик `consoleOutput` около 1596 поправить)

**Interfaces:**
- Produces: `captureBootConsole(name, osServerId, now): Effect<boolean, never, Db | Selectel>`. Возвращает `true`, если среди разобранных строк есть сообщение, которое после `trim()` оканчивается на `cg-net done`. При ошибке чтения или записи возвращает `false`.
- Produces: колонки `cloud_servers.console_read_at timestamptz`, `cloud_servers.console_done_at timestamptz` (поля `consoleReadAt`, `consoleDoneAt`).

- [ ] **Step 1: Написать падающие тесты**
  - `netProbe()` оканчивается на `echo "cg-net done"`.
  - `captureBootConsole` даёт `true` на консоли со строкой `[12:00:01] cg-net done`, `false` без неё и `false`, если `consoleOutput` падает.
  - `cloudScaler`, состояние `ready`, агент подключён:
    - `readyAt` 1 мин назад, `consoleReadAt` null → одно чтение, `consoleReadAt = now`;
    - через 10 с после чтения → чтения нет;
    - через 30 с → снова читает;
    - консоль с маркером → `consoleDoneAt = now`, дальше чтений нет;
    - `readyAt` 11 мин назад без маркера → чтения нет (Review Focus 5);
    - `osServerId` null → чтения нет.
  - Переход `booting → ready` ставит `consoleReadAt = now`, а при маркере и `consoleDoneAt`.
- [ ] **Step 2: Запустить тесты и убедиться, что они падают**
  Run: `cd apps/orchestrator && TEST_DATABASE_URL=... bun test test/bootConsole.test.ts test/cloudScaler.test.ts`
  Expected: FAIL
- [ ] **Step 3: Реализовать**
  - В `netProbe` добавить последнюю команду `echo "cg-net done"`.
  - `captureBootConsole` возвращает признак маркера.
  - Колонки и миграция `cloud_console_tail`.
  - В `case "ready"`, до раннего `return` для подключённого воркера, дочитать консоль, если выполнены все условия:
    - `readyAt` есть;
    - `consoleDoneAt` null;
    - `osServerId` есть;
    - `now − readyAt ≤ 10 мин`;
    - `consoleReadAt` null или `now − consoleReadAt ≥ 30 с`.
    
    После чтения обновить `consoleReadAt`, а если маркер найден, то и `consoleDoneAt`. Чтение в `prepareDelete` остаётся как есть.
- [ ] **Step 4: Запустить тесты и убедиться, что они проходят**
  Run: тот же набор, затем весь `bun test` оркестратора.
  Expected: PASS
- [ ] **Step 5: Коммит**
  `feat(cloud): дочитывать консоль после ready до cg-net done (не дольше 10 мин)`

### Task 3: Окно Steam в RPC, БД, настройках и автомате старта

**Files:**
- Modify: `packages/rpc/src/agent.ts:454` (`SessionStage` report: `dialog: Schema.optional(Schema.NullOr(Schema.String))`)
- Modify: `packages/rpc/src/settings.ts` (`startDialogCeilingMinutes`: `Schema.Int`, проверка 10..120, по умолчанию 30, строка в комментарии-списке настроек)
- Modify: `packages/db/src/schema/sessions.ts` (колонки `steam_dialog_title text`, `steam_dialog_since timestamptz`, `steam_dialog_last text`) + миграция `steam_dialog`
- Modify: `apps/orchestrator/src/SessionRepo.ts` (`setSteamDialog`, `snapshotOf`)
- Modify: `apps/orchestrator/src/SessionRunner.ts` (~457 `case "SessionStage"`; лог «Session state changed» ~157)
- Modify: `apps/orchestrator/src/lifecycle.ts` (`Snapshot.steamDialogLast`, ветка `starting` ~194)
- Modify: `apps/api/src/admin/settings.ts:53`, `apps/web/src/components/admin/SessionSettingsForm.tsx` (поле «Потолок запуска с окном Steam, мин»)
- Test: `apps/orchestrator/test/lifecycle.test.ts`, `apps/orchestrator/test/runner.test.ts`, `apps/api/test/settings.test.ts`, `apps/web/test/settingsForm.test.tsx`, тест rpc-схемы (если есть в `packages/rpc/test`)

**Interfaces:**
- Produces: RPC-отчёт `{ _tag: "SessionStage", sessionId, stage, dialog?: string | null }`. Отсутствие поля значит «окно не менялось», `null` — «окна нет», строка — заголовок.
- Produces: `SessionRepo.setSteamDialog(workerId: string, sessionId: string, title: string | null, now: Date)`.
  - title строкой: ставит `steam_dialog_title = title`, `steam_dialog_last = title`, `steam_dialog_since = now`, если заголовок сменился. Если тот же — `since` не трогает.
  - `null`: обнуляет `title` и `since`, `last` оставляет.
  - Сессии чужого воркера не трогает, как `setStage`.
- Produces: `Snapshot.steamDialogLast: string | null`. `SessionSettings.startDialogCeilingMinutes: number`.

- [ ] **Step 1: Написать падающие тесты**
  - `lifecycle.test.ts`, при `startTimeoutMinutes` 15 и `startDialogCeilingMinutes` 30:
    - 16 мин в `starting` без окна → `stopping`, `StopContainer`, `failReasons.startTimeout`;
    - 16 мин с `steamDialogLast: "Error - Steam"` → keep;
    - 31 мин с окном → `stopping`, `startTimeout`;
    - потолок 10 и таймаут 15, 14 мин с окном → keep (лимит = max из двух).
  - `runner.test.ts`:
    - `SessionStage` с `dialog: "Error - Steam"` → колонки `title`/`last`/`since` заполнены;
    - повтор с тем же заголовком → `since` прежний;
    - `dialog: null` → `title` и `since` null, `last = "Error - Steam"`;
    - отчёт без поля `dialog` после окна → колонки не меняются (Review Focus 2);
    - `snapshotOf` отдаёт `steamDialogLast` из колонки (Review Focus 3);
    - лог «Session state changed» при таймауте старта с окном содержит поле `steamDialog: "Error - Steam"`.
  - Схема RPC декодирует `SessionStage` без `dialog`, с `null` и со строкой.
  - Настройки: сохранённые настройки без ключа получают 30. Значения 9 и 121 отвергаются. Форма админки показывает и сохраняет поле.
- [ ] **Step 2: Запустить тесты и убедиться, что они падают**
  Run: тесты оркестратора, API и веба из списка Files.
  Expected: FAIL
- [ ] **Step 3: Реализовать**
  - Лимит старта: `steamDialogLast !== null ? max(startDialogCeilingMinutes, startTimeoutMinutes) : startTimeoutMinutes`.
  - `Decision` не меняется: заголовок для лога берётся из `row.steamDialogLast` в `SessionRunner`, когда `failReason === failReasons.startTimeout`.
  - `case "SessionStage"`: сначала `setStage`, затем `setSteamDialog`, если `report.dialog !== undefined`.
- [ ] **Step 4: Запустить тесты и убедиться, что они проходят**
  Run: `bun run test` в корне, `bun run check`.
  Expected: PASS
- [ ] **Step 5: Коммит**
  `feat(orchestrator): окно Steam у сессии, потолок старта 30 мин при окне`

### Task 4: Агент — разбор второй строки и сглаживание

**Files:**
- Create: `apps/agent/src/stageOutput.ts`
- Modify: `apps/agent/src/SessionSupervisor.ts` (`watchStage` ~1300, `reportStage` ~1267, тип `Session` ~606)
- Test: `apps/agent/test/stageOutput.test.ts`, `apps/agent/test/supervisor.test.ts`

**Interfaces:**
- Consumes: RPC-поле `dialog` из Task 3.
- Produces: `parseStageOutput(stdout: string): { stage: string; dialog: string | null }`.
  - Этап — первая непустая строка после `trim()`.
  - Окно — строка, которая начинается с `dialog `; берётся остаток после `trim()`. Пустой остаток → `null`.
  - `\r` и лишние строки игнорируются.
- Produces: `type DialogState = { current: string | null; candidate: string | null; streak: number }`, `initialDialogState`, `nextDialog(state: DialogState, observed: string | null): DialogState`.
  - `current` меняется на `observed`, когда одно и то же значение (заголовок или `null`), отличное от `current`, наблюдается 2 опроса подряд.

- [ ] **Step 1: Написать падающие тесты**
  - `parseStageOutput`:
    - `"login\n"` → `{stage:"login", dialog:null}`;
    - `"login\ndialog Error - Steam\n"` → dialog `"Error - Steam"`;
    - `"prepare\r\ndialog Steam Cloud\r\n"` → dialog `"Steam Cloud"`;
    - `"login\ndialog \n"` → dialog `null`;
    - `"visible"` → `{stage:"visible", dialog:null}`.
  - `nextDialog`:
    - один опрос с `"A"` → `current` null;
    - два подряд → `"A"`;
    - `"A","B"` → `current` null;
    - при `current "A"` один `null` → `"A"`, два `null` → `null`.
  - `supervisor.test.ts` (фейковый вывод скрипта этапа):
    - два опроса `login\ndialog Error - Steam` → ровно один emit `SessionStage {stage:"login", dialog:"Error - Steam"}` и лог сессии с заголовком;
    - затем два опроса `login` → emit `dialog: null` и лог исчезновения;
    - окно установлено, затем `visible` → emit `{stage:"visible", dialog:null}` (Review Focus 4);
    - сбой проверки (`CheckFailed`) состояние окна не меняет.
- [ ] **Step 2: Запустить тесты и убедиться, что они падают**
  Run: `cd apps/agent && bun test test/stageOutput.test.ts test/supervisor.test.ts`
  Expected: FAIL
- [ ] **Step 3: Реализовать**
  - `watchStage` разбирает вывод через `parseStageOutput`, ведёт `DialogState` в `Session` и при смене `current` шлёт `SessionStage` с текущим этапом и `dialog`.
  - Логи: `Effect.logInfo("Steam dialog appeared", { sessionId, title })` и `Effect.logInfo("Steam dialog gone", { sessionId, title })`. Они уходят в логи сессии, source `agent`, как остальные логи супервизора.
  - На `visible` emit с `dialog: null`, если `current` не null. Существующие ветки кодов выхода (126/127, 2, прочие) не меняются.
- [ ] **Step 4: Запустить тесты и убедиться, что они проходят**
  Run: `cd apps/agent && bun test`
  Expected: PASS
- [ ] **Step 5: Коммит**
  `feat(agent): окно Steam из второй строки cg-session-stage, сглаживание в 2 опроса`

### Task 5: API и сайт — подсказка, «Показать экран» сразу, метка в админке

**Files:**
- Modify: `packages/rpc/src/session.ts:172` (`SessionView.steamDialog: Schema.NullOr(Schema.Struct({ title: Schema.String, since: Schema.String }))`)
- Modify: `packages/rpc/src/admin.ts:48` (`steamDialog: Schema.NullOr(Schema.String)`)
- Modify: `apps/api/src/session/SessionRepo.ts` (~385–410), `apps/api/src/admin/sessions.ts` (33/51/69)
- Create: `apps/web/src/lib/steamDialog.ts`
- Modify: `apps/web/src/lib/loadingSteps.ts` (`revealDue` ~471), `apps/web/src/components/LoadingScreen.tsx` (~220–275), `apps/web/src/lib/adminFormat.ts:169`, `AdminSessionsTable.tsx:20`, `SessionsTab.tsx:34`
- Test: `apps/api/test/*` (тест вида сессии), `apps/web/test/loadingScreen.test.tsx`, `apps/web/test/player.test.tsx`, `apps/web/test/adminSessions.test.tsx`, `apps/web/test/steamDialog.test.ts`

**Interfaces:**
- Consumes: колонки `steam_dialog_title` и `steam_dialog_since` из Task 3.
- Produces: `steamDialogHint(title: string): string`.
- Produces: `sessionStageLabel(state, stage, steamDialog?: string | null)`. С заголовком добавляет `· окно Steam: <заголовок>`.

- [ ] **Step 1: Написать падающие тесты**
  - API:
    - `steamDialog` равен `{ title, since: ISO }` только при `state === "starting"` и заголовке не null;
    - в остальных состояниях `null`;
    - в админском списке приходит `steamDialog` = заголовок.
  - `steamDialogHint`:
    - `"Error - Steam"` → «Этот аккаунт Steam сейчас играет на другом компьютере. Кнопка «Continue» на экране отключит ту игру.»;
    - `"Steam Cloud Sync Conflict"` (любой заголовок с `/sync|cloud/i`) → «Steam не успел синхронизировать сохранения. Если вы недавно играли на другом устройстве, подождите и повторите. Иначе нажмите «Play anyway».»;
    - любой другой → «Steam что-то спрашивает — откройте экран и ответьте.»
  - `revealDue`:
    - `steamDialog` не null и поток готов → `true` сразу, без `REVEAL_FACTOR`;
    - поток не готов → `false`.
  - `LoadingScreen`: при окне видны «Steam ждёт вашего ответа», подсказка и кнопка «Показать экран» с подсветкой (класс brand-cyan, как у основных кнопок). Без окна экран прежний.
  - `player.test.tsx`: окно появилось → предложение «Показать экран» есть сразу.
  - `adminSessions.test.tsx`: метка «окно Steam: Error - Steam».
- [ ] **Step 2: Запустить тесты и убедиться, что они падают**
  Run: `cd apps/web && bun test`, тесты API.
  Expected: FAIL
- [ ] **Step 3: Реализовать**
  - Ключи подсказок — константы в `steamDialog.ts`. Task 7 уточнит их по живому снятию; тексты выше точные.
- [ ] **Step 4: Запустить тесты и убедиться, что они проходят**
  Run: `bun run test`, `bun run check`.
  Expected: PASS
- [ ] **Step 5: Коммит**
  `feat(web): «Steam ждёт вашего ответа» и «Показать экран» сразу при окне Steam`

### Task 6: Живое снятие окон и ключа шейдеров (контроллер, с согласия владельца)

Делает контроллер, не субагент. Нужен платный облачный сервер Selectel и аккаунт владельца. Не начинать без явного «да» владельца на запуск сервера. Сеансы идут на текущем релизе с srv5; в контейнер сессии заходить приёмом remote_exec из памяти проекта.

- [ ] **Step 1:** Обычный запуск без окон (Valheim или другая игра из библиотеки владельца). В контейнере сессии, с X11-окружением клиента Steam, раз в 2 с до `visible` снимать все видимые окна: id, `getwindowname`, `WM_CLASS` (`xprop`), `comm` процесса-владельца (`xdotool getwindowpid`), геометрию (`xwininfo`). Записать в `.superpowers/sdd/.../capture-normal.txt`.
- [ ] **Step 2:** Если получится вызвать окна, снять так же. Окно 3 — владелец играет в Steam на другом компьютере. Окно 1 — свежий профиль или облачный сейв. Окно 2 — если появится.
- [ ] **Step 3:** Ключ шейдеров. В том же контейнере скопировать `config/config.vdf`, `registry.vdf`, `userdata/*/config/localconfig.vdf`. Выключить в настройках клиента «Shader Pre-Caching» и «Allow background processing of Vulkan shaders» (через «Показать экран» владельцем или вводом `xdotool`). Скопировать снова и сделать diff.
- [ ] **Step 4:** Удалить сервер или оставить автомасштабу: при `min=0` он уйдёт сам. В ledger записать:
  - заголовки и классы обычных окон (список игнора для Task 7);
  - заголовки найденных диалогов (ключи подсказок для Task 5);
  - файл и путь ключа шейдеров со значением для Task 8.
  
  Если ключ не нашёлся, Task 8 не выполняется: окно шейдеров ловит общий механизм. Ruling пишется в ledger.

### Task 7: `cg-session-stage` — вторая строка `dialog`

**Files:**
- Modify: `images/session/cg-session-stage` (ветка Steam, функция `steam_dialog_title`)
- Modify: `apps/agent/test/sessionStage.test.ts` (фейк `xdotool getwindowname`, фейк `getwindowpid`; хелпер `setWindowName(win, name)`)
- Modify (по данным Task 6): ключи в `apps/web/src/lib/steamDialog.ts`

**Interfaces:**
- Consumes: список обычных окон из ledger (Task 6). Предварительный список игнора: заголовки `Steam`, `Friends List`, пустой заголовок, окна меньше 64×64, окна процессов игры (потомки `reaper`) и класс `steam_app_*`.
- Produces: контракт вывода — строка 1 этап, строка 2 (необязательная) `dialog <заголовок>`. Заголовок без `\n`/`\r`, обрезан до 120 символов.

- [ ] **Step 1: Написать падающие тесты**
  Окно с заголовком `Error - Steam` у процесса клиента Steam, игры нет:
  - вывод `login\ndialog Error - Steam`, код 0;
  - с запущенным `reaper` → `prepare\ndialog Error - Steam`.
  
  Review Focus 1 — без строки `dialog`:
  - только окна `Steam` и `Friends List`;
  - окно 40×40 с любым заголовком;
  - окно игры (`steam_app_892970`) и игра `visible`;
  - заголовок из 200 символов с переводом строки → одна строка, 120 символов.
- [ ] **Step 2: Запустить тесты и убедиться, что они падают**
  Run: `cd apps/agent && bun test test/sessionStage.test.ts`
  Expected: FAIL
- [ ] **Step 3: Реализовать `steam_dialog_title`**
  Вызывается только в ветке Steam, после `use_x11_env_of` клиента и только если этап не `visible`. Окна ищутся `xdotool search --onlyvisible --pid` по клиенту и его потомкам (`steamwebhelper`), каждый вызов под `timeout ${x11_timeout_sec}`. Печатает первый подходящий заголовок или ничего. Внешний вид первой строки и коды выхода не меняются.
- [ ] **Step 4: Запустить тесты и убедиться, что они проходят**
  Run: `cd apps/agent && bun test`, `cd apps/web && bun test`
  Expected: PASS
- [ ] **Step 5: Коммит**
  `feat(session): cg-session-stage сообщает окно Steam второй строкой`

### Task 8: Выключить предкомпиляцию шейдеров (если Task 6 нашёл ключ)

**Files:**
- Modify: `apps/agent/src/steam/seedContainer.ts` (рядом с `setLaunchOptions` ~333, хелперы `parseVdf`/`setPath`/`formatVdf` из `./vdf`) или `images/session`, если ключ общий для клиента, а не профиля
- Test: тест засева в `apps/agent/test/` (тот же файл, что для `setLaunchOptions`)

**Interfaces:**
- Consumes: файл и путь ключа из ledger (Task 6).
- Produces: `disableShaderPreCaching(...)` с той же формой параметров, что у `setLaunchOptions`. Вызывается там же, до старта клиента Steam.

- [ ] **Step 1: Написать падающие тесты**
  - Файл с чужими ключами → после засева ключ выключен, остальные ключи и значения на месте.
  - Файла нет → файл создаётся только с этим ключом.
  - Повторный засев не меняет файл.
- [ ] **Step 2: Запустить тесты и убедиться, что они падают**
  Run: `cd apps/agent && bun test <файл теста засева>`
  Expected: FAIL
- [ ] **Step 3: Реализовать слиянием VDF**, как у `setLaunchOptions`, без замены файла.
- [ ] **Step 4: Запустить тесты и убедиться, что они проходят**
  Run: `cd apps/agent && bun test`
  Expected: PASS
- [ ] **Step 5: Коммит**
  `feat(agent): выключить предкомпиляцию шейдеров Steam при засеве`

### Task 9: Живая проверка (контроллер, после слияния и релиза rc с согласия владельца)

Слияние в main, тег rc, выкатка на srv5 и запуск сервера Selectel — только с явного «да» владельца на каждый шаг.

- [ ] Аккаунт занят на другом компьютере → на сайте «Steam ждёт вашего ответа» с подсказкой → «Continue» на экране → игра `visible`.
- [ ] Valheim со свежим сохранённым профилем: окна 1 нет, в логах `profileSaved: true`.
- [ ] Во вкладке «Логи» (source `boot`) есть строки `cg-net`, включая `cg-net done`.
- [ ] Окна шейдеров нет.
