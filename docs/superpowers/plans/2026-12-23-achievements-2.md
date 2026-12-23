# Ачивки, второй заход: Implementation Plan

> **For agentic workers:** исполняется в текущей сессии (superpowers:executing-plans), в конце одно
> ревью всей ветки свежим агентом. Владелец одобрил дизайн 2026-12-23. Шаги отмечаются галочками.

**Goal:** 19 ачивок, которым нужны новые счётчики: устройства, геймпад, друзья, пасхалки на сайте,
редкие достижения Steam, хорроры на Хэллоуин и подтверждённые ошибки.

**Architecture:** новые источники пишут факты в `achievement_facts` или в колонки `session_guests` и
`feedback`; `FactsRepo.load` превращает их в поля `Facts`, правила остаются чистыми. Сайт сообщает
об игре и пасхалках тремя RPC, выдача идёт через прежний `Achievements.check`.

**Tech Stack:** как в первом заходе, без новых зависимостей.

**Spec:** `docs/superpowers/specs/2026-12-23-achievements-2-design.md` (тексты, секретность и
редкость — из таблицы дословно).

## Global Constraints

- Правила `CLAUDE.md`; миграция только через `bunx drizzle-kit generate`; агенты, оркестратор и образ
  сессии не меняются.
- Не пушим и не выкладываем без слова владельца.
- В текстах ачивок нет слова GameCrate. Полученное не отбирается.
- Закрытая секретная не уходит на сайт с id, названием или условием.
- О браузере храним только случайный номер. Чужих id и почт в фактах игрока нет.
- Steam молчит — остальные ачивки выдаются как обычно.

## Review Focus

1. Игра открыта на двух устройствах сразу, на одном вкладка скрыта: скрытая минуту не набирает (Task 6).
2. Экранный геймпад и «призрачный» геймпад телефона не дают «С дивана» (Task 6).
3. Код Konami на русской раскладке срабатывает, в поле ввода и в игре — нет (Task 5).
4. Гость зашёл по той же ссылке с двух устройств или дважды за сессию: это одна сессия «Напарника» (Task 3).
5. Библиотека Steam закрыта в момент нажатия цены: открыв её потом, игрок не получает «Мецената» (Task 2).

## Решения, которых нет в спеке

- **«Читал инструкцию».** После экрана игры с панелями обход меню на компьютере почти не показывается,
  осталось обучение полному экрану. Засчитываем последний шаг обхода или подсказку «зажми Esc»,
  показанную до конца (либо Esc, нажатый по ней). «Пройти обучение ещё раз» стоит там, где обучение
  есть: в настройках на компьютере и в меню игры. На телефоне обучения нет, получить ачивку там нельзя.
- **«Прописка».** Считаем `app_info` от Windows, macOS или Linux: приложение для Android — не
  «для компьютера».
- **«Карманный монстр».** Главный ввод — палец (`pointer: coarse`), узкая сторона экрана меньше 600 px.
  Подключённая мышь телефон телефоном быть не перестаёт.
- **«Меценат».** Нажатие принимаем, только если цена не «Бесплатно», профиль Steam открыт, библиотека
  загружена и игры в ней нет.
- **«Один из ста».** Долю спрашиваем для достижений, открытых за последние сутки.
- **Хоррор** — метка `Horror` (1667) среди десяти главных меток игры. Магазин спрашиваем с регионом US:
  часть хорроров в России скрыта, и без этого меток нет.
- **Метка друга**: у вошедшего `user:` и sha256 его id, у остальных id первой строки гостя. Обратно в
  человека не разворачивается, поэтому удалению аккаунта не мешает.
- **Гость привёл себя.** Новый аккаунт засчитываем, если гость заходил без аккаунта: вошедший уже
  зарегистрирован.
- Ответ `achievements.done` — сколько ачивок добавилось: сайт показывает плашку по нему, а не по потоку.

## Файлы

```
packages/rpc/src/literals.ts           + 19 id, + 7 видов фактов
packages/rpc/src/achievements.ts       + playing, done, wanted
packages/rpc/src/admin/feedback.ts     + confirmed, admin.feedback.setConfirmed
packages/db/src/schema/{sessions,feedback}.ts   friend_key, confirmed_at; одна миграция
apps/api/src/achievements/PlayerFacts.ts   что сообщает сайт: устройство, событие, нажатие цены
apps/api/src/achievements/{Facts,FactsRepo,SteamFacts,AchievementSweep,rpc}.ts, catalog/*
apps/api/src/steam/SteamOpenData.ts    доли достижений и метки игр, ключ не нужен, кэш на сутки
apps/api/src/share/{ShareGuest,routes,guestCookie}.ts, auth/auth.ts, admin/feedback.ts
apps/web/src/features/achievements/{useSiteEvent,useKnock,KonamiCode,SiteToast,usePlayReport}.ts(x)
```

### Task 1: Каталог, факты и миграция

