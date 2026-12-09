# Общая клавиатура в ссылке на сессию — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** клавиатура сессии у нескольких игроков сразу (владелец всегда + гости с ⌨️), мышь у одного.

**Architecture:** патч Selkies 2.0.0 в образе сессии добавляет в таблицу токенов признак
`kb_control` и делит ввод на клавиатурный и мышиный; агент по метке образа сообщает, что сервер
это умеет (`StreamReady.sharedKeyboard`); оркестратор кладёт `kbControl` в таблицу доступа;
api/сайт получают раздельные права «клавиатура» и «мышь».

**Tech Stack:** Python 3 (Selkies 2.0.0, unittest), Bun, Effect 4, drizzle/Postgres, React 19, lucide-react.

**Spec:** `docs/superpowers/specs/2026-12-09-shared-keyboard-design.md` (одобрена владельцем 2026-12-09).

## Global Constraints

- Ветка `feat/shared-keyboard`, worktree `~/.t3/worktrees/imt-cloud-gaming/shared-keyboard`. Не пушить,
  не деплоить, не трогать brofrong, не запускать платные серверы Selectel.
- Совместимость в обе стороны: старый Selkies игнорирует `kb_control`; новый Selkies без
  `kb_control` в таблице ведёт себя ровно как сегодня; старый агент/оркестратор не ломается от
  новых полей (они `Schema.optional` в протоколе агента).
- Метка образа: `ru.gamecrate.selkies.shared-keyboard="1"`.
- Клавиатурные сообщения Selkies: `kd`, `ku`, `kh`, `kr`, `co,`. Мышь: `m`, `m2`. `cmd` и буфер — только
  держатель `active_mk_token` (как сейчас).
- Права в базе хранятся «как есть»: `session_guests.kb_control` — клавиатура, `mk_control` — мышь
  (индекс `session_guests_mk_idx` остаётся). Мышь включает клавиатуру: в Selkies гостю уходит
  `kb_control = kb_control || mk_control`, на сайте ⌨️ показан включённым при `keyboard || mouse`.
- Тексты дословно: «Клавиатура общая: договоритесь, кто на каких клавишах — например, WASD и
  стрелки.», «Сервер ещё не обновлён», «Мышь у гостя {имя}», «Вернуть себе», на старом сервере —
  прежние «Клавиатура и мышь» / «Клавиатура и мышь у гостя {имя}». Иконки `lucide-react`.
- Миграции — только drizzle-kit (`cd packages/db && bunx drizzle-kit generate --name X`), снапшоты
  руками не править.
- Тесты: `packages/db`, `apps/api`, `apps/orchestrator` — `bun test --env-file=../../.env` из папки
  пакета; `apps/web`, `apps/agent`, `packages/rpc` — `bun test`; типы — `bun run check` из корня,
  `bun run lint`. Python-тесты патча — см. задачу 1.
- Форматировать только тронутые файлы (`bun fmt <файлы>`); `apps/web/src/components/Player.tsx`,
  `apps/orchestrator/src/config.ts`, `apps/orchestrator/test/support.ts` — правятся руками.
- Тесты web подменяют `../src/rpc` через `mock.module`: при новых экспортах `rpc.ts` держать полную
  форму в `apps/web/test/moduleStubs.ts`.
- Комментарии и коммиты по-русски; коммит кончается строкой
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. Владелец, пока мышь у гостя: его клавиши доходят до игры, а движения мыши молча отбрасываются
   (без warning на каждое сообщение). Тест — задача 1 (`test_owner_keyboard_while_guest_has_mouse`,
   `test_mouse_from_keyboard_only_is_silent`).
2. Новый образ со старым оркестратором (таблица без `kb_control`): держатель `mk_control` получает
   клавиатуру и мышь, владелец-одиночка сохраняет `kr`. Тест — задача 1 (`test_legacy_table`).
3. Владелец снимает мышь с гостя, у которого не было своей клавиатуры: гость теряет и клавиатуру
   (в Selkies `kb_control` false). Тест — задача 3 (`accessTable`) и задача 4 (`setGuest`).
4. Старый сервер: `setGuest` с `keyboard: true` — `KeyboardShareUnavailable`, а включение мыши
   (сайт шлёт `keyboard: false`) работает. Тест — задача 4.
5. Переподключение агента к живой сессии (усыновление): повторный `StreamReady` несёт тот же
   `sharedKeyboard`, а не `false`. Тест — задача 2.

