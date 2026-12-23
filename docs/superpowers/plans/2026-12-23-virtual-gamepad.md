# Экранный геймпад — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** настраиваемый экранный геймпад поверх стрима у игрока и у гостя с местом игрока.

**Architecture:** новая фича `features/gamepad` ниже `session`. Раскладка и хранилище — чистый код без React; состояние геймпада подставляется в iframe Selkies через его `navigator.getGamepads`; хук `useScreenGamepad` решает видимость, `ScreenGamepad` рисует слой касаний, кнопки и панель.

**Tech Stack:** React 19, Tailwind, Pointer Events, container query units; без новых зависимостей.

**Spec:** `docs/superpowers/specs/2026-12-23-virtual-gamepad-design.md`

**Исполнение:** в этой сессии (superpowers:executing-plans), в конце — один независимый ревьюер.

## Global Constraints

- Только `apps/web`; сервер, RPC и образ не меняются. Новых зависимостей нет.
- `localStorage`, ключ `cg.gamepad.v1`. Размер 60–170 % шаг 5, видимость 20–100 % шаг 5, изначально 70 %.
- `u` = 1/100 высоты сцены, не больше 4,8 px. Нажатие ≥ 40 мс. Экранный геймпад — индекс 3 из 4, 17 кнопок, 4 оси.
- Устройство без `any-pointer: coarse` — ни подмены, ни интерфейса, всё как сейчас.
- Комментарии и коммиты по-русски, комментарии только «почему»; без `any` и `@ts-ignore`.
- Слои: слой касаний `z-10` (ниже `IdlePrompt` и загрузки), панель настройки `z-40`.

## Review Focus

1. Мышь на устройстве с сенсорным экраном при видимом геймпаде — слой её не глотает, клики доходят до игры (задача 5).
2. Палец держит стик, геймпад скрыли или повернули телефон — игра видит нейтраль, тот же палец снова ничего не нажимает (задача 5).
3. Раскладка, где кнопка оказалась за краем меньшего экрана, — кнопка видна и достижима (задача 1).
4. Запись другой версии: неизвестная кнопка, нет одной из кнопок — разбирается, недостающее из заводской (задача 1).
5. «Играть снова» сменила игру в том же `Player` — раскладка и выбор читаются для новой игры (задача 4).

---

### Task 1: Раскладка

**Files:** Create `apps/web/src/features/gamepad/layout.ts`; Test `apps/web/test/features/gamepad/layout.test.ts`

**Interfaces — Produces:**
```ts
type ControlId = "LT"|"LB"|"RT"|"RB"|"LS"|"DP"|"RS"|"A"|"B"|"X"|"Y"|"L3"|"R3"|"VIEW"|"MENU"
type ControlSpec = { id; name: string; label: string; kind: "button"|"stick"|"dpad"; shape: "round"|"pill"|"small"; w; h: number; button?: number; color?: string }
type Placement = { x; y: number; right; bottom: boolean; scale: number; off: boolean }   // x, y — отступы центра от краёв, u
type Layout = { opacity: number; order: ReadonlyArray<ControlId>; controls: Readonly<Record<ControlId, Placement>> }
type Stage = { width; height: number }
const controls: ReadonlyArray<ControlSpec>; const defaultLayout: Layout
unitPx(stage): number; centerPx(p, stage): { left; top }
moveTo(layout, id, { left, top }, stage): Layout; resize(layout, id, percent): Layout
setOff(layout, id, off): Layout; setOpacity(layout, percent): Layout; parseLayout(value: unknown): Layout | null
```

- [ ] Тесты: `defaultLayout` совпадает с прототипом при высоте 390 (A: 25u справа, 73 % сверху); `moveTo` привязывает к ближнему краю, ограничивает центр сценой и ставит кнопку последней в `order`; `unitPx` на 768 → 4.8; `resize` 10 → 0.6, 300 → 1.7; `centerPx` на узкой сцене не выходит за неё; `parseLayout`: мусор → `null`, неизвестная кнопка отброшена, недостающая и битая — заводские.
- [ ] Упали → реализация → прошли → коммит.

