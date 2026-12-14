# Общее время ожидания — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** экран загрузки показывает «До игры ≈ N мин» и «вы ждёте m:ss», очередь пишет «Вы следующий».

**Architecture:** чистые функции во фронте (`queueText.ts`, `loadingSteps.ts`), их выводит `LoadingScreen.tsx`.
Контракт `@cg/rpc` и api не меняются.

**Tech Stack:** React, bun:test + happy-dom.

**Spec:** `docs/superpowers/specs/2026-12-14-loading-eta-design.md`

## Global Constraints

- Тексты: `До игры ≈ N мин`, `До игры: считаем…`, `До игры: больше часа`, `До игры: почти готово`, `вы ждёте m:ss`.
- Очередь: `Вы следующий · ≈ N мин[ · за вами ещё K]`, `Вы N-й в очереди · ≈ N мин`.
- Без `timing` (синтетический вид `/launch`, старый агент) блока нет.

## Review Focus

- Облако поднимается дольше 2 мин — часть очереди 0, не отрицательная.
- Запуск идёт дольше нормы — «почти готово», не «≈ 0 мин» и не минус.
- `etaMinutes: 61` при неизвестной установке — «больше часа» важнее «считаем…».
- Скачивание только началось (< 10 с или < 1 %) — «считаем…», не деление на 0.
- `queued` после установки (`hadInstall`) — очередь + полная норма запуска, без установки.

---

### Task 1: строка очереди

**Files:** `apps/web/src/features/session/queueText.ts`, `apps/web/test/features/session/queueText.test.ts`,
`apps/web/test/features/session/loadingScreen.test.tsx` (две строки очереди).

**Produces:** `export const CLOUD_BOOT_MS = 120_000` (для Task 2).

- [ ] Тесты: `{position:1,total:1,eta:5}` → `Вы следующий · ≈ 5 мин`; `{1,3,5}` → `Вы следующий · ≈ 5 мин · за вами ещё 2`;
  `{3,7,10}` → `Вы 3-й в очереди · ≈ 10 мин`; null → `оцениваем…`, 61 → `больше часа`; облачные строки без изменений.
- [ ] Реализация: убрать `waitingWord`, экспортировать `CLOUD_BOOT_MS`.
- [ ] `cd apps/web && bun test test/features/session` — PASS. Коммит.

### Task 2: `waitSummary` вместо `loadingTotal`

**Files:** `loadingSteps.ts`, `LoadingScreen.tsx`, `test/features/session/loadingScreen.test.tsx`.

**Produces:** `export type WaitSummary = { readonly left: string; readonly waited: string }`,
`export function waitSummary(view: SessionView, nowServerMs: number): WaitSummary | null`. `loadingTotal` удаляем.

Части (мс; `"unknown"` или `"overHour"`): очередь → установка → запуск, как в спеке. Установка известна только
на `downloading` (≥ 10 с и ≥ 1 %: `e·(100−p)/p` + норма `moving`), `moving`/`space`/`publishing` (остаток нормы
текущего этапа; у `moving` без общего хранилища — только он). Любой `overHour` → «больше часа», иначе любой
`unknown` → «считаем…», иначе сумма ≤ 0 → «почти готово», иначе `ceil(ms/60000)`, минимум 1.

- [ ] Тесты (`describe("wait summary")`): очередь eta 5 + норма запуска 100 с → `≈ 7 мин`; облако 30 с назад →
  `≈ 4 мин` (90 с + 100 с); облако 3 мин назад → `≈ 2 мин`; eta null → `считаем…`; 61 → `больше часа`;
  `installExpected` в очереди → `считаем…`; скачивание 50 % за 60 с → `≈ 3 мин` (60 + 15 + 100 с);
  скачивание 5 с → `считаем…`; запуск дольше нормы → `почти готово`; `timing: null` → null;
  `waited` от `createdAt`. Рендер: крупная строка и `вы ждёте` под названием; старые `Запуск идёт…`/`Установка идёт…`
  заменить.
- [ ] Реализация + вывод в `LoadingScreen.tsx` (крупно `text-lg font-semibold`, мелко как было).
- [ ] `bun run test` в `apps/web`, `bun run check`, `bun run fmt:check` — чисто. Коммит.