---

### Task 1: Патч Selkies 2.0.0 и сборка образа

**Files:**
- Create: `images/session/selkies/shared-keyboard.patch` (diff против тега `2.0.0`, пути `a/src/selkies/…`)
- Create: `images/session/selkies/test_shared_keyboard.py`
- Modify: `images/session/Dockerfile` (после `FROM … base@sha256:1914…`, до `USER` в конце сборки), `images/session/README.md`

**Interfaces:**
- Produces (в `selkies/sessions.py` после патча):
  - `KEYBOARD_PREFIXES = ("kd", "ku", "kh", "kr", "co,")`, `MOUSE_PREFIXES = ("m", "m2")`
  - `keyboard_tokens: frozenset[str]`
  - `set_token_table(table: dict[str, dict]) -> None` — пишет `user_tokens`, `active_mk_token`
    (первый с `mk_control`), `keyboard_tokens` (все с `kb_control: true`)
  - `keyboard_authorized(token: Optional[str], is_viewer: bool) -> bool` — токен в `keyboard_tokens`,
    или `== active_mk_token`, или (нет `active_mk_token` и роль токена в `user_tokens` —
    `controller`); зритель — только при `enable_collab`
  - `input_attached(token: Optional[str], is_viewer: bool) -> bool` — клавиатура или мышь (то, что
    сейчас считает `_send_collab_state`)
  - `shared_keyboard_verdict(msg: str, token: Optional[str], is_viewer: bool) -> Optional[str]` —
    только при `master_token`: `"allow"` клавиатура от держателя; `"drop"` молча (мышь от держателя
    одной клавиатуры; `kr`, когда держателей клавиатуры больше одного); `"deny"` клавиатура от
    не держателя; `None` — не наше дело, дальше штатные проверки
  - Держателей для `kr` считать по `keyboard_authorized` над всеми токенами `user_tokens`.

- [ ] **Step 1: Исходники.** Если нет `/tmp/selkies-src` на теге `2.0.0`:
  `git clone --depth 1 --branch 2.0.0 https://github.com/selkies-project/selkies /tmp/selkies-src`.
  Рабочие правки — там; в репо попадают только patch и тест.

- [ ] **Step 2: Написать падающий тест** `images/session/selkies/test_shared_keyboard.py` (unittest, без
  pytest). Импорт `selkies.sessions` из `os.environ["SELKIES_PATH"]` (папка, где лежит пакет
  `selkies`), `sessions.app_settings.master_token` подменить на непустую строку в `setUp`. Таблица:
  `{"own": {"role":"controller","slot":1,"mk_control":False,"kb_control":True}, "g1": {"role":"viewer","slot":None,"mk_control":True,"kb_control":True}, "g2": {"role":"viewer","slot":None,"mk_control":False,"kb_control":True}, "g3": {"role":"viewer","slot":2,"mk_control":False,"kb_control":False}}`. Тесты:
  - `test_owner_keyboard_while_guest_has_mouse`: `verdict("kd,65","own",False) == "allow"`
  - `test_keyboard_guest`: `verdict("ku,65","g2",True) == "allow"`, `verdict("co,end,x","g2",True) == "allow"`
  - `test_mouse_from_keyboard_only_is_silent`: `verdict("m,1,1,0,0","g2",True) == "drop"`, то же для `"own"`
  - `test_mouse_holder`: `verdict("m,1,1,0,0","g1",True) is None` (дальше штатная проверка пустит)
  - `test_non_holder_denied`: `verdict("kd,65","g3",True) == "deny"`; `verdict("js,c,0","g3",True) is None`
  - `test_kr_with_many_holders`: `verdict("kr","g2",True) == "drop"`, `verdict("kr","own",False) == "drop"`
  - `test_kr_single_holder`: таблица только `own` (`kb_control` True) → `verdict("kr","own",False) == "allow"`
  - `test_legacy_table`: таблица без `kb_control`: `{"own": controller mk False, "g1": viewer mk True}` →
    `verdict("kd,65","g1",True) == "allow"`, `verdict("kd,65","own",False) == "deny"`; таблица только
    `own` controller без mk → `verdict("kr","own",False) == "allow"`
  - `test_collab_off`: `enable_collab` подменён на `(False, …)` → `verdict("kd,65","g2",True) == "deny"`,
    `verdict("kd,65","own",False) == "allow"`
  - `test_not_secure`: `master_token` пустой → `verdict("kd,65","g3",True) is None`
  - `test_input_attached`: `own`, `g1`, `g2` — True; `g3` — False
  - `test_cmd_untouched`: `verdict("cmd,ls","own",False) is None`