### Task 2: Хранилище

**Files:** Create `storage.ts`; Test `storage.test.ts` (те же папки)

**Interfaces — Produces:**
```ts
type GameKey = number | "guest"
type GamepadStore = { layout(key): { layout: Layout; own: boolean }; common(): Layout;
  saveCommon(l): void; saveGame(appId: number, l): void; dropGame(appId: number): void;
  choice(key): "shown"|"hidden"|null; setChoice(key, c): void }
createGamepadStore(storage: () => Storage): GamepadStore
```

- [ ] Тесты: общая ↔ своя раскладка; `guest` всегда общая; `dropGame`; выбор по игре; битый JSON → заводские; `setItem` бросает → значения живут в памяти; `storage()` бросает → то же.
- [ ] Упали → реализация → прошли → коммит.

### Task 3: Виртуальный геймпад и подстановка

**Files:** Create `virtualPad.ts`, `frameGamepads.ts`; Test `virtualPad.test.ts`, `frameGamepads.test.ts`

**Interfaces — Produces:**
```ts
createVirtualPad(): VirtualPad
type VirtualPad = { gamepad: Gamepad; press(b: number): void; release(b: number): void; stick(side: "left"|"right", x, y): void; releaseAll(): void }
attachFrameGamepads(win: Window, pad: Gamepad, onReal: (active: boolean) => void): { announce(): void; inspect(): void; detach(): void }
```

- [ ] Тесты геймпада: `press` → `value 1`; `release` раньше 40 мс → отпущена ровно на 40-й мс; повторный `press` отменяет отложенное отпускание; `releaseAll` — сразу всё.
- [ ] Тесты подстановки: до `announce` список исходный; после — наш в индексе 3, событие `gamepadconnected` ушло; фантом (оси −1, без нажатий) в список не попал и `onReal` не звали; нажали кнопку обычного → `onReal(true)` и он в списке; исчез → `onReal(false)`; `gamepaddisconnected` → повторное объявление следующим тиком; `detach` возвращает исходную функцию.
- [ ] Упали → реализация → прошли → коммит.

### Task 4: Видимость и хук

**Files:** Create `media.ts`, `useScreenGamepad.ts`; Test `useScreenGamepad.test.tsx`

**Interfaces — Produces:**
```ts
anyTouch(): boolean; primaryTouch(): boolean; touchOnly(): boolean            // media.ts; SessionControls берёт touchOnly отсюда
useScreenGamepad(o: { frameRef: RefObject<HTMLIFrameElement|null>; frameGeneration: number; gameKey: GameKey; enabled: boolean; mouseAllowed?: boolean }): ScreenGamepadController
type ScreenGamepadController = { available; on; visible; landscape; editing: boolean; notice: string|null;
  layout: Layout; own: boolean; scope: "all"|"game"; gameKey: GameKey; pad: VirtualPad;
  toggle(): void; edit(): void; done(): void; setScope(s): void; change(next: Layout): void; reset(): void }
```
`on = realActive ? forced : (choice ?? primaryTouch())`; `visible = available && on && landscape && !editing`.

- [ ] Тесты: телефон → виден; ноутбук с сенсорным экраном → скрыт, `toggle` показывает и запоминает; без сенсорного экрана `available=false` и `getGamepads` не тронут; обычный в деле → скрыт с плашкой, `toggle` показывает без записи выбора, отключили → вернулся; вертикально → не виден; `toggle` → «Касания теперь работают как мышь», без права мыши «Экранный геймпад скрыт»; смена `gameKey` перечитывает; правка на «Эта игра» не трогает общую; `reset` на «Эта игра» удаляет свою; `done` включает геймпад; скрытие отпускает кнопки.
- [ ] Упали → реализация → прошли → коммит.

