# Фавиконка GC, мгновенный выход, живая сессия, экран загрузки по категориям — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** GC-фавиконка; «Выйти из игры» сразу возвращает на `/app`; новая игра во время
завершения прошлой ждёт и стартует сама; карточка сессии обновляется в реальном времени;
экран загрузки показывает этапы по категориям «Сервер / Установка игры / Запуск игры».

**Architecture:** Сервер: `SessionView` получает `stopRequested` и `installExpected`, новый
поток `session.watchActive` по уже существующему `SessionEvents`. Сайт: `activeSessionAtom`
становится атомом этого потока (keepAlive, сам переподписывается), выход и ожидание прошлой
сессии — на клиенте, экран загрузки строится из новой модели `loadingGroups`.

**Tech Stack:** Bun, Effect 4 (`effect/unstable/rpc`, Stream), React 19, `@effect/atom-react`,
TanStack Router, Tailwind 4, bun:test + Testing Library.

**Spec:** `docs/superpowers/specs/2026-12-07-session-live-design.md`

Рабочая папка: `/Users/dmitiigorshkov/.t3/worktrees/imt-cloud-gaming/session-live`, ветка
`feat/session-live`. Перед первым запуском тестов — `bun install`.

## Global Constraints

- Тексты интерфейса — по-русски, в духе существующих: «завершается…», «Завершаем прошлую
  сессию…», «Ждём свободный сервер», категории «Сервер», «Установка игры», «Запуск игры».
- Новая игра не стартует, пока прошлая сессия пользователя активна (антицель спеки: профиль
  Steam сначала сохраняется). Сервер не меняется: `session.start` по-прежнему возвращает
  существующую активную сессию.
- Витрина beeline (`apps/web/src/brands/beeline/public/`) и иконка десктоп-приложения не меняются.
- Миграций БД нет.
- Тесты web подменяют `../src/rpc` через `mock.module` глобально на весь прогон — при новых
  экспортах `rpc.ts` держать полную форму экспорта в заглушках (`apps/web/test/moduleStubs.ts`
  и места с `mock.module("../src/rpc"`). Фикстуры `SessionView` во всех тестах (`satisfies
  SessionView`) получают два новых поля.
- Проверка в конце каждой задачи: `bun run typecheck` и тесты затронутого пакета
  (`cd apps/api && bun test`, `cd apps/web && bun test`).

## Review Focus

1. Выход из игры, отмена ожидания и ошибка старта ведут именно на `/app`, а не на `homePath()`:
   в браузере `homePath()` = `/` (лендинг), игрок потерял бы библиотеку и карточку сессии.
2. Сокет `/rpc` оборвался и вернулся: живая карточка сама переподписывается и не остаётся
   навсегда в `Failure`; гость (`Unauthorized`) не переподписывается по кругу.
3. На ожидании прошлой сессии игрок жмёт «Отменить» или уходит со страницы — `session.start`
   не вызывается.
4. Пока сессия завершается, у её игры на странице игры кнопка «Играть» (а не «Вернуться в
   игру»), и нажатие ведёт в ожидание, а не в гаснущую сессию.
5. Установка, которую оркестратор запустил без `installExpected` (статус облака устарел):
   категория «Установка игры» появляется перед «Запуском», список не ломается и полоска не
   отъезжает назад.

---

### Task 1: Фавиконка GC

**Files:**
- Modify: `apps/web/scripts/brand-assets.tsx:57`
- Regenerate: `apps/web/src/assets/brand/favicon.svg`
- Test: `apps/web/test/branding.test.tsx:63-71`

**Interfaces:** нет.

- [ ] **Step 1: Переписать тест** `"favicon is the ring, the mark is the cube"` в
  `"favicon is the GC cube, the same as the mark"`: `expect(favicon).toBe(mark)`.
- [ ] **Step 2:** `cd apps/web && bun test test/branding.test.tsx` — FAIL (файлы разные).
- [ ] **Step 3:** в `brand-assets.tsx` `"favicon.svg": mark` (знак с `progress: 1`); поправить
  комментарий в шапке скрипта. Запустить `bun run brand-assets` в `apps/web`.
- [ ] **Step 4:** тот же тест — PASS. Проверить `git diff --stat`: изменились только
  `favicon.svg` (PNG и прочие SVG байт-в-байт те же; если нет — разобраться, не коммитить чужие
  изменения генератора).
- [ ] **Step 5: Commit** `feat(web): фавиконка — GC-куб`.

