# Коллекции Steam: план

**Спека:** `docs/superpowers/specs/2026-12-23-steam-collections-design.md`

## Задачи

- [x] **1. Контракт** (`packages/rpc`): `SteamLibrary`, `ProfileCommit.steamLibraries?`
  (`agent.ts`); `SteamCollection {id, name, appIds}`, `LibraryView.Ready.collections?`
  (`library.ts`). Тест: коммит без поля и с полем декодируются.
- [x] **2. Агент**: `apps/agent/src/steam/library.ts` — `parseCollections`, `parseLastPlayed`,
  `readSteamLibraries(container)`; опция `steamLibraries` у `saveProfile`; передают сессия Steam и
  установка. Тесты: удалённые, динамические, скрытые, битый JSON, пределы, сбой чтения.
- [x] **3. База и оркестратор**: таблица `steam_libraries`, колонка
  `user_games.steam_last_played_at`; `sessions/SteamLibraryRepo.ts`; вызов из
  `applyProfileCommit`. Тесты: чужой `steamId`, отклонённый коммит, нет поля — прежнее остаётся,
  смена аккаунта — прежнее стирается.
- [x] **4. Api**: `rtime_last_played` в `getOwnedGames`/`replaceLibrary`; `library/SteamLibraryRepo.ts`;
  сводный `lastPlayedAt`, `collections` в `libraryView`. Тесты в `test/library/rpc.test.ts`.
- [x] **5. Web**: `collection` в `Filters`; `CollectionChips.tsx`; группа в `FilterPanel` и
  `FilterSheet`; подпись сортировки. Тесты фильтров, ряда, страницы.
- [x] **6. Проверки**: `check`, `lint`, `fmt:check`, тесты пяти пакетов, вид в браузере на заглушках,
  независимое ревью.

## На что смотреть в ревью

- Коммит профиля не должен падать или задерживаться из-за коллекций.
- Данные одного аккаунта Steam не видны после привязки другого.
- Имена коллекций — чужой текст: длина, пустые, эмодзи.
- Ссылка с удалённой коллекцией не оставляет пустой экран.
- Ряд кнопок не меняет высоту при наборе в поиске.