**Files:** `packages/rpc/src/literals.ts`, `packages/db/src/schema/{sessions,feedback}.ts`, миграция
`achievements_2`, `apps/api/src/achievements/{Facts,FactsRepo}.ts`, `catalog/*`; тесты
`apps/api/test/achievements/{catalog,FactsRepo}.test.ts`, `facts.ts`.

**Interfaces (produces):**

- `achievementFactKinds` + `"play-device"` (item `<sessionId>:<deviceId>`), `"played-with"`
  (`phone|app|browser|gamepad`), `"play-zone"` (имя IANA), `"done"` (`AchievementDone`), `"wanted"` (appId),
  `"rare-unlock"` (`<appId>:<apiName>`), `"horror"` (appId).
- `achievementDone = ["konami","knock","lost","month-card","tour","guest-visit","own-link","invited"]`.
- `session_guests.friend_key text null`, `feedback.confirmed_at timestamptz null`.
- `Facts` + `playedWith: ReadonlySet<string>`, `done: ReadonlySet<string>`,
  `devices: ReadonlyArray<{sessionId, deviceId}>`, `zoneShifts: ReadonlySet<number>` (сдвиги поясов
  сейчас), `friendSessions: number` (больше всего сессий с одним другом, где он пробыл 5 минут),
  `rareUnlock: boolean`, `bought: boolean`, `confirmedBugs: number`, `horror: ReadonlySet<number>`.

- [ ] Тесты правил: по строке `Case` на каждую из 19 («есть» и «ещё нет»), прогресс у `three-devices`,
      `partner`, `entomologist`; `rare-gem` и `patron` скрыты без Steam; «Тыквенный час»: 3 часа с 12:00
      31 октября до 06:00 1 ноября, минуты до полудня и не хорроры не считаются.
- [ ] Тесты `FactsRepo`: те же поля из базы; Москва и Киров — один сдвиг; друг с двумя строками в одной
      сессии — одна сессия; 4 минуты в гостях не считаются; `wanted` без игры в библиотеке — не куплено.
- [ ] Реализация, миграция, прогон `cd apps/api && bun run test test/achievements -- --timeout=30000`,
      `cd packages/db && bun run test`. Рисунки web теперь совпадают с каталогом.
- [ ] Commit `feat(api): правила второго захода ачивок`.

### Task 2: RPC «играю», «сделал», «хочу купить»

**Files:** `packages/rpc/src/achievements.ts`, `apps/api/src/achievements/{PlayerFacts,rpc}.ts`; тесты
`PlayerFacts.test.ts`, `rpc.test.ts`.

**Interfaces (produces):**

```ts
PlayedWith = Literals(["phone", "app", "browser", "gamepad"]);
SiteEvent = Literals(["konami", "knock", "lost", "month-card", "tour"]);
"achievements.playing" { sessionId, deviceId: NullOr(String 8..64), with: PlayedWith, timeZone } -> void
"achievements.done"    { what: SiteEvent } -> Int   // сколько новых ачивок
"achievements.wanted"  { appId: Int } -> void
// api
PlayerFacts.playing(userId, report, now), done(userId, what, now), wanted(userId, appId, items, now)
```

- [ ] Тесты: чужая и законченная сессия, очередь — фактов нет; кривой пояс пропускается, остальное
      пишется; больше 10 устройств на сессию не пишем; повтор ничего не добавляет; `done` отвечает 1,
      потом 0; `wanted` — отказ при бесплатной, неизвестной, уже купленной игре, закрытом профиле и
      незагруженной библиотеке.
- [ ] Реализация; `done` вызывает `achievements.check`, `playing` тоже; `wanted` — нет.
- [ ] Commit `feat(api): сайт сообщает, с чего играют и какую пасхалку нашли`.

### Task 3: Гости, своя ссылка и приглашённые

**Files:** `apps/api/src/share/{ShareGuest,routes,guestCookie}.ts`, `apps/api/src/auth/auth.ts`; тесты
`test/share/ShareGuest.test.ts`, `test/auth/auth.referral.test.ts`.

**Interfaces (produces):** `ShareRepo.join(code, name, cookie, allowNewGuest, userId: string | null)`;
`ShareRepo.creditInviter(cookieHeader: string | null, now): Effect<void, never, Db>`;
`MakeAuthOptions.onUserCreated?: (cookieHeader: string | null) => void`;
cookie `Max-Age` = 180 суток.

- [ ] Тесты: один браузер в двух сессиях — одна метка; вошедший — метка аккаунта в любом браузере;
      кривой секрет — новая метка; владелец у себя — без метки и без «В гостях хорошо»; вошедший в
      чужой игре получает `guest-visit`; GET своей ссылки — `own-link`, чужой — нет; регистрация с
      cookie гостя — `invited` у хозяина; без cookie, с чужим секретом и с cookie вошедшего гостя — нет;
      повторный вход не создаёт приглашения; сбой записи не роняет регистрацию.
- [ ] Реализация. Commit `feat(api): друг узнаётся между играми, а приглашение — по регистрации`.