### Task 2: `SessionView.stopRequested` и `installExpected`

**Files:**
- Modify: `packages/rpc/src/session.ts` (схема `SessionView` + описание полей в её JSDoc;
  новый хелпер `isFinishing`)
- Modify: `apps/api/src/session/SessionRepo.ts` (`sessionWithGame` + `SessionWithGame`:
  `stopRequestedAt`; `toView`)
- Modify: все фикстуры `SessionView` в `apps/*/test` и `packages/*/test` (`rg "satisfies SessionView"`)
- Test: `apps/api/test/session.test.ts`, `packages/rpc/test/session.test.ts` (новый, для `isFinishing`)

**Interfaces:**
- Produces: `SessionView.stopRequested: boolean` — у сессии есть `stop_requested_at`
  (остановку попросили, состояние может быть ещё `playing`).
- Produces: `SessionView.installExpected: boolean` — только при `state === "queued"`,
  `installJobId === null` и статусе облака игры не `Ready` (`CloudRepo.cloudStatuses([appId])`
  + `cloudStatusOf`); иначе `false` (лишнего запроса вне `queued` не делать). Своя игра всегда
  `Ready` → `false`.
- Produces: `isFinishing(view: SessionView): boolean` в `@cg/rpc` — `view.stopRequested ||
  view.state === "stopping"`.

- [ ] **Step 1: Тесты в `session.test.ts`** (рядом с `"stop writes stopRequestedAt…"` и
  `"view carries stage, install stage…"`):
  - `"view reports stopRequested after session.stop while still playing"`: сессия `playing`,
    `session.stop` → `session.active` даёт `stopRequested: true`, `state: "playing"`; до стопа
    `stopRequested: false`.
  - `packages/rpc/test/session.test.ts`: `"isFinishing is true for stopRequested or stopping"` —
    `playing`+`stopRequested:false` → `false`, `playing`+`stopRequested:true` → `true`,
    `stopping` → `true`.
  - `"installExpected is true while queued for a game that is installed nowhere"`: `queued`,
    игры нет в `gamestore_apps` → `true`; после вставки строки `gamestore_apps` для этой игры →
    `false`; та же сессия в `starting` → `false`; `queued` с `installJobId` → `false`.
- [ ] **Step 2:** `cd apps/api && bun test test/session.test.ts` — FAIL (полей нет).
- [ ] **Step 3:** схема, `isFinishing`, `stopRequestedAt` в выборке, оба поля в `toView`;
  обновить фикстуры.
- [ ] **Step 4:** `bun run typecheck` в корне и `cd apps/api && bun test` — PASS.
- [ ] **Step 5: Commit** `feat(api): SessionView.stopRequested и installExpected`.

### Task 3: Поток `session.watchActive`

**Files:**
- Modify: `packages/rpc/src/session.ts` (`SessionRpcs` + строка в JSDoc группы)
- Modify: `apps/api/src/session/rpc.ts` (функция `watchActive` рядом с `watch`, хендлер)
- Modify: `apps/api/src/session/SessionRepo.ts` (`isOwnSession`)
- Test: `apps/api/test/session.test.ts`

**Interfaces:**
- Consumes: `SessionEvents.subscribe`, `SessionRepo.activeView`, `sameView`.
- Produces: `Rpc.make("session.watchActive", { success: Schema.NullOr(SessionView), stream: true })`
  (без payload и без своей ошибки; `AuthMiddleware` — общий для группы).
- Produces: `SessionRepo.isOwnSession(userId: string, sessionId: string): Effect<boolean, never, Db>`
  (`isSessionId` — иначе `false` без запроса).

Поведение: подписка на `SessionEvents` до первого чтения; сразу текущее `activeView` (или
`null`); дальше перечит по уведомлению с id своей сессии (`isOwnSession`) и по таймеру
`watchRefresh` (5 с); одинаковые подряд не повторяются (`null` равен `null`, представления —
через `sameView`); поток не завершается.

- [ ] **Step 1: Тесты** (по образцу `"watch emits current view then each change"`):
  - `"watchActive emits null, the session after start, and null after it ends"`.
  - `"watchActive ignores another user's sessions"`: старт сессии другого пользователя не даёт
    нового элемента (сравнить собранные элементы после короткого ожидания — как в существующих
    тестах потока).
- [ ] **Step 2:** `bun test test/session.test.ts` — FAIL.
- [ ] **Step 3:** реализация.
- [ ] **Step 4:** `bun run typecheck`, `cd apps/api && bun test` — PASS.
- [ ] **Step 5: Commit** `feat(api): поток session.watchActive`.

