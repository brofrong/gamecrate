# Ачивки, первый заход: Implementation Plan

> **For agentic workers:** исполняется в текущей сессии (superpowers:executing-plans), рисунки
> (Task 7) — параллельными агентами. Владелец одобрил дизайн и переход к коду 2026-12-23.
> Шаги отмечаются галочками.

**Goal:** раздел «Ачивки» с 114 ачивками, которые сервер выдаёт сам, и своим рисунком у каждой.

**Architecture:** `apps/api/src/achievements/` раз в минуту собирает факты игрока из базы и Steam,
прогоняет их через чистые правила каталога и записывает новое. Сайт получает список, поток «сколько
нераспечатанных» и открывает ачивку по id. Рисунки — SVG-строки в отдельном чанке сайта, ключ — id.

**Tech Stack:** Effect 4, drizzle, effect/rpc, React 19, Tailwind 4, `bun test`.

**Spec:** `docs/superpowers/specs/2026-12-23-achievements-design.md` (правила и тексты — оттуда
дословно), `docs/superpowers/specs/2026-12-23-achievements-art.md` (сюжеты).

## Global Constraints

- Правила `CLAUDE.md`: границы пакетов, без `any`, комментарии по-русски и только «почему»,
  миграции только через `bunx drizzle-kit generate`, без новых зависимостей.
- Агенты и оркестратор не меняются. Ничего не пушим и не выкладываем без слова владельца.
- id ачивок не меняются. Закрытая секретная не уходит на сайт с id, названием или условием.
- Полученное не отзывается. До момента старта ничего не засчитывается, кроме `steam-link`,
  `epic-link`, `librarian`, `tuner`, `season-ticket`.
- В текстах ачивок нет слова GameCrate. Плашка в игре без звука, названия и фокуса.
- Часовой пояс по умолчанию — `Europe/Moscow`, неделя с понедельника.

## Review Focus

1. Игрок сидит в поясе с переводом часов или восточнее Москвы: день и час считаются по его часам,
   а кривое имя пояса от клиента не роняет проход (Москва).
2. api лежал час: проход догоняет тех, кто за это время доиграл (Task 5).
3. Старая вкладка получает id, которого не знает: показывает запасной значок, а не падает (Task 6).
4. Два прохода одновременно по одному игроку: одна запись, одна плашка (Task 5).
5. Секретная получена, но не открыта: сайт знает id, но не название (Task 5).

## Решения, которых нет в спеке

- `achievementIds` — список в `@cg/rpc/literals`; каталог api и рисунки сайта объявлены как
  `Record<AchievementId, …>`, поэтому пропуск ловит `bun run check`. В контракте id — строка.
- Кого проверять, помнит таблица `achievement_players` (`checkedAt`): активная сессия или конец
  сессии позже `checkedAt − 7 мин` (7 минут закрывают повторный опрос Steam через 5 минут).
- Местное время считаем в «псевдо-UTC»: миллисекунды плюс смещение пояса на начало отрезка. Дальше
  дни, часы и недели — целочисленная арифметика.
- Подробности сессий (отметки состояний, установка, итог) грузим для 20 последних сессий.
  Отрезки игры — все после старта: по ним суммы.
- «Последние» остатки лимита и замеры стрима грузим только для активной или только что закончившейся
  сессии.
- Ачивки второго захода в каталог не заносим; их три готовых рисунка остаются в макете.

## Файлы

```
packages/rpc/src/literals.ts            + achievementIds, achievementSections, achievementRarities
packages/rpc/src/achievements.ts        контракт
packages/db/src/schema/achievements.ts  user_achievements, achievement_facts, achievement_players
apps/api/src/achievements/
  localTime.ts     пояс, дни, пересечения отрезков
  Facts.ts         тип фактов
  play.ts          суммы и выборки поверх отрезков
  releaseDate.ts   «3 авг. 2023 г.» → год и день
  catalog/*.ts     правила по разделам, catalog/index.ts — весь каталог по порядку
  FactsRepo.ts     факты из базы
  AchievementRepo.ts  старт, полученные, пояс, доли, отметки
  SteamFacts.ts    библиотека до запуска, достижения Steam, карточки игр
  LiveFacts.ts     гости по минутам, топ «В тренде»
  Achievements.ts  сервис: check / list / open / unopened / changes
  AchievementSweep.ts  фоновый проход
  rpc.ts           обработчики
apps/web/src/features/achievements/
  rpc.ts  index.ts  AchievementsPage.tsx  Badge.tsx  OpenDialog.tsx  AchievementToast.tsx
  useArt.ts  text.ts  achievements.css  art/{kit,index,first,hours,clock,holidays,games,steam,
  friends,tech,together,secrets,meta}.ts
```