- [ ] **Step 3: Убедиться, что тест падает:**
  `cd /tmp && SELKIES_PATH=/tmp/selkies-src/src python3 -I ~/.t3/worktrees/imt-cloud-gaming/shared-keyboard/images/session/selkies/test_shared_keyboard.py`
  → ошибки `AttributeError` (функций нет).

- [ ] **Step 4: Патч в `/tmp/selkies-src`:**
  - `sessions.py`: всё из Interfaces; докстринг модуля — про два набора держателей.
  - `websockets_mode.py` `handle_tokens`: вместо ручной записи `user_tokens`/`active_mk_token` —
    `sessions.set_token_table(new_token_data)`.
  - `webrtc_engine.py`: в обработчике сообщений канала данных (~стр. 1990, перед шлюзом зрителя)
    `verdict = shared_keyboard_verdict(msg, client_token, client_type == ClientType.VIEWER)`;
    `"allow"` — пропустить шлюз зрителя и `_secure_input_denied` (геймпадный шлюз и дальнейшую
    обработку не трогать); `"drop"` — `return` без лога; `"deny"` — `logger.warning` (как сейчас для
    чужого ввода) и `return`; `None` — штатный путь. `_send_collab_state` — `granted =
    input_attached(...)`; `peer_holds_input_authority` — `input_attached` для зрителя и защищённого
    режима вместо нынешних проверок только мыши.
  - `git -C /tmp/selkies-src diff > images/session/selkies/shared-keyboard.patch`.

- [ ] **Step 5: Тест проходит** (команда шага 3) → `OK`.

- [ ] **Step 6: Dockerfile.** Сразу после `FROM`-а base: `COPY selkies/ /tmp/selkies-patch/`, затем
  `RUN`: найти папку пакета (`python3 -c 'import os,selkies;print(os.path.dirname(selkies.__file__))'`
  — тот интерпретатор, которым base запускает Selkies; если это venv, взять его python),
  `patch -p3 --forward --batch -d <папка> < shared-keyboard.patch`, затем
  `SELKIES_PATH=<родитель папки> python3 -I /tmp/selkies-patch/test_shared_keyboard.py`, затем удалить
  `/tmp/selkies-patch`. Любая ошибка — сборка падает (`set -eu`). `LABEL
  ru.gamecrate.selkies.shared-keyboard="1"`. Комментарий над шагом — зачем патч и что при смене base
  его надо перенести. README образа — абзац о патче.

- [ ] **Step 7: Проверка на настоящей базе** (обязательно: CI собирает образ только на тег):
  `docker run --rm --platform linux/amd64 -v "$PWD/images/session/selkies":/p:ro --entrypoint sh ghcr.io/selkies-project/selkies/base@sha256:191428b47ee11e6670547a5012a2a939c1b4df257a0a5293c226ab337c8a4723 -c '<те же команды, что в RUN, с копией пакета в /tmp>'`
  → патч наложился, тест `OK`. Если пакет в базе не совпадает с тегом `2.0.0` и патч не ложится —
  перегенерировать патч против файлов из базы (`docker cp`), не ослабляя `--forward --batch`.

- [ ] **Step 8: Commit** `feat(session): патч Selkies — клавиатура у нескольких, мышь у одного`.

### Task 2: Протокол и агент

**Files:**
- Modify: `packages/rpc/src/streamAccess.ts` (`StreamAccessEntry`), `packages/rpc/src/agent.ts` (`StreamReady`)
- Modify: `apps/agent/src/StreamAccess.ts` (`SelkiesTokenTable`, `selkiesTokenTable`), `apps/agent/src/SessionSupervisor.ts` (~2117, ~2229)
- Test: `apps/agent/test/` — существующие тесты `StreamAccess`/`SessionSupervisor` (найти по `selkiesTokenTable` и `protected:`)

**Interfaces:**
- Produces: `StreamAccessEntry.kbControl: Schema.optional(Schema.Boolean)`;
  `StreamReady.sharedKeyboard: Schema.optional(Schema.Boolean)`;
  `SHARED_KEYBOARD_LABEL = "ru.gamecrate.selkies.shared-keyboard"` (экспорт из `apps/agent/src/StreamAccess.ts`);
  `SelkiesTokenTable[token].kb_control: boolean`.

