# Фильтр по магазину и панель Epic на «Моих играх»: план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Цель.** На `/app` появляется переключатель «Все · Steam · Epic Games».
Панель Epic Games получает ник, счётчики и кнопку «Обновить библиотеку».

**Архитектура.** Меняется только веб:
- `store` становится полем `Filters` и живёт в URL, как остальные фильтры;
- `FilterBar` рисует сегментный переключатель;
- `EpicPanel` выносится в свой файл и устроен по образцу `SteamPanel`.

Сервер, RPC и БД не меняются.

**Стек:** React, TanStack Router, `@effect/atom-react`, `bun test` с Testing Library.

**Спека:** `docs/superpowers/specs/2026-12-09-store-filter-epic-panel-design.md`

## Общие ограничения

- Значения `store`: `"all" | "steam" | "epic"`, по умолчанию `"all"`. В URL
  это `?store=steam|epic`. Значение по умолчанию в URL не пишется,
  неизвестное читается как `"all"`.
- Магазин определяется так: `isEgsAppId(appId)` — Epic, иначе Steam
  (`@cg/rpc`).
- Подписи переключателя: «Все», «Steam», «Epic Games». Подписи счётчиков:
  «игр», «готовы», «синхр.». Подпись кнопки: «Обновить библиотеку». Если
  синхронизации ещё не было, в «синхр.» стоит «—».
- Переключатель виден, только если в библиотеке есть хотя бы одна игра EGS
  или `store !== "all"`.
- Ошибки `epic.refresh` показываются тостом с теми же текстами, что на
  `/profile` (`reportEpicFailure`).
- Сервер, `packages/*` и миграции не трогаются.
- Тесты: `cd apps/web && bun test <файл>`. Перед коммитом каждой задачи
  запустить `bun run lint` и `bunx tsc --noEmit -p .` в `apps/web`, если в
  пакете есть такой скрипт или tsconfig.

## На что смотреть при проверке

1. Ссылка `/app?store=epic` у игрока без игр EGS: переключатель виден, и
   «Все» сбрасывает фильтр. Тест в задаче 2.
2. `store=steam` вместе с чипом статуса: в выдаче пересечение, раздел
   «Нужно переподключить Epic» скрыт. Тест в задаче 1.
3. Во время синхронизации Epic (`syncing`) кнопка «Обновить библиотеку»
   выключена, чтобы нельзя было запустить вторую синхронизацию. Тест в
   задаче 3.
4. `syncedAt: null` показывается как «—», а не «Invalid Date». Тест в
   задаче 3.
5. «Сбросить» в строке чипов снимает и `store`, а поиск сохраняет. Тест в
   задаче 2.

---

### Задача 1: `store` в фильтрах и `epicCounts`

**Файлы:**
- Изменить: `apps/web/src/lib/libraryFilters.ts`: тип `Filters`,
  `DEFAULT_FILTERS`, `parseSearch`, `toSearch`, `activeFilterCount`,
  `matchesFilters`, новая `epicCounts` рядом с `steamCounts`.
- Изменить: `apps/web/src/routes/app.tsx`: в ключи `AppIndexSearch`
  добавить `"store"`.
- Изменить: `apps/web/src/components/app/FilterBar.tsx`: `filtersEqual`
  сравнивает и `store`.
- Тест: `apps/web/test/libraryFilters.test.ts`.

**Интерфейсы:**
- Даёт задачам 2 и 3:
  - `export type StoreFilter = "all" | "steam" | "epic"`;
  - `Filters.store: StoreFilter`;
  - `export function epicCounts(entries: ReadonlyArray<LibraryEntry>): { total: number; ready: number }`.
- Принимает те же записи, что `steamCounts`, то есть до `libraryGames`.
  Считает только `isEgsAppId`. `ready` — это `cloud._tag === "Ready"`.