## Задачи

### Task 1: контракт и таблицы

**Produces** (`@cg/rpc`):
- `achievementIds` (114, порядок каталога), `type AchievementId`; `AchievementSection` =
  `first | hours | clock | holidays | games | steam | friends | tech | together | secrets | meta`;
  `AchievementRarity` = `common | rare | epic | legendary`.
- `AchievementProgress = { value: number; target: number; unit: "count" | "minutes" }`
- `AchievementView` — union по `_tag`:
  `Hidden { section, rarity }`, `Locked { id, section, rarity, name, how, progress | null, share | null }`,
  `Sealed { id, section, rarity }`,
  `Opened { id, section, rarity, name, how, secret, earnedAt, share | null }`.
- `AchievementList = { items: AchievementView[] }` — по порядку каталога; «всего» = `items.length`.
- `AchievementsRpcs`: `achievements.list { timeZone } → AchievementList`,
  `achievements.open { id } → Opened | AchievementNotFound`,
  `achievements.watchUnopened { timeZone } → stream Int`. Входит в `AppRpcs`.

**Produces** (`@cg/db`):
- `userAchievements(userId, achievementId, earnedAt, openedAt null)`, pk (userId, achievementId)
- `achievementFacts(userId, kind, item, at)`, pk все три первых; `achievementFactKinds` =
  `steam-unlock | steam-almost | steam-complete | untouched | dormant | trending | guest-minute | guests-together`
- `achievementPlayers(userId pk, timeZone null, checkedAt null)`

- [ ] Тест контракта: ids уникальны, их 114; `AppRpcs.requests` содержит три метода → код →
  `bunx drizzle-kit generate --name achievements` → `packages/db` и `packages/rpc` тесты → коммит.

### Task 2: местное время и отрезки

**Produces:**
- `safeTimeZone(value: string | null): string`
- `toLocalMs(at: Date, timeZone: string): number`; `dayOf(ms)`, `dayStart(year, month, day)`,
  `minuteOfDay(ms)`, `weekday(ms)` (1 — понедельник), `dateOf(ms): { year, month, day }`,
  `weekOf(ms)` (номер недели с понедельника)
- `overlapMs(a, b, from, to)`; `releaseDay(text): { year: number; day: number | null } | null`
- `type Play = { sessionId; appId; start: number; end: number }` (местные мс);
  `sessionPlays(plays)`: по сессиям `{ sessionId, appId, start, end, ms }` по возрастанию начала;
  `msByDay(plays)`, `playedDays(plays)` (дни от минуты), `touches(plays, from, to)` (≥ минуты в окне)

- [ ] Тесты: Владивосток (+10), Нью-Йорк до и после перевода часов, полночь режет отрезок, «Mars/X» →
  Москва, `"3 авг. 2023 г."`, `"24 мая 2020 г."`, `"окт. 2024"`, `"2024"`, `"Скоро выйдет"` → код → коммит.

### Task 3: каталог и правила

**Consumes:** Task 1, 2. **Produces:**
- `type Facts` (`Facts.ts`): `now`, `today`; `registeredAt`; `plays`; `sessions` (20 последних:
  `createdAt, appId, startedMs, stopRequested, failReason, gameEnd, limited, ended, marks, visibleAt,
  shared, install`); `games: Map<appId, GameInfo>`; `guests`; `marks` (факты по видам);
  `stream` (замеры); `account` (Steam, Epic, библиотека, настройки картинки, тариф, остатки);
  `feedback`; `opened` (id распечатанных)
- `type Verdict = { earned: boolean; progress?: { value; target; unit } }`
- `type Rule = { section, name, how, rarity, secret?: true, available?: (f) => boolean, check: (f) => Verdict }`
- `catalog: Record<AchievementId, Rule>`; `evaluate(facts): Map<AchievementId, Verdict>`