- [ ] **Step 1: Тесты:**
  - `selkiesTokenTable` с `kbControl: true` → `kb_control: true`; без поля → `kb_control: false`.
  - Сессия, чей контейнер (`docker.inspect`) несёт метку `SHARED_KEYBOARD_LABEL: "1"` →
    `StreamReady.sharedKeyboard === true`; без метки → `false`.
  - Усыновление живой сессии (ветка `known.phase === "ready"`) с меткой на контейнере →
    повторный `StreamReady.sharedKeyboard === true`.
- [ ] **Step 2: Прогнать — падают.** `cd apps/agent && bun test`
- [ ] **Step 3: Реализация.** Признак читать из `labels` контейнера сессии (Docker кладёт метки образа
  в `Config.Labels` контейнера; `DockerClient.inspect` их уже отдаёт), один раз после создания или при
  усыновлении, хранить в записи сессии рядом с `masterToken`. Докстринг `AgentReport` — про
  `sharedKeyboard`.
- [ ] **Step 4: Тесты проходят** `cd apps/agent && bun test && cd ../../packages/rpc && bun test`
- [ ] **Step 5: Commit** `feat(agent): kb_control в таблице Selkies и признак общей клавиатуры`.

### Task 3: База и оркестратор

**Files:**
- Modify: `packages/db/src/schema/sessions.ts` (`sessions`, `sessionGuests` + докстринги)
- Create: миграция `packages/db/migrations/<ts>_shared_keyboard/` (`bunx drizzle-kit generate --name shared_keyboard`)
- Modify: `apps/orchestrator/src/StreamAccess.ts` (`accessTable`), `apps/orchestrator/src/SessionRepo.ts` (`pendingAccess`, `setStreamUrl`), `apps/orchestrator/src/SessionRunner.ts:337`
- Test: `apps/orchestrator/test/` (тесты `accessTable`, `setStreamUrl`/`StreamReady`)

**Interfaces:**
- Produces: `sessionGuests.kbControl` (`kb_control boolean not null default false`);
  `sessions.streamSharedKeyboard` (`stream_shared_keyboard boolean not null default false`);
  `accessTable(owner, guests: {streamToken, slot, mkControl, kbControl}[], shareActive)`;
  `setStreamUrl(workerId, sessionId, streamUrl, streamProtected?, sharedKeyboard?)`.

- [ ] **Step 1: Тесты:**
  - `accessTable`: владелец всегда `kbControl: true`, `mkControl` как сейчас; гость `{mk:false, kb:true}`
    → `kbControl: true, mkControl: false`; гость `{mk:true, kb:false}` → `kbControl: true, mkControl: true`;
    гость `{mk:false, kb:false}` → `kbControl: false`; два гостя с `kb` — оба `kbControl: true`.
  - Отчёт `StreamReady` с `sharedKeyboard: true` → `sessions.stream_shared_keyboard = true`; без поля → `false`.
  - `pendingAccess` возвращает `kbControl` гостей.
- [ ] **Step 2: Прогнать — падают.** `cd apps/orchestrator && bun test --env-file=../../.env`
- [ ] **Step 3: Схема → миграция → код.** Runner передаёт `report.sharedKeyboard === true` (как `protected`).
- [ ] **Step 4: Тесты проходят** (оркестратор и `packages/db`).
- [ ] **Step 5: Commit** `feat(orchestrator): клавиатура гостей в таблице доступа`.

### Task 4: api — права «клавиатура» и «мышь»

**Files:**
- Modify: `packages/rpc/src/share.ts`, `apps/api/src/share/ShareRepo.ts`, `apps/api/src/share/rpc.ts`
- Test: `apps/api/test/share.test.ts`, `apps/api/test/shareGuest.test.ts`

