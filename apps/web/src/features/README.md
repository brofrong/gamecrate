# Фичи веба

Код фичи лежит в `src/features/<фича>/`, общее для двух и больше фич — в `src/shared/`.
Маршруты остаются в `src/routes/` и собирают страницы из фич. Снаружи фичу берут только
через её входные файлы: `rpc.ts` (атомы RPC) и `index.ts` (компоненты и хуки для других фич
и маршрутов). `shared/` не импортирует фичи.

| Фича           | Что внутри                                                                                                                                                                                                                                             | Атомы `rpc.ts`                                                                                                                                                                                                             |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auth`         | вход `/login`, `/login/desktop`, клиент Better Auth (`client.ts`), guard страниц для вошедших, `AppHeader`                                                                                                                                             | `meAtom`, `providersAtom`                                                                                                                                                                                                  |
| `download`     | `/download`: релизы приложения, определение ОС, `DownloadLink`, плашка новой версии на Android                                                                                                                                                         | —                                                                                                                                                                                                                          |
| `plans`        | тариф и минуты: `/app/plans` (свой и партнёрский), `PlanPanel`, `PlanButton`                                                                                                                                                                           | `accountPlanAtom`                                                                                                                                                                                                          |
| `share`        | «Поделиться» владельца (`SharePanel`, `useShare`), гости под игрой (`GuestStrip`)                                                                                                                                                                      | `shareWatchAtom`, `shareCreateAtom`, `shareSetGuestAtom`, `shareKickAtom`, `shareTakeBackAtom`                                                                                                                             |
| `account`      | части профиля: имя, почта, вход на сайт (`LoginMethods`), магазины игр (`GameStores`: Steam по QR и Steam Guard, Epic через `EpicLogin`)                                                                                                               | `startSteamLoginAtom`, `steamLoginStatusAtom`, `epicStatusAtom`, `startEpicLoginAtom`, `epicLoginStatusAtom`, `cancelEpicLoginAtom`, `unlinkEpicAtom`/`Args`, `refreshEpicAtom`/`Args`                                     |
| `session`      | запуск `/launch`, экран загрузки, очередь (`QueueWatcher`), плеер `/session`, панели вокруг игры, под игрой и меню на телефоне (`desk/`), меню и настройки стрима, статистика, полный экран, мост Selkies                                              | `activeSessionAtom`, `startSessionAtom`/`Args`, `sessionWatchAtom`, `heartbeatAtom`, `reportStreamAtom`, `stopSessionAtom`, `sessionWindowsAtom`, `focusWindowAtom`, `streamSettingsAtom`, `saveStreamSettingsAtom`/`Args` |
| `profile`      | `/app/profile`: разделы «Аккаунт», «Подписка», «Игра и экран», «Устройства», «Мои данные», удаление аккаунта (`DeleteAccountDialog`)                                                                                                                   | `profileAtom`, `signOutDeviceAtom`/`Args`, `signOutOthersAtom`/`Args`, `requestDeletionAtom`, `deleteAccountAtom`                                                                                                          |
| `gamepad`      | экранный геймпад поверх стрима: раскладка и её настройка, подстановка в `navigator.getGamepads` окна iframe, слой касаний, `GamepadDemo` для лендинга                                                                                                  | —                                                                                                                                                                                                                          |
| `guest`        | страница гостя `/w/$code`: `GuestStream`, свой сокет `GuestApi`                                                                                                                                                                                        | —                                                                                                                                                                                                                          |
| `library`      | `/app`: «Мои игры», «В тренде» (`trending/`), «Из ящика», фильтры, страница игры (`game/`), сцена запущенной игры (`stage/`), кнопки Steam и Epic в шапке                                                                                              | `libraryAtom`, `refreshLibraryAtom`/`Args`, `recentAtom`, `trendingAtom`, `gameAtom`                                                                                                                                       |
| `time`         | «Время» `/app/time`: дневник месяца (`diary.ts` — расчёты), календарь, достижения, картинка «Мой месяц» (`shareCard.ts`)                                                                                                                               | `timeSummaryAtom`, `monthAchievementsAtom`                                                                                                                                                                                 |
| `achievements` | «Ачивки» `/app/achievements`: значки (`Badge`), открытие, плашка в игре (`AchievementToast`), пасхалки и плашка на сайте (`useSiteEvent`, `KonamiCode`, `useKnock`), отчёт «с чего играют» (`usePlayReport`), рисунки (`art/` — отдельный файл сборки) | `achievementsAtom`, `unopenedAtom`, `openAchievementAtom`/`Args`, `siteEventAtom`/`Args`, `wantedAtom`, `playReportAtom`                                                                                                   |
| `admin`        | `/admin` и все вкладки, страница игры «Из ящика» `/admin/own-games/$appId`, `adminFormat`, `requirementsSuggest`                                                                                                                                       | `adminPingAtom`, `sessionSettingsAtom`, `updateSessionSettingsAtom`/`Args`, `adminLogsListAtom`, остальные `admin*Atom`/`admin*Args`                                                                                       |
| `feedback`     | карточка опроса после игры (`FeedbackPopup`, `SurveyDialog`), баг-репорт `BugReportDialog`, `ImageAttach` со сжатием в JPEG                                                                                                                            | `feedbackPendingAtom`, `dismissFeedbackAtom`/`Args`, `submitSurveyAtom`/`Args`, `reportBugAtom`                                                                                                                            |
| `landing`      | лендинг `/`: секции, стена обложек, «Как это работает»                                                                                                                                                                                                 | —                                                                                                                                                                                                                          |

Слои снизу вверх: `auth`, `download`, `plans`, `share`, `feedback`, `gamepad`, `achievements`; `account`; `session`; `guest`,
`library`, `profile`, `time`; сверху `admin` и `landing`. Фича импортирует (через `index.ts`) только слои ниже своего:
`achievements` → `gamepad`; `account` → `auth`; `session` → `share`, `account`, `gamepad`; `library` → `account`, `session`, `plans`,
`auth`, `achievements`; `profile` → `account`, `session`, `plans`, `auth`, `download`, `feedback`; `time` → `session`, `plans`, `achievements`; `guest` → `session`, `gamepad`; `admin` → `session`, `feedback`; `landing` → `download`, `achievements`, `gamepad`.

## `shared/`

- `shared/ui/` — примитивы shadcn, `FullscreenLoader`, `ServerUnreachable`, `Artwork`, лента `Shelf`.
- `shared/shell/` — оболочка `/app` без данных: `AppShell`, `Rail`, `BottomTabs`, `Panel`, `HeaderPill`,
  `UserAvatar`.
- `shared/brand/` — логотип, `BrandSlot`, `PartnerPlanCards`. `src/brands/` (витрины
  партнёров) остаётся на месте.
- `shared/lib/` — мост десктопа (`desktop.ts`), общие хуки (`usePolling`, `useStalled`,
  `useCanvasLoop`, `usePrefersReducedMotion`, `useFirstImage`) и функции (`plural`, `formatTime`, `utils`,
  `brandColors`, `lag`, `retryStream`, `accountDisplay`, `gameHero`).
- `shared/rpc/` — клиент `Api`, `errorTag`/`resultErrorTag` и ключи реактивности, общие для
  двух фич (`libraryKeys`, `sessionKeys`). Ключ одной фичи живёт в её `rpc.ts`.

## Правила импортов

Их проверяет `test/features/importRules.test.ts`:

- `shared/` и `brands/` не импортируют фичи и маршруты.
- Чужую фичу (из другой фичи или маршрута) берут только через её `index.ts` или `rpc.ts`.
- `rpc.ts` импортирует только `shared/`. Поэтому ребро к чужому `rpc.ts` не может замкнуть
  цикл, и атомы, которые читают несколько фич (`meAtom`, `activeSessionAtom`,
  `accountPlanAtom`, `libraryAtom`, `epicStatusAtom`), берут прямо из `rpc.ts`
  фичи-владельца.
- Рёбра «фича → чужой `index.ts`» не дают циклов.
- Фичи не импортируют `routes/`. Исключения — компоненты, которые берут объект маршрута
  (`Route.useSearch()` и т.п.): `admin/LogsTab` → `routes/admin`, `library/MyGamesPage` и
  `time/TimePage` → `routes/app`. Список закреплён в тесте.

`index.ts` не реэкспортирует `rpc.ts`: тесты подменяют именно `features/<фича>/rpc`
(`mockRpc` в `test/moduleStubs.ts`), а реэкспорт мог бы отдать настоящий модуль.

Тесты лежат в `test/` и повторяют раскладку `src/` (`test/features/<фича>/`,
`test/shared/…`).