### Task 4: Живая карточка сессии на сайте

**Files:**
- Modify: `apps/web/src/rpc.ts:73-79` (`activeSessionAtom`)
- Modify: `apps/web/src/components/QueueWatcher.tsx:136-140` (убрать `refreshActive`)
- Modify: `apps/web/src/components/app/MyGamesPage.tsx:131,306` (убрать `reloadActive`)
- Modify: заглушки `../src/rpc` в тестах
- Test: `apps/web/test/myGamesPage.test.tsx`, `apps/web/test/queueWatcher.test.tsx`

**Interfaces:**
- Consumes: `session.watchActive` (задача 3).
- Produces: `activeSessionAtom` — тот же тип значения (`AsyncResult<SessionView | null, …>`),
  но атом потока: `Api.runtime.atom(Stream.unwrap(Api.use(client =>
  Effect.succeed(client("session.watchActive", undefined)))))`, keepAlive; при ошибке, кроме
  `Unauthorized`, поток повторяется через 3 с (`Stream.retry` с `Schedule.spaced` и условием по
  `_tag`). Ключ реактивности `session` у `session.start` остаётся для `accountPlanAtom`.

- [ ] **Step 1: Тест** в `myGamesPage.test.tsx`: `"session card appears when the active stream
  emits a session started elsewhere"` — заглушка атома отдаёт `null`, затем сессию; карточка
  «Сессия» с кнопкой «Вернуться в игру» появляется без перезагрузки и без нажатий.
- [ ] **Step 2:** `cd apps/web && bun test test/myGamesPage.test.tsx` — FAIL.
- [ ] **Step 3:** реализация; убрать ручные перезапросы активной сессии.
- [ ] **Step 4:** `bun run typecheck`, `cd apps/web && bun test` — PASS.
- [ ] **Step 5: Commit** `feat(web): карточка сессии обновляется по потоку`.

### Task 5: Мгновенный выход и «завершается…»

**Files:**
- Modify: `apps/web/src/routes/session.$id.tsx:146-156` (`onExit`)
- Modify: `apps/web/src/components/app/ActiveSessionPanel.tsx`
- Modify: `apps/web/src/lib/cardAction.ts:47-60`
- Modify: `apps/web/src/components/SessionStatus.tsx:84-91` (`stopping` + `LibraryButton`)
- Test: `apps/web/test/session.test.tsx`, `apps/web/test/appPanels.test.tsx`,
  `apps/web/test/cardAction.test.ts`

**Interfaces:**
- Consumes: `isFinishing`, `SessionView.stopRequested` (задача 2).

Поведение:
- `onExit`: сразу `navigate({ to: "/app" })`, `session.stop` отправляется, не дожидаясь
  ответа; ошибка `Unauthorized` — как сейчас (`/`), прочая ошибка — тот же тост, но игрок уже
  в библиотеке. Тот же `onExit` у «Отменить» на экране загрузки.
- `ActiveSessionPanel` при `isFinishing(session)`: подпись `завершается…` со спиннером
  (`Loader2` + `animate-spin`), без кнопки «Вернуться»/«Вернуться в игру» — и в полной, и в
  `compact`.
- `cardAction`: `resume`/`blocked` только если активная сессия не `isFinishing`; иначе — как
  без активной сессии (`play`).
- `SessionStatus` в `stopping`: под «Сохраняем прогресс…» кнопка `LibraryButton`.

- [ ] **Step 1: Тесты:**
  - `session.test.tsx`: `"exit navigates to the library at once and still sends session.stop"`
    — после «Выйти из игры» маршрут `/app` без ожидания промиса стопа, мок стопа вызван с
    `{ sessionId }`.
  - `appPanels.test.tsx`: `"finishing session shows завершается… and no resume button"` (оба
    варианта: `stopRequested: true` при `playing`, и `state: "stopping"`; полная и `compact`).
  - `cardAction.test.ts`: `"a finishing active session does not block or resume"` — у той же и
    у другой игры `kind: "play"`.
  - `session.test.tsx` (или тест `SessionStatus`): у `stopping` есть кнопка в библиотеку.
- [ ] **Step 2:** `cd apps/web && bun test` по этим файлам — FAIL.
- [ ] **Step 3:** реализация.
- [ ] **Step 4:** `bun run typecheck`, `cd apps/web && bun test` — PASS.
- [ ] **Step 5: Commit** `feat(web): выход из игры сразу возвращает в библиотеку`.