- [ ] По разделу за раз: тест «получена» и «ещё нет» на границе для каждой строки таблиц спеки →
  правило → проходит → коммит на 2–3 раздела. Тест на весь каталог: тексты совпадают с таблицами
  спеки, секретных 13, ни один текст не содержит GameCrate, пустые факты не дают ни одной ачивки.

### Task 4: факты из базы и Steam

**Produces:**
- `AchievementRepo`: `startedAt` (ключ `achievementsStartedAt`, `on conflict do nothing`),
  `rememberTimeZone`, `earned(userId)`, `award(userId, ids, now): newIds`, `open(userId, id, now)`,
  `unopened(userId)`, `shares`, `addFacts`, `duePlayers(now)`, `markChecked`
- `FactsRepo.load(userId, startedAt, now): Effect<Facts, never, Db>`
- `SteamFacts.baseline(session)`, `SteamFacts.unlocks(session, now)`, `LiveFacts.record(session, now)`
- `PlayerAchievements.Ready` получает `total: number` — все достижения игры из ответа Steam
- `resolveDetails` экспортируется из `library/GameService.ts`

- [ ] Тесты на базе: до старта не считается; отрезок через старт обрезан; гости, доступ, установка,
  замеры, остаток на конец сессии; исходные минуты берутся до запуска, даже если библиотека обновилась
  после; `Private` и `None` не дают фактов; достижение вне игрового времени не наше → код → коммит.

### Task 5: сервис, проход, RPC

**Produces:** `Achievements` (`@cg/api/Achievements`): `check(userId, now)`, `list(userId, timeZone)`,
`open(userId, id)`, `watchUnopened(userId, timeZone)`; `AchievementSweep.pass`, `.layer`
(`Schedule.fixed("1 minute")`); `AchievementsRpcHandlers`.

- [ ] Тесты: двойной проход — одна запись; догоняет после простоя; `open` чужой, закрытой,
  секретной, неизвестной — одинаковая `AchievementNotFound`; закрытая секретная без id во всём ответе;
  распечатанная выдаёт `a10` сразу; поток шлёт рост после `award`; доля только от 20 игравших;
  недоступные не входят в список, полученные входят всегда → код, подключение в `http.ts` и
  `main.ts` → `state-writers.md`, `architecture.md` → коммит.

### Task 6: сайт

**Produces:** `AchievementsPage`, `AchievementToast({ show })`, `Badge({ id, rarity, state })`,
`useNewAchievements(): boolean`; `AppShell`/`Rail`/`BottomTabs` получают `newAchievements?: boolean`.
`Player` получает слот `toast?: ReactNode` внутри `<main>`: иначе в полном экране плашки не видно.

- [ ] Тесты: четыре состояния; фильтр; «Почти готово» до трёх от 1 %; открытие мышью и клавиатурой;
  «Следующая»; уменьшенное движение; ошибка открытия оставляет ачивку запечатанной; неизвестный id;
  точка в обоих меню; плашка — только при росте числа, 5 с, «Новые ачивки: 3», `pointer-events: none`,
  не на загрузке; Билайн → код → README фич, `moduleStubs` → коммит.

### Task 7: рисунки (параллельно с Task 2–6)

**Produces:** `art/<раздел>.ts` — `export const <раздел> = { "<id>": { bg: [верх, низ, сцена], o: предмет } }`.
Шесть агентов, каждый пишет свои файлы и сам смотрит лист (124 px, 54 px, закрытый вид).

- [ ] Перенос 19 готовых, набор помощников `kit.ts`, сборщик листа → 95 рисунков → общий лист,
  правка похожих → тест «все рисунки разные, без `id=` внутри» → коммит.

### Task 8: лендинг и проверка

- [ ] Блок «Ачивки»: без «скоро», восемь значков (`first-launch, marathon, night-shift, phoenix,
  collector, h100, true-love, gagarin`), тест лендинга.
- [ ] `bun run check`, `lint`, `fmt:check`, тесты `rpc`, `db`, `api`, `web`; `bun run compile`.
- [ ] Живой прогон: api и сайт на временной базе, раздел на 1280 и 390 px, обе витрины, открытие.
- [ ] Ревью всей ветки свежим агентом, правки, лист рисунков владельцу. Выкладка — по его слову.