### Task 4: Подтверждённые ошибки и открытые данные Steam

**Files:** `packages/rpc/src/admin/feedback.ts`, `apps/api/src/admin/{feedback,rpc}.ts`,
`apps/web/src/features/admin/{FeedbackTab,rpc}`, `apps/api/src/steam/SteamOpenData.ts`,
`apps/api/src/achievements/{SteamFacts,AchievementSweep}.ts`, `apps/api/src/main.ts`; тесты рядом.

**Interfaces (produces):** `AdminFeedback.confirmed: Boolean`;
`admin.feedback.setConfirmed {id, confirmed} -> Boolean` (`false` — нет такого баг-репорта);
`SteamOpenData.rarities(appId): Effect<ReadonlyMap<string, number> | null>`,
`SteamOpenData.isHorror(appId): Effect<boolean | null>` (`null` — Steam молчит, не кэшируем);
`SteamFacts.horror(session, now)`.

- [ ] Тесты: проценты строкой и числом; 403, таймаут и «все нули» — `null`; повтор в те же сутки без
      запроса; 0,9 % — редкое, 1 % — нет, открытое три дня назад не спрашиваем; молчащий Steam не мешает
      `steam-unlock`; хоррор спрашиваем только 30 октября – 2 ноября и только для игр Steam;
      подтвердить, снять, опрос не подтверждается; кнопка в админке.
- [ ] Реализация. Commit `feat: подтверждённые ошибки, редкие достижения и хорроры для ачивок`.

### Task 5: Пасхалки и плашка на сайте

**Files:** `apps/web/src/features/achievements/{useSiteEvent.tsx,SiteToast.tsx,useKnock.ts,KonamiCode.tsx,rpc.ts,index.ts}`,
`shared/shell/{Rail,AppShell}.tsx` (`onLogoClick?: () => void`), `routes/{__root,app}.tsx`,
`features/time/ShareDialog.tsx`, `features/library/trending/{BuyLink,Spotlight}.tsx`; тесты
`siteEvents.test.tsx`, `appShell.test.tsx`, `appPages.test.tsx`, `timePage.test.tsx`, `moduleStubs.ts`.

**Interfaces (produces):** `useSiteEvent(): (what: SiteEvent) => Promise<void>`; `useWanted(): (appId) => void`;
`useKnock(onDone): () => void`; `<KonamiCode />` в корне; `<FoundPage />` не нужен — `NotFound` зовёт
`useSiteEvent` в эффекте.

- [ ] Тесты: код по `event.code`; лишняя клавиша сбивает; в поле ввода, на `/session/…` и `/w/…` молчит;
      10 нажатий с паузой 2 с и больше — нет; ответ 0 — без плашки, 1 — плашка с «Открыть», ведущей на
      `/app/achievements`; гость (ошибка) — тишина; «Скачать» и «Отправить» шлют `month-card`; цена
      платной шлёт `wanted`, бесплатной — нет.
- [ ] Реализация. Commit `feat(web): пасхалки сайта и плашка «Новая ачивка»`.

### Task 6: С чего играют и обучение

**Files:** `apps/web/src/features/achievements/usePlayReport.ts`, `features/session/{inputActivity.ts,SessionControls.tsx,SessionMenu.tsx,Player.tsx,desk/PlayDesk.tsx,desk/SettingsTiles.tsx}`,
`features/gamepad/{virtualPad,index}.ts`, `routes/session.$id.tsx`, `features/README.md`; тесты рядом.

**Interfaces (produces):** `usePlayReport(sessionId, playing: boolean): { onGamepad: () => void }`;
`useInputActivity({ onGamepad?: () => void })`; `isScreenGamepad(pad: Gamepad)`;
`Player`/`SessionControls` `onTutorialDone?: () => void`; `SettingsTiles`/`SessionMenu` `onTutorial?: () => void`.

- [ ] Тесты: минута видимой игры — один отчёт с номером устройства; скрытая вкладка и загрузка не
      считаются; отказ сети — повтор; хранилище закрыто — `deviceId: null`; телефон, приложение, браузер;
      геймпад шлётся один раз и только в игре, экранный — нет; последний шаг обхода и подсказка до конца —
      `tour`, «Пропустить», крестик и ранний выход — нет; «Пройти обучение ещё раз» запускает обучение.
- [ ] Реализация. Commit `feat(web): игра сообщает, с чего играют, обучение можно повторить`.

### Task 7: Документы, проверки, живой прогон

- [ ] `docs/architecture.md`, `docs/architecture/state-writers.md`, `apps/web/src/features/README.md`.
- [ ] `bun run check`, `lint`, `fmt:check`, `compile`, тесты `rpc`, `db`, `api`, `web`, `orchestrator`, `app`.
- [ ] Живой прогон на своей базе: код Konami, «Тук-тук», «Не туда свернул», картинка месяца, админка.
- [ ] Ревью ветки, один проход исправлений, отчёт владельцу. Выкладка — только после его слова.