- [ ] **Шаг 1: тесты.** Добавить в `libraryFilters.test.ts`. Хелпер
  `entry()` уже есть, appId EGS брать вида `1_800_000_001`.
  - Round-trip полностью настроенных фильтров включает `store: "epic"`.
    `toSearch({...DEFAULT_FILTERS, store: "steam"})` даёт
    `{ store: "steam" }`.
  - `parseSearch({ store: "origin" }).store` даёт `"all"`, а
    `toSearch(DEFAULT_FILTERS)` по-прежнему `{}`.
  - `activeFilterCount({...DEFAULT_FILTERS, store: "epic"})` даёт `1`.
  - `applyFilters` с `store: "epic"` оставляет только записи EGS, с
    `store: "steam"` — только не-EGS.
  - Пример из пункта 2 выше. Записи: Steam Ready, Steam Missing, EGS
    Ready, при `ctx.epic = { state: "relink" }` (форму взять из
    существующих тестов раздела `epicRelink`). Фильтр
    `{store: "steam", status: "ready"}` даёт один раздел `ready` с одной
    Steam-игрой. Раздела `epicRelink` нет.
  - `epicCounts([steamReady, egsReady, egsMissing])` даёт
    `{ total: 2, ready: 1 }`.
- [ ] **Шаг 2.** `cd apps/web && bun test test/libraryFilters.test.ts`.
  Ожидается FAIL: нет `epicCounts` или поля `store`.
- [ ] **Шаг 3: реализация** по интерфейсам выше. В `matchesFilters`
  проверка магазина идёт первой. Дописать `store` в `filtersEqual` и
  `AppIndexSearch`.
- [ ] **Шаг 4.** Тест из шага 2 проходит. Полный `bun test` в `apps/web`
  тоже зелёный: существующие тесты, сравнивающие `Filters` через `toEqual`,
  могут потребовать `store: "all"` в ожидании.
- [ ] **Шаг 5: коммит.** `feat(web): фильтр store (steam/epic) в фильтрах библиотеки`.

### Задача 2: переключатель магазина в `FilterBar`

**Файлы:**
- Изменить: `apps/web/src/components/app/FilterBar.tsx`: новый проп и
  сегмент в строке чипов.
- Изменить: `apps/web/src/components/app/MyGamesPage.tsx`: передать проп.
- Тесты: `apps/web/test/filterBar.test.tsx`,
  `apps/web/test/myGamesPage.test.tsx`.

**Интерфейсы:**
- Берёт из задачи 1 `Filters.store` и `StoreFilter`.
- Даёт `FilterBar` новый обязательный проп `hasEpicGames: boolean`.
  Переключатель виден при `hasEpicGames || filters.store !== "all"`.
- В `MyGamesPage` значение пропа такое:
  `hasEpicGames={entries.some((e) => isEgsAppId(e.appId))}`, где
  `entries` — уже существующий результат `libraryGames(allEntries)`.

- [ ] **Шаг 1: тесты в `filterBar.test.tsx`.** В `renderBar` добавить
  `hasEpicGames` в overrides, по умолчанию `false`.
  - При `hasEpicGames: false` и умолчаниях кнопок с именами «Steam» и
    «Epic Games» нет (`queryByRole("button", {name: "Epic Games"})` даёт
    `null`).
  - При `hasEpicGames: true` клик по «Epic Games» вызывает `onChange` с
    `{...DEFAULT_FILTERS, store: "epic"}`. У «Все» стоит
    `aria-pressed="true"`.
  - Пункт 1 из «На что смотреть»: при `hasEpicGames: false` и
    `filters.store: "epic"` переключатель виден, и клик по «Все» вызывает
    `onChange` с `store: "all"`.
  - Пункт 5: при `filters = {...DEFAULT_FILTERS, store: "steam", q: "port"}`
    есть кнопка «Сбросить», и её клик вызывает `onChange` с
    `{...DEFAULT_FILTERS, q: "port"}`.
- [ ] **Шаг 2: тест в `myGamesPage.test.tsx`.** Библиотека из одной
  Steam-игры и одной EGS-игры (`appId: 1_800_000_001`). Рендер
  `/app?store=epic`: в сетке видно название EGS-игры, Steam-игры нет.
- [ ] **Шаг 3.** `bun test test/filterBar.test.tsx test/myGamesPage.test.tsx`.
  Ожидается FAIL.
- [ ] **Шаг 4: реализация.** Сегмент стоит первым элементом строки чипов,
  перед `STATUS_CHIPS`: три `<button type="button" aria-pressed>` в общей
  обёртке-«пилюле» с `role="group"` и `aria-label="Магазин"`. Стили взять
  из `chipClassName` и `chipActiveClassName`. Клик ставит `store`.
  Повторный клик по активной кнопке ничего не меняет.
