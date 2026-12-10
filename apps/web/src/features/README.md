# Фичи веба

Код фичи лежит в `src/features/<фича>/`, общее для двух и больше фич — в `src/shared/`.
Маршруты остаются в `src/routes/` и собирают страницы из фич. Снаружи фичу берут только
через её входные файлы: `rpc.ts` (атомы RPC) и `index.ts` (компоненты и хуки для других фич
и маршрутов). `shared/` не импортирует фичи.

| Фича | Что внутри | Атомы `rpc.ts` |
| --- | --- | --- |
| `auth` | вход `/login`, `/login/desktop`, клиент Better Auth, guard страниц для вошедших, `AppHeader` | `meAtom`, `providersAtom` |
| `account` | профиль `/profile`: почта, способы входа, привязка Steam (QR, Steam Guard) и Epic, `EpicPanel` | `startSteamLoginAtom`, `steamLoginStatusAtom`, `epicStatusAtom`, `startEpicLoginAtom`, `epicLoginStatusAtom`, `cancelEpicLoginAtom`, `unlinkEpicAtom`/`Args`, `refreshEpicAtom`/`Args` |
| `library` | `/app`: «Мои игры», «В тренде», «Из ящика», фильтры, страница игры | `libraryAtom`, `refreshLibraryAtom`/`Args`, `recentAtom`, `trendingAtom`, `gameAtom` |
| `plans` | тариф и минуты: `/app/plans` (свой и партнёрский), «Время», `PlanPanel`, `TimePanel` | `accountPlanAtom`, `timeSummaryAtom` |
| `session` | запуск `/launch`, экран загрузки, очередь (`QueueWatcher`), плеер `/session`, меню и настройки стрима, статистика, полный экран, мост Selkies | `activeSessionAtom`, `startSessionAtom`/`Args`, `sessionWatchAtom`, `heartbeatAtom`, `stopSessionAtom`, `streamSettingsAtom`, `saveStreamSettingsAtom`/`Args` |
| `share` | «Поделиться» владельца (`SharePanel`, `useShare`) и страница гостя `/w/$code` (`guest/`, свой сокет `GuestApi`) | `shareWatchAtom`, `shareCreateAtom`, `shareSetGuestAtom`, `shareKickAtom`, `shareTakeBackAtom` |
| `admin` | `/admin` и все вкладки (`components/admin/`, `lib/adminFormat.ts`) | `adminPingAtom`, `sessionSettingsAtom`, `updateSessionSettingsAtom`/`Args`, `adminLogsListAtom`, остальные `admin*Atom`/`admin*Args` |
| `landing` | лендинг `/`: секции `components/landing/`, стена обложек, «Как это работает» | — |
| `download` | `/download`: релизы десктопа, определение ОС, `DownloadLink` | — |

## Границы

- `shared/rpc/` — клиент `Api`, `errorTag`/`resultErrorTag` и ключи реактивности, общие для
  двух фич (`libraryKeys`, `sessionKeys`). Ключ одной фичи живёт в её `rpc.ts`.
- В `shared/` уходит то, что не знает о фичах: `components/ui/`, бренд (`components/brand/`),
  оболочка `/app` без данных (`AppShell`, `Rail`, `BottomTabs`, `Panel`), мост десктопа
  (`lib/desktop.ts`), общие хуки (`usePolling`, `useStalled`, `useCanvasLoop`) и форматтеры
  (`plural`, `formatTime`, `utils`). `src/brands/` (витрины партнёров) остаётся на месте.
- Атомы, которые читают несколько фич (`meAtom`, `activeSessionAtom`, `accountPlanAtom`,
  `libraryAtom`, `epicStatusAtom`), берут из `rpc.ts` фичи-владельца.
- `index.ts` не реэкспортирует `rpc.ts`: тесты подменяют именно `features/<фича>/rpc`
  (`mockRpc` в `test/moduleStubs.ts`), а реэкспорт мог бы отдать настоящий модуль.
- Тесты лежат в `test/` и повторяют раскладку `src/`.