**Interfaces:**
- Produces (контракт для задач 5–6):
  - `ShareGuestRow = {id, name, online, slot, keyboard: boolean, mouse: boolean}` — `keyboard` это
    `kb_control` как есть, `mouse` — `mk_control`; поля `mkControl` больше нет.
  - `ShareGuestView`: вместо `mkControl` — `keyboard`, `mouse` (так же «как есть»).
  - `ShareOwnerView.keyboardShare: "ok" | "old_server" | "not_ready"` — `stream_url` null →
    `not_ready`; `stream_shared_keyboard` → `ok`; иначе `old_server`.
  - `class KeyboardShareUnavailable` (TaggedError, `{}`), в ошибках `share.setGuest`.
  - `share.setGuest` payload `{guestId, gamepad, keyboard, mouse}`.
  - `share.takeBackInput` — снимает только мышь (`mk_control`), `kb_control` не трогает.
- Consumes: колонки задачи 3.

- [ ] **Step 1: Тесты** (api, на тестовой базе):
  - два гостя `setGuest(keyboard: true)` на сессии с `stream_shared_keyboard` → у обоих `keyboard: true`, `access_version` вырос дважды.
  - `mouse: true` гостю B при мыши у A → у A `mouse: false`, его `keyboard` не изменился.
  - `takeBackInput` → у всех `mouse: false`, `keyboard` как был.
  - сессия со `stream_url`, без `stream_shared_keyboard`: `keyboard: true` → `KeyboardShareUnavailable`, база не тронута; `{keyboard: false, mouse: true}` → ок.
  - `ownerView.keyboardShare`: `not_ready` / `old_server` / `ok`.
  - `guestHeartbeat` гостя только с `kb_control` двигает `sessions.last_input_at`.
  - `kick` и `revoke` сбрасывают и `kb_control`.
- [ ] **Step 2: Прогнать — падают.** `cd apps/api && bun test --env-file=../../.env test/`
- [ ] **Step 3: Реализация.** `KeyboardShareUnavailable` — ветка результата `setGuest` (как
  `NoFreeGamepad`), проверка под локом сессии. Обновить докстринги `share.ts` и `ShareRepo.ts`.
- [ ] **Step 4: Тесты api проходят;** `bunx turbo run check --filter=@cg/api --filter=@cg/rpc` чисто
  (ошибки типов в `apps/web` ожидаемы до задачи 5).
- [ ] **Step 5: Commit** `feat(api): раздельные права клавиатура и мышь у гостя`.

### Task 5: Сайт владельца

**Files:**
- Modify: `apps/web/src/components/session/useShare.ts`, `SharePanel.tsx` (`GuestRow`, блок держателя мыши ~347), `InputTakenBar.tsx`
- Test: `apps/web/test/sharePanel.test.tsx`, `apps/web/test/sessionMenu.test.tsx` (и где фикстуры `ShareGuestRow`)

**Interfaces:**
- Consumes: контракт задачи 4.
- Produces: `ShareController.setGuest(guestId: string, gamepad: boolean, keyboard: boolean, mouse: boolean): void`.

- [ ] **Step 1: Тесты:**
  - Строка гостя: кнопки «Только смотреть», «Геймпад», «Клавиатура», «Мышь», отключить. Клик
    «Клавиатура» → `setGuest(id, gamepad, true, mouse)`; клик «Мышь» → `setGuest(id, gamepad, guest.keyboard, true)`.
  - У гостя `mouse: true`, `keyboard: false` → «Клавиатура» нажата (`aria-pressed`) и `disabled`.
  - `keyboardShare: "old_server"` → «Клавиатура» `disabled` с `title` «Сервер ещё не обновлён»; кнопка
    мыши подписана «Клавиатура и мышь»; `"not_ready"` → `disabled` без этого `title`.
  - Подсказка «Клавиатура общая: договоритесь, кто на каких клавишах — например, WASD и стрелки.» есть,
    когда у кого-то `keyboard || mouse` при `ok`, и нет без этого.
  - `InputTakenBar` и блок в панели: при `ok` — «Мышь у гостя Маша»; при `old_server` —
    «Клавиатура и мышь у гостя Маша»; гость только с `keyboard` — плашки нет.
  - «Только смотреть» → `setGuest(id, false, false, false)`.
- [ ] **Step 2: Прогнать — падают.** `cd apps/web && bun test`
- [ ] **Step 3: Реализация.** Спиннеры: `"watch" | "gamepad" | "keyboard" | "mouse"`. «Только смотреть»
  нажата при `slot === null && !keyboard && !mouse`. `title` у заблокированной мышью «Клавиатура» —
  «С мышью клавиатура включена всегда» (моё решение, текста в спеке нет).
