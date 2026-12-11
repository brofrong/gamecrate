# Архив облачных серверов — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** на вкладке «Серверы» видны только существующие серверы, удалённые облачные — в свёрнутом блоке «Архив (N)».

**Architecture:** фильтр на стороне api (`listWorkers`, `adminCloudGet`), число архива в `AdminCloudView`, список архива — отдельный ленивый RPC `admin.cloud.archive`. Веб: блок `CloudArchive` во вкладке `WorkersTab`.

**Tech Stack:** Bun, Effect 4, drizzle, React, `@effect/atom-react`, bun test + happy-dom.

**Spec:** `docs/superpowers/specs/2026-12-11-admin-server-archive-design.md`

## Global Constraints

- Правила `CLAUDE.md`: импорт только из корня пакетов, комментарии на русском и только «почему», без `any`.
- Миграций нет, данные не меняются.
- Архив — последние 100 по `deletedAt desc`.
- Проверки: `bun run check`, `bun run lint`, `bun run fmt:check`, тесты `apps/api` (`bun run test -- --timeout=30000`) и `apps/web` (`bun run test`).

## Review Focus

- Воркер с двумя строками `cloud_servers` (старая `deleted` + новая живая с тем же `workerId`) — виден в списке.
- Воркер облачного сервера в `failed` или `deleting` — виден (в списке и в таблице облака).
- Архивный воркер, который всё же прислал статистику (`online`) — виден.
- Сервер в `deleted` без `workerId` (не дожил до enroll) — в архиве есть, в списке воркеров ничего не ломает.
- Архив пуст — блок «Архив» не показываем (или показываем «Архив (0)» без раскрытия — без падения).

---

### Task 1: api — фильтр списков, число и RPC архива

**Files:**
- Modify: `packages/db/src/cloud.ts` (рядом с `cloudWorkerIds`)
- Modify: `apps/api/src/admin/workers.ts` (`listWorkers`)
- Modify: `apps/api/src/admin/cloud.ts` (`adminCloudGet`, новая `adminCloudArchive`)
- Modify: `packages/rpc/src/admin/cloud.ts` (`AdminCloudView.archivedCount`, `AdminCloudArchiveServer`, RPC `archive`)
- Modify: `apps/api/src/admin/rpc.ts` (обработчик `"admin.cloud.archive"`)
- Test: `apps/api/test/admin/workers.test.ts`, `apps/api/test/admin/cloud.test.ts`

**Interfaces:**
- Produces: `archivedCloudWorkerIds(): Effect<ReadonlySet<string>, never, Db>` в `@cg/db` — `workerId` строк `cloud_servers` в `deleted`, у которых нет строки с тем же `workerId` в `LIVE_CLOUD_STATES`, `deleting` или `failed`.
- Produces: `AdminCloudView.archivedCount: Schema.Int` — число строк `cloud_servers` в `deleted`.
- Produces: RPC `admin.cloud.archive` без payload, `success: Schema.Array(AdminCloudArchiveServer)`, где `AdminCloudArchiveServer = { id, name, workerId: NullOr(String), createdAt: String, readyAt: NullOr(String), deletedAt: String, error: NullOr(String) }`.

- [ ] **Step 1: Тесты (падают)**
  - `workers.test.ts`: «воркер удалённого облачного сервера не показывается» — воркер `sel-old` (не в сети) + `cloud_servers` `deleted` → `listWorkers` без `sel-old`; свой воркер `own` без строк облака и не в сети — есть.
  - там же: «воркер с новой живой строкой облака виден», «воркер в сети виден, даже если его сервер удалён», «воркер сервера в failed виден».
  - `cloud.test.ts`: «adminCloudGet не возвращает удалённые серверы и считает архив» — строки `ready`, `failed`, `deleted`×2 → `servers` = 2 (без `deleted`), `archivedCount === 2`.
  - там же: «adminCloudArchive — удалённые по deletedAt desc, не больше 100» — 101 строка `deleted` → длина 100, первая с наибольшим `deletedAt`.
- [ ] **Step 2:** `cd apps/api && bun run test -- --timeout=30000 test/admin/workers.test.ts test/admin/cloud.test.ts` — FAIL.
- [ ] **Step 3:** реализовать по Interfaces; в `listWorkers` исключать `id ∈ archivedCloudWorkerIds` только если воркер не `online`; в `adminCloudGet` убрать ветку «deleted за 7 дней».
- [ ] **Step 4:** тесты из шага 2 — PASS; `bun run check` из корня — чисто.
- [ ] **Step 5:** commit `feat(api): архив удалённых облачных серверов в админке`.

### Task 2: web — блок «Архив (N)»

**Files:**
- Create: `apps/web/src/features/admin/CloudArchive.tsx`
- Modify: `apps/web/src/features/admin/rpc.ts` (`adminCloudArchiveAtom = Api.query("admin.cloud.archive", …)` без опроса)
- Modify: `apps/web/src/features/admin/WorkersTab.tsx` (блок после списка серверов, `archivedCount` из `adminCloudAtom`)
- Test: `apps/web/test/features/admin/workersTab.test.tsx` (или новый `cloudArchive.test.tsx`)

**Interfaces:**
- Consumes: `AdminCloudView.archivedCount`, RPC `admin.cloud.archive` из Task 1.
- Produces: `CloudArchive({ count: number, now: number })`.

- [ ] **Step 1: Тесты (падают)** — «Архив свёрнут, показывает число и не запрашивает список»; «по клику грузит список: имя, создан, удалён, прожил „1 ч 38 мин“, ссылка „логи“ с `cloud`/`worker` и интервалом»; «count 0 — блока нет».
- [ ] **Step 2:** `cd apps/web && bun run test test/features/admin/` — FAIL.
- [ ] **Step 3:** реализовать; формат дат и длительности — `adminFormat.ts` (`formatDuration`), ссылка — `logsLink({ cloud: name, worker: workerId }, createdAt, deletedAt)` как в `CloudServersList`.
- [ ] **Step 4:** тесты — PASS; `bun run check`, `bun run lint`, `bun run fmt` до чистого `bun run fmt:check`.
- [ ] **Step 5:** commit `feat(web): блок «Архив» удалённых облачных серверов`.