### Task 5: Слой, кнопки и панель

**Files:** Create `touchForward.ts`, `PadControl.tsx`, `GamepadEditor.tsx`, `ScreenGamepad.tsx`, `index.ts`; Test `touchForward.test.ts`, `screenGamepad.test.tsx`

**Interfaces — Produces:**
```ts
createTouchForwarder(frame: () => HTMLIFrameElement|null): { down(e): void; move(e): void; up(e): void; cancel(): void }   // e: { pointerId, clientX, clientY }
<ScreenGamepad gamepad={ScreenGamepadController} frameRef onFullscreen?: () => void />
```
`index.ts`: `ScreenGamepad`, `useScreenGamepad`, `ScreenGamepadController`, `GamepadToggle` (кнопка-значок), `anyTouch`, `primaryTouch`, `touchOnly`.

- [ ] Тесты: палец на A → кнопка 0; стик за край → длина вектора 1; крестовина по диагонали → две кнопки; второй палец на пустом месте не пересылается; касание пустого места → `touchstart`/`touchend` в документе iframe; мышь над слоем → слой сквозной, касание кнопки возвращает его; скрыли при удержании — нейтраль; панель: «Размер», «Убрать»/«Вернуть», «Сбросить»/«Как у всех», «У этой игры своя раскладка», у гостя нет выбора игры; правки не шлют нажатий; вертикально — плашка на 6 с с крестиком.
- [ ] Упали → реализация → прошли → коммит.

### Task 6: Игрок

**Files:** Modify `session/Player.tsx`, `SessionControls.tsx`, `SessionMenu.tsx`, `StatsOverlay.tsx`, `fullscreen.ts`, `session/index.ts`, `features/README.md`; Test `session/screenGamepad.test.tsx`, правки `sessionControls.desktop.test.tsx`/`sessionMenu.test.tsx` только если сменилось поведение по спеке.

**Interfaces — Produces:** `enterFullscreen(root, frame, { lockMouse?: boolean })`, `lockLandscape(): void`, `canFullscreen(): boolean` — экспорт из `session/index.ts` (последние две).

- [ ] Тесты: на телефоне значки «Геймпад», «На весь экран», «Меню» в `menu-row`, геймпад виден; без сенсорного экрана всё прежнее; меню → «Экранный геймпад», «Настроить кнопки» открывает панель; полный экран зовёт `orientation.lock("landscape")` и отказ не ломает; `fullscreenEnabled` не `true` на телефоне → кнопки нет; ноутбук: полный экран при видимом геймпаде — ряд остаётся, мышь не захвачена; под загрузкой геймпада нет.
- [ ] Упали → реализация → прошли весь `apps/web` → коммит.

### Task 7: Гость

**Files:** Modify `guest/GuestStream.tsx`; Test `guest/guestGamepad.test.tsx`

- [ ] Тесты: место + сенсорный экран → ряд «Скрыть геймпад», «Настроить кнопки», «На весь экран», «Выйти» и текст «Вы игрок 2 — играйте кнопками на экране»; через 4 с плашки нет, ряд есть, касания её не возвращают; в iframe стиль, прячущий `.player-gamepad-button`; без места — прежняя плашка; отозвали место — ряда нет.
- [ ] Упали → реализация → прошли → коммит.

### Task 8: Проверка целиком

- [ ] `bun run check`, `bun run lint`, `bun run fmt:check`, все тесты `apps/web`.
- [ ] Headless Chrome с касаниями, собранный компонент и настоящий `input.js` Selkies 2.0.0 и 2.3.1: стик + курок вместе, кнопка при пальце на пустом месте, тап → левый клик, скрытие при удержании → нейтраль. Снимки 844×390, 667×331, 1024×768.
- [ ] Независимое ревью ветки, исправления, итог владельцу. Слияние, выкладка и проверка на телефоне — с его согласия.