- [ ] **Step 4: Тесты web проходят** (`bun test` и в `docker run --rm -v "$PWD":/app:ro -w /app/apps/web oven/bun:1.4 sh -c 'bun test'`).
- [ ] **Step 5: Commit** `feat(web): клавиатура у нескольких гостей, мышь у одного`.

### Task 6: Страница гостя, проверки и документация

**Files:**
- Modify: `apps/web/src/guest/GuestStream.tsx` (`RightsLabel`, `prevRights`, heartbeat), `apps/web/test/guestPage.test.tsx`
- Modify: `docs/superpowers/specs/2026-12-09-shared-keyboard-design.md` (раздел «Статус» в конце: что сделано, что ждёт релиза)

- [ ] **Step 1: Тесты:**
  - Гость с `mouse: true` → «У вас клавиатура и мышь — кликните по игре».
  - Гость только с `keyboard: true` → «У вас клавиатура — кликните по игре» и строка подсказки
    «Клавиатура общая: договоритесь, кто на каких клавишах — например, WASD и стрелки.»
  - Смена `keyboard` false→true показывает плашку прав снова (как сейчас при смене `mkControl`).
- [ ] **Step 2: Прогнать — падают.** `cd apps/web && bun test`
- [ ] **Step 3: Реализация.** Везде, где на стороне гостя было `mkControl` в смысле «есть ввод»
  (heartbeat `inputAgeMs`, `prevRights`), — `keyboard || mouse`.
- [ ] **Step 4: Полная проверка из корня:** `bun run check`, `bun run lint` (без новых предупреждений),
  тесты всех тронутых пакетов, Python-тест задачи 1 ещё раз.
- [ ] **Step 5: Commit** `feat(web): клавиатура на странице гостя; статус спеки`.

### Task 7: Без лимита гостей по ссылке

Добавлена по просьбе владельца 2026-12-09 посреди исполнения: «чтобы неограниченное количество
человек могло подключаться по одной и той же ссылке». Защита от подбора кода (`missLimiter`,
30 неверных кодов за 10 мин на IP) остаётся — она считает только неверные коды.

**Files:**
- Modify: `packages/rpc/src/share.ts` (удалить `MAX_GUESTS_ONLINE`, `MAX_GUEST_JOINS`)
- Modify: `apps/api/src/share/ShareRepo.ts` (удалить `capacityExceeded`, `onlineGuestsOf`, состояние
  `"full"` в `ShareInfo` и `JoinResult`; `totalGuestsOf` остаётся для имени «Гость N»; поправить
  докстринги `shareInfo`/`join`)
- Modify: `apps/web/src/routes/w.$code.tsx` (убрать `"full"` из состояний и текст «Все места заняты…»)
- Modify: `apps/web/src/components/session/SharePanel.tsx` (заголовок «Гости · {online}» без «из 8»)
- Modify: `docs/superpowers/specs/2026-12-08-session-share-design.md` (строка про лимиты: лимитов
  входа нет с 2026-12-09)
- Test: `apps/api/test/shareGuest.test.ts`, `apps/web/test/sharePanel.test.tsx`, `apps/web/test/guestPage.test.tsx`

- [ ] **Step 1: Тесты:**
  - api: заменить «9-й вход при 8 онлайн — 409 full» и «51-й вход — 409 full» одним тестом: 60 разных
    гостей подряд входят по одной ссылке, все `200`, у всех разные `guestId`, `GET /api/share/:code`
    для нового гостя — `state: "ok"`.
  - web: заголовок панели «Гости · 3» (без «из»); выгнанные по-прежнему не показываются.
  - web: из таблицы отказов страницы гостя убрать строку `full`; тест 409 оставить только для `kicked`.
- [ ] **Step 2: Прогнать — падают** (api-тест на 60 входов падает на 51-м).
- [ ] **Step 3: Реализация** по списку файлов; `grep -rn "MAX_GUEST\|capacityExceeded\|Все места" apps packages`
  после правки пуст.
- [ ] **Step 4: Проверка:** `apps/api` `bun test --env-file=../../.env`, `apps/web` и `packages/rpc` `bun test`,
  из корня `bun run check`, `bun run lint`.
- [ ] **Step 5: Commit** `feat(share): без лимита гостей по одной ссылке`.

## После плана (только с OK владельца)

Влить в main, rc-релиз (образ сессии + агент + сервер), свежий снимок Selectel, живая проверка
двумя браузерами на игре, которую назовёт владелец.