### Task 6: Экран загрузки по категориям

**Files:**
- Modify: `apps/web/src/lib/loadingSteps.ts` (заменить `plan`/`loadingSteps` на модель групп;
  `loadingProgress` — по группам; `launchSteps`, `installSteps`, `ownLaunchSteps`, нормы,
  `loadingTotal`, `revealDue`, `showsLoading`, `stageOverdue` не меняются)
- Modify: `apps/web/src/components/LoadingScreen.tsx` (список групп вместо `<ol>` строк; проп
  `waitingPrevious`)
- Test: `apps/web/test/loadingScreen.test.tsx` (тесты `loadingSteps` переписать на
  `loadingGroups`, остальные — сохранить)

**Interfaces:**
- Consumes: `SessionView.installExpected` (задача 2).
- Produces:
  ```ts
  export type LoadingGroupKey = "server" | "install" | "launch";
  export type LoadingGroup = {
    readonly key: LoadingGroupKey;
    readonly label: string;             // «Сервер» | «Установка игры» | «Запуск игры»
    readonly status: StepStatus;        // done | now | next
    readonly steps: ReadonlyArray<LoadingStep>; // подэтапы с теми же подписями/временем, что сейчас
  };
  export function loadingGroups(
    view: SessionView,
    nowServerMs?: number,
    options?: { readonly waitingPrevious?: boolean },
  ): ReadonlyArray<LoadingGroup>;
  export function loadingProgress(
    view: SessionView, msInStage: number, nowServerMs?: number,
    options?: { readonly waitingPrevious?: boolean },
  ): number;
  ```
  `LoadingScreen` получает необязательный `waitingPrevious?: boolean` и передаёт его в обе функции.

Состав групп (решения спеки п. 5):
- «Сервер» — всегда. Подэтапы: при `waitingPrevious` первым «Завершаем прошлую сессию…»
  (`now`), затем строка очереди (`queueLine` / «Ждём свободный сервер», как сейчас). Группа
  `done`, как только `state !== "queued"` или `hadInstall`.
- «Установка игры» — если `hadInstall || installExpected || state === "installing"`. Подэтапы
  `installSteps` (скачивание с процентом, время этапов — как сейчас). До установки — `next`,
  в `installing` — `now`, после — `done`.
- «Запуск игры» — всегда. Подэтапы `launchSteps` / `ownLaunchSteps`; при `hadInstall` первым
  подэтапом «Ждём свободный сервер» (`now`, пока `queued` после установки; иначе `done`).
- Полоска: «Сервер» `[0, 0.1]` (внутри очереди стоит в начале, как сейчас), «Установка игры»
  `[0.1, 0.55]` если есть, «Запуск игры» — остаток до 1; внутри группы подэтапы поровну,
  `STAGE_CAP` и доли по времени/проценту — как сейчас.
- Подэтапы в `loadingGroups` возвращаются у всех групп (свёрнутость — дело экрана).

Экран: у группы `now` — значок-спиннер, подпись группы жирным, метка «сейчас» и раскрытый список
подэтапов (`StepDot` как сейчас); у `done` — галочка, свёрнуто; у `next` — пустой кружок, `›`,
свёрнуто. Ключи React по `key` группы и подписи подэтапа без процента (как сейчас).
`aria-current="step"` — у текущего подэтапа.

- [ ] **Step 1: Тесты `loadingGroups`/экрана:**
  - `"queued without install: Сервер now, Запуск игры next"` — две группы, подэтапы запуска
    `next`.
  - `"queued with installExpected shows all three categories from the start"` — ключи
    `["server","install","launch"]`, статусы `now/next/next`.
  - `"installing: Сервер done, Установка игры now with the percent"` — подэтап
    `"Скачиваем игру · 42 %"` `now`.
  - `"after install: Запуск игры starts with Ждём свободный сервер"` — `queued` + `hadInstall`:
    группы `done/done/now`, первый подэтап запуска `now`; в `starting` он `done`.
  - `"waitingPrevious puts Завершаем прошлую сессию… first in Сервер"`.
  - `"install the server did not predict still appears before Запуск игры"` — `installing` при
    `installExpected: false`.
  - экран: у `now`-группы видны подэтапы, у `next`/`done` — нет (`queryByText` подписи
    подэтапа другой группы = null); у текущей группы метка «сейчас».
  - сохранить тесты полоски: `"progress never reaches the next stage before it starts"` и
    `"one bar across install and launch: it does not slide back after install"` (с новыми
    границами), плюс `"bar does not slide back when installExpected was false and install
    started"`.
  - тесты таймеров (`"steps show done durations…"`) — через подэтапы групп.