- [ ] **Шаг 5.** Тесты из шага 3 проходят, полный `bun test` зелёный.
- [ ] **Шаг 6: коммит.** `feat(web): переключатель «Все · Steam · Epic Games» на «Моих играх»`.

### Задача 3: панель Epic как у Steam

**Файлы:**
- Создать: `apps/web/src/lib/epicErrors.ts`. Сюда переезжают
  `epicErrorMessage` и экспорт `reportEpicFailure` из
  `src/routes/profile.tsx`. Профиль импортирует их отсюда.
- Изменить: `apps/web/test/profile.test.tsx`: импорт `reportEpicFailure`
  из нового модуля.
- Создать: `apps/web/src/components/app/EpicPanel.tsx`. Текущий
  `EpicPanel` из `MyGamesPage.tsx` переезжает сюда и расширяется.
- Изменить: `apps/web/src/components/app/MyGamesPage.tsx`: импорт
  `EpicPanel`, передача записей.
- Тест: `apps/web/test/myGamesPage.test.tsx`, блок
  `describe("панель Epic Games на MyGamesPage")`.

**Интерфейсы:**
- Берёт из задачи 1 `epicCounts`.
- Сигнатура компонента:
  `EpicPanel({ status, syncing, entries }: { status: EpicStatus; syncing: boolean; entries: ReadonlyArray<LibraryEntry> })`.
  В `entries` передаются `allEntries` из `MyGamesPage`.
- Внутри `useAtomSet(refreshEpicAtom, { mode: "promiseExit" })`,
  вызывается с `refreshEpicArgs` из `@/rpc`. Локальное состояние
  `refreshing`. Результат уходит в
  `reportEpicFailure(exit, "Не удалось обновить библиотеку Epic")`.
  Атомы обновятся сами через `reactivityKeys`.
- Выключено, не привязан, relink: поведение и вёрстка как сейчас.
  Существующие тесты блока не должны меняться.
- Привязан, под заголовком:
  - строка: кружок с первой буквой `displayName` и сам `displayName`;
  - `grid grid-cols-3` из трёх `<Stat>`: «игр», «готовы», «синхр.»
    (`formatRelativeDate(syncedAt, new Date())` или «—»);
  - outline-`Button` во всю ширину «Обновить библиотеку»,
    `disabled={refreshing || syncing}`.

- [ ] **Шаг 1: тесты.** В мок `../src/rpc` в `myGamesPage.test.tsx`
  добавить `refreshEpicAtom = Atom.fn((_arg: unknown) => { refreshEpicCalls += 1; return Effect.succeed({ enabled: true, account: null }); })`
  и `refreshEpicArgs`. Сами тесты:
  - Привязан (`displayName: "EpicHero"`, `state: "ok"`,
    `syncedAt: "2026-12-09T08:41:52.000Z"`, `syncing: false`). Библиотека:
    две игры EGS (одна Ready) и одна Steam-игра. В панели (скоуп — секция
    с заголовком «Epic Games») видны «EpicHero», «2» с подписью «игр» и
    «1» с подписью «готовы».
  - Клик «Обновить библиотеку» увеличивает `refreshEpicCalls` до 1.
  - Пункт 4: при `syncedAt: null` в «синхр.» стоит «—».
  - Пункт 3: при `library.epic.syncing === true` кнопка
    «Обновить библиотеку» в панели Epic выключена (`disabled`).
  - Не привязан: кнопки «Обновить библиотеку» в панели Epic нет.
- [ ] **Шаг 2.** `bun test test/myGamesPage.test.tsx`. Ожидается FAIL.
- [ ] **Шаг 3: реализация.** Сначала перенести `reportEpicFailure` и
  прогнать `bun test test/profile.test.tsx`. Затем `EpicPanel.tsx` по
  интерфейсу выше. Комментарий-шапку файла написать в стиле
  `SteamPanel.tsx`.
- [ ] **Шаг 4.** Полный `bun test`, `bun run lint`, typecheck в
  `apps/web` зелёные.
- [ ] **Шаг 5: коммит.** `feat(web): панель Epic Games — ник, счётчики и «Обновить библиотеку»`.
