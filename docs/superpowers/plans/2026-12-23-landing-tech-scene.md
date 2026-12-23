# Сцена «GPU там. Игра здесь.» — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** заменить блок «Технология» закреплённой сценой: прокрутка ведёт кадр от видеокарты до ноутбука, в конце можно нажимать W, A, S, D.

**Architecture:** чистые модули (фазы, раскладка, полёт кадров и нажатий) получают числа и возвращают числа; рисование на одном canvas; React-компонент держит DOM (надписи, клавиши, строку HUD) и связывает их через `useCanvasLoop`.

**Tech Stack:** React, Tailwind, Canvas 2D, bun test + happy-dom.

**Spec:** `docs/superpowers/specs/2026-12-23-landing-tech-scene-design.md`; картинка-образец `docs/brand/prototypes/tech-scene.html`.

## Global Constraints

- Сцена не наклоняется и не едет за курсором; в текстах «облако», не «контейнер».
- Высота дорожки 480vh, сцена `svh`; ниже 560 px по высоте и при reduced motion — без закрепления, финальный кадр.
- Цвета только из `readBrandPalette()`; витрины GameCrate и Билайн.
- Видео 1080p до 8 МБ для широких экранов; ролик 480p остаётся на узких и в «Как это работает».
- Плотность canvas не выше 2, падает до 1 при среднем кадре дольше 24 мс.
- Комментарии по-русски, только «почему».

## Review Focus

1. Набор текста с W/A/S/D в поле ввода или сочетания с Ctrl/Cmd — сцена их не перехватывает (Task 3).
2. Быстрая прокрутка назад с летящими кадрами — кадры и буквы пропадают, ничего не висит (Task 1).
3. Видео не загрузилось или запрещён автоплей — вместо чёрных кадров постер (Task 3).
4. Возврат на вкладку после паузы — большой `dt` не выбрасывает пачку кадров (Task 1).
5. Очень много нажатий подряд — очередь ограничена, сцена не захлёбывается (Task 1).

### Task 1: Логика сцены

**Files:** Create `apps/web/src/features/landing/tech/{timeline,layout,flow}.ts`; Test `apps/web/test/features/landing/tech/{timeline,layout,flow}.test.ts`

**Interfaces — Produces:**
- `scenePhase(p: number): ScenePhase` — доли 0..1: `card, assemble, scatter, network, gather, laptop, dock, server, controls, captions: [n,n,n]`; `live: boolean`.
- `trackProgress(trackTop, trackHeight, stageHeight): number`.
- `sceneLayout({ width, height, top }): SceneLayout` — `laptop: Rect`, `server: {x,y,s}`, `outPath`, `backPath`, `keys`, `narrow`.
- `createFlow<T>()`, `pressKey(flow, key)`, `stepFlow(flow, dt, now, { live, snapshot, release })`; `flow.frames/chips/heat/flash`.

- [ ] Тесты: порядок фаз и `live` только в конце; раскладка на 1440×900, 1280×680, 390×844, 375×640 внутри сцены и без наложения сервера на ноутбук; нажатие → `heat = 1` → кадр с той же буквой → `flash = 1`; `live: false` очищает всё и вызывает `release`; `dt = 60` не даёт больше одного нового кадра; 50 нажатий → не больше 8 букв; без нажатий 3,5 с клавиша жмётся сама.
- [ ] `bun test test/features/landing/tech` падает → реализация → проходит → коммит `feat(web): логика сцены «Технология»`.

### Task 2: Цикл canvas и видео

**Files:** Modify `shared/lib/useCanvasLoop.ts`, `shared/lib/brandColors.ts`, `landing/StreamVideo.tsx`; Create `assets/landing/landing-stream-hd.{mp4,jpg}`; Test `test/canvasLoop` и `landingSections.test.tsx`

**Interfaces — Produces:** `useCanvasLoop(ref, draw, { maxRatio?, slowFrameMs? })` (без опций поведение прежнее); `BrandPalette.cardRgb`; `StreamVideo` получает `hd?: boolean`.

- [ ] Тесты: `maxRatio: 2` при `devicePixelRatio = 3`; медленные кадры роняют плотность до 1; `hd` меняет `src`.
- [ ] Ролик: 1080p, без звука, 20–24 с, без чёрных склеек, ≤ 8 МБ. Коммит.

### Task 3: Рисование и компонент

**Files:** Create `landing/tech/{drawHardware,drawScene}.ts`, `landing/tech/TechScene.tsx`; Modify `LandingPage.tsx` (`overflow-x-hidden` → `overflow-x-clip`), `landingSections.test.tsx`; Delete `TechFlow.tsx`, `Hud.tsx`

- [ ] Тесты: без canvas есть `h2` «GPU там. Игра здесь.» и три заметки; reduced motion — без дорожки 480vh и без клавиш; клавиши — `button` с `aria-label`; W в поле ввода и с Ctrl не нажимает клавишу сцены.
- [ ] Реализация, удаление старого, `bun run check`, `lint`, `fmt:check`, тесты web, коммит.

### Task 4: Проверка глазами

- [ ] Собранный лендинг в Chrome и WebKit на четырёх размерах, обе витрины, reduced motion, меню «Технология»; исправления; ревью ветки свежим ревьюером.