- [ ] **Step 2:** `cd apps/web && bun test test/loadingScreen.test.tsx` — FAIL.
- [ ] **Step 3:** модель групп и экран.
- [ ] **Step 4:** `bun run typecheck`, `cd apps/web && bun test` — PASS.
- [ ] **Step 5: Commit** `feat(web): экран загрузки по категориям`.

### Task 7: Новая игра во время завершения прошлой

**Files:**
- Create: `apps/web/src/routes/launch.$appId.tsx` (маршрут `/launch/$appId`, рядом с
  `/session/$id`, без `AppLayout`)
- Modify: `apps/web/src/main.tsx` (регистрация маршрута)
- Modify: `apps/web/src/lib/usePlaySession.ts` (`onPlay`)
- Test: `apps/web/test/launchWait.test.tsx` (новый)

**Interfaces:**
- Consumes: `activeSessionAtom` (задача 4), `isFinishing` (задача 2), `LoadingScreen` с
  `waitingPrevious` (задача 6), `gameAtom(appId)` (название и `cloud` игры),
  `startSessionAtom`/`startSessionArgs`, `reportStartError`.
- Produces: `pendingLaunchView(game: { appId: number; name: string; cloud: CloudStatus }): SessionView`
  — экспорт из `launch.$appId.tsx` (или `@/lib/pendingLaunch.ts`): синтетическое
  представление `queued` без очереди, `installExpected = cloud._tag !== "Ready"`, остальные поля
  нейтральные; используется только для отрисовки `LoadingScreen`.

Поведение:
- `usePlaySession.onPlay(appId)`: активная сессия `isFinishing` → `navigate({ to:
  "/launch/$appId" })`, без `session.start`. Иначе — как сейчас.
- Страница `/launch/$appId`: пока активная сессия есть и `isFinishing` — `LoadingScreen` с
  `pendingLaunchView` и `waitingPrevious`; «Отменить» → `/app` без `session.start`
  (подтверждение диалога — как у `CancelButton`, текст «Отменить запуск игры?» подходит).
  Как только активная сессия `null` или не `isFinishing` — один раз `session.start(appId)`;
  успех → `navigate({ to: "/session/$id", replace: true })`; ошибка → `reportStartError` и
  `/app`. Нет активной сессии уже при входе — сразу то же. Ушёл со страницы — ничего не
  вызывается (эффект отписан, повторного вызова нет).
- Гость (`Unauthorized`) — `/` (как `onExit` сейчас).

- [ ] **Step 1: Тесты `launchWait.test.tsx`** (заглушки `../src/rpc` по образцу
  `myGamesPage.test.tsx`):
  - `"waits while the previous session is finishing, then starts and opens the new session"` —
    атом отдаёт `stopping`, `session.start` не вызван, виден «Завершаем прошлую сессию…»; атом
    отдаёт `null` → `start` вызван ровно один раз с `appId`, переход на `/session/<id>`.
  - `"cancel leaves without starting"`.
  - `"play on a finishing session goes to the launch wait"` (в тесте `usePlaySession` /
    `gamePage.test.tsx`: кнопка «Играть» при `stopRequested: true` ведёт на `/launch/<appId>`).
- [ ] **Step 2:** `cd apps/web && bun test test/launchWait.test.tsx` — FAIL.
- [ ] **Step 3:** реализация.
- [ ] **Step 4:** `bun run typecheck`, `bun run lint` (если есть в корне), `cd apps/web && bun test`,
  `cd apps/api && bun test` — PASS.
- [ ] **Step 5: Commit** `feat(web): новая игра ждёт завершения прошлой и стартует сама`.

### Task 8: Проверка в браузере

- [ ] Поднять dev-стек по `README`/скиллу `run` проекта; войти засеянным пользователем (рецепт
  в памяти проекта: сессия в БД + подписанная cookie). Проверить: фавиконка на вкладке —
  GC-куб; запись `session` в `queued` → экран загрузки с категориями; ручной `UPDATE sessions
  SET stop_requested_at=now()` → карточка справа без перезагрузки показывает «завершается…»;
  `UPDATE … state='ended'` → карточка исчезает.
- [ ] Отметить в спеке статус «реализовано» и отступления, если были. Commit
  `docs: спека session-live — реализовано`.
