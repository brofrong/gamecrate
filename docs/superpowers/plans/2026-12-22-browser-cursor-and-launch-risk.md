# Курсор в браузере и предупреждение перед запуском — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Курсор в полном экране рисует браузер; перед запуском неподдерживаемой игры есть предупреждение.

**Architecture:** Курсор — образ сообщает, что игра его спрятала, а `gameCursor.ts` на сайте следит за CSS-курсором элемента ввода Selkies и
захватывает или отпускает мышь. Предупреждение — api раз в сутки кладёт список античитов в Postgres,
`library.game` отдаёт `risk`, страница игры показывает строку и окно.

**Tech Stack:** Effect 4, drizzle, React, bun test.

**Spec:** `docs/superpowers/specs/2026-12-22-browser-cursor-and-launch-risk-design.md`

## Global Constraints

- Правила `CLAUDE.md`: комментарии по-русски и только «почему», без `any`, миграции только drizzle-kit.
- Тексты: «Курсор рисует браузер», «Скорее всего, не заработает», «Отмена», «Всё равно запустить».
- Агент и оркестратор не меняются. Образ сессии: патч «игра спрятала курсор», см. спеку.

## Review Focus

- Захват мыши одобрен браузером уже после того, как игра показала курсор → мышь всё равно отпускается (задача 1).
- W зажата, игра показала курсор → W остаётся зажатой (задача 1).
- Iframe перезагрузился в полном экране → слежение за новым элементом (задача 1).
- GitHub отдал пустой или битый список → прежние строки целы (задача 2).
- Старая вкладка сохраняет настройки без `browserCursor` → не отказ (задача 1).

### Task 1: Курсор

**Files:** Create `apps/web/src/features/session/gameCursor.ts`, `apps/web/test/features/session/gameCursor.test.ts`;
Modify `fullscreen.ts` (экспорт `lockPointer`, `unlockPointer`, `selkiesInput`), `SessionControls.tsx`,
`SessionMenu.tsx`, `packages/rpc/src/streamSettings.ts`, `apps/api/src/streamSettings/StreamSettingsRepo.ts`
и их тесты.

**Interfaces:** Produces `followGameCursor(frame: HTMLIFrameElement): () => void`; `StreamSettings.browserCursor: boolean`.

- [ ] Тесты `followGameCursor`: видимый курсор отпускает захват; `none` захватывает; захват, полученный при
  видимом курсоре, снимается; отказ захвата → повтор по клику; `resetKeyboard` не вызывается при нашем
  отпускании и работает после; перезагрузка iframe; stop снимает захват.
- [ ] Тесты настроек: умолчание `true`, декод без ключа, сохранение; переключатель в меню; при
  `browserCursor: false` прежнее поведение.
- [ ] Реализация, тесты зелёные, коммит `feat(session): курсор в полном экране рисует браузер`.

### Task 2: Список античитов и `risk`

**Files:** Create `apps/api/src/antiCheat/{AntiCheatSync,AntiCheatRepo,blockedGames}.ts`, тесты в `apps/api/test/antiCheat/`;
Modify `packages/db/src/schema/library.ts` + миграция, `packages/rpc/src/library.ts`,
`apps/api/src/library/GameService.ts`, `apps/api/src/main.ts`, `docs/architecture.md`.

**Interfaces:** Produces `LaunchRisk = {_tag:"AntiCheat", names: string[]} | {_tag:"Borked"}`, `GameView.risk?: LaunchRisk`,
`blockedGames(entries): ReadonlyArray<{store:"steam"|"epic"; storeId: string; antiCheats: string[]}>`,
`AntiCheatRepo.replaceAll(rows)`, `AntiCheatRepo.antiCheatsOf(store, storeId)`, `AntiCheatSync.refresh`.

- [ ] Тесты: отбор статусов, VAC/PunkBuster, повтор id, Epic namespace; замена списка; ошибка и пустой
  список не трогают строки; `library.game` отдаёт `AntiCheat`, `Borked`, ничего.
- [ ] Реализация, `bunx drizzle-kit generate`, тесты зелёные, коммит `feat(api): …`.

### Task 3: Предупреждение на странице игры

**Files:** Create `apps/web/src/features/library/game/LaunchRisk.tsx`; Modify `GamePage.tsx`; Test `gamePage.test.tsx`.

- [ ] Тесты: строка с названием античита; «Играть» открывает окно и не запускает; «Всё равно запустить»
  запускает; «Отмена» — нет; без `risk` запуск сразу; `notRunnable` — без строки.
- [ ] Реализация, тесты зелёные, коммит `feat(web): …`.

### Task 4: Проверка целиком

- [ ] `check`, `lint`, `fmt:check`, тесты web, api, rpc, db; ревью ветки.
