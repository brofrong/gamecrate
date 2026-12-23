# План: сцена запущенной игры на «Моих играх»

> **For agentic workers:** исполняется в текущей сессии (superpowers:executing-plans), владелец дал
> добро на всю работу 2026-12-23. Шаги отмечаются галочками.

**Goal:** убрать правую колонку `/app` и показать запущенную игру сценой, которая при прокрутке и в
других разделах сжимается в полосу.

**Architecture:** чистая модель карточки сессии живёт в `features/session`, чистая геометрия и
компонент сцены — в `features/library/stage`. Сцену рендерит `AppLayout` один раз на все разделы
между слотом шапки страницы и `Outlet`, поэтому при переходах она не пересоздаётся.

**Tech Stack:** React 19, Tailwind 4, Effect atoms, TanStack Router, `bun test` + happy-dom.

**Spec:** `docs/superpowers/specs/2026-12-23-my-games-stage-design.md`

## Global Constraints

- Только `apps/web`; без новых зависимостей; без `any` и `@ts-ignore`.
- Комментарии по-русски и только про неочевидное «почему».
- Импорты фич — по `src/features/README.md` (`test/features/importRules.test.ts`).
- Размеры: сцена 372 px, без игры 230 px, полоса 76 px; телефон (уже 700 px) 260/190/60 px.
- `prefers-reduced-motion`: переходы мгновенные.
- Цвета витрины — через переменные; Билайн — `[data-brand="beeline"]`.

## Review Focus

1. Возврат из игры: значение `activeSessionAtom` получено давно — таймер обязан учесть это время.
2. Часы компьютера расходятся с сервером — отсчёты берут поправку `timing.serverNow`.
3. `playing`, когда окна игры ещё нет, — это «Запускается», а не «Игра запущена».
4. Фильтр сузил список до одной игры при свёрнутой сцене — сцена остаётся полосой.
5. Широкой картинки нет (новая игра, EGS) — запасная картинка, затем градиент.

## Задачи

### Task 1: модель карточки сессии

**Files:** create `src/shared/lib/receivedAt.ts`, `src/features/session/sessionCard.ts`,
`src/features/session/useSessionCard.ts`, `src/features/session/stopSession.ts`; modify
`loadingSteps.ts`, `queueText.ts`, `rpc.ts`, `index.ts`, `LoadingScreen.tsx`,
`routes/session.$id.tsx`. Test: `test/features/session/sessionCard.test.ts`.

**Produces:**
- `markReceived(value: object, at?: number): void`, `receivedAt(value: object): number`
- `waitLeft(view, nowServerMs, sample?): string | null` — «≈ 2 мин», «почти готово», «больше часа»
- `queueParts(queue, now): { place: string; eta: string | null }`
- `type SessionCard = { tone: "live" | "busy" | "alert" | "muted"; label: string; value: string | null; hint: string | null; fill: number | null; open: string | null; stop: string | null }`
- `sessionCard(view, clock: { nowServerMs; receivedServerMs; sample? }): SessionCard`
- `useSessionCard(view: SessionView | null): SessionCard | null` — тик раз в секунду
- `useStopSession(): { stopping: boolean; stop: (sessionId: string) => void }`

- [ ] Тесты: каждая строка таблицы спеки, лимит только за 10 минут, `playing` до окна игры, таймер
  с давно полученным значением → падают → реализация → проходят → коммит.

### Task 2: геометрия сцены

**Files:** create `src/features/library/stage/stageGeometry.ts`; test
`test/features/library/stage/stageGeometry.test.ts`.

**Produces:** `stageSizes(width)`, `stageGeometry({ width, labelWidth, natural, pin, idle, strip, shown }): { slot; height; shift; progress; items }`.

- [ ] Тесты: без прокрутки 372; за прокруткой высота убывает ровно на сдвиг и не ниже 76; без игры
  не сжимается, а уезжает; полоса в другом разделе 76; кнопки не выходят за ширину на 360, 768,
  1124 → реализация → коммит.

### Task 3: сцена и оболочка

**Files:** create `src/features/library/stage/{GameStage,StageArt,useStageMotion}.tsx`,
`src/features/library/game/useGameAction.tsx`; modify `GamePage.tsx`, `shared/shell/AppShell.tsx`
(`HeaderSlot`, `stage`; минус `AsideSlot`, `wide`), `routes/app.tsx`, `styles.css`,
`library/index.ts`. Tests: `test/features/library/stage/gameStage.test.tsx`, `appShell.test.tsx`,
`gamePage.test.tsx`.

- [ ] Тесты: вернуться/открыть/ответить ведут в `/session/$id`; «Завершить» шлёт `session.stop`
  только со второго нажатия; завершается — без кнопок; полоса есть в `/app/trending` и
  `/app/time`; без сессии «Играть» на `/app` с вопросом о риске, в других разделах сцены нет;
  смена картинки при ошибке → реализация → коммит.

### Task 4: шапка, фильтры, плитки, «Из ящика»

**Files:** create `src/features/library/AccountButtons.tsx`, `src/features/plans/PlanButton.tsx`;
modify `MyGamesPage.tsx`, `FilterBar.tsx`, `FilterSheet.tsx`, `libraryFilters.ts`, `GameTile.tsx`,
`SteamPanel.tsx`, `EpicPanel.tsx`, `Rail.tsx`, `BottomTabs.tsx`; delete `ActiveSessionPanel.tsx`,
`InstallsPanel.tsx`, `SummaryStrip.tsx`, `ComingSoonPanel.tsx`, `TimePanel.tsx` и их тесты.

- [ ] Тесты: кнопки Steam и Epic во всех состояниях, карточки по клику, тариф и безлимит, магазин
  в «Фильтрах» и шторке, счётчик и «Сбросить», подпись «Запущена» на плитке, нет «Из ящика» в
  меню, страница `/app/crate` открывается → реализация → коммит.

### Task 5: проверка в браузере

- [ ] Собрать страницу с подставными данными, снять 1280, 1440, 768, 390 px, обе витрины, все
  состояния, свёрнуто/наполовину/развёрнуто; измерить, что прокрутка не двигает список.
- [ ] `bun run check`, `bun run lint`, `bun run fmt:check`, тесты web; ревью ветки; правки; README фич.
