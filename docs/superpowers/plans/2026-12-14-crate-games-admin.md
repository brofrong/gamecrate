# Игры «Из ящика» из админки — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** админ заводит игру «Из ящика» в админке (карточка, картинки, архив Linux-сборки), пакет
лежит в S3 и сам раскладывается на свои серверы, облачные серверы и в общую библиотеку.

**Architecture:** api принимает архив частями в S3 multipart (бакет `cg-own-games`), считает
SHA-256 и делает версию текущей; карточка и картинки — в базе и S3, `/own-games/<appId>/<file>`
отдаёт api. Оркестратор (`ownGames/OwnGamePlacer`) сверяет таблицу копий с местами и шлёт агентам
`PlaceOwnGame` с подписанной ссылкой GET; агент качает, проверяет, распаковывает рядом и
переименовывает. Место в общей библиотеке выдаёт существующий `installs/SharedLibrary.grantSpace`.

**Tech Stack:** Bun 1.4, Effect 4.2.1, drizzle rc.6 / Postgres, `Bun.S3Client` + `aws4fetch` (multipart),
React + TanStack Router, bun:test + happy-dom.

**Spec:** `docs/superpowers/specs/2026-12-14-crate-games-admin-design.md`

## Global Constraints

- Форматы архива: `.tar.gz`, `.tar.zst`, `.zip`; лимит 100 ГиБ (`OWN_ARCHIVE_MAX_BYTES = 100 * 1024 ** 3`);
  часть 64 МиБ (`OWN_UPLOAD_PART_BYTES = 64 * 1024 ** 2`), части по одной, каждую можно повторить.
- Картинки JPEG: обложка 600×900, шапка 920×430, большая шапка 1920×620, скриншоты 1920×1080; обрезка по центру.
- `version` даёт сервер: `"1"`, `"2"`, … (`seq` + 1); импорт SoH сохраняет `"9.3.1-1"`.
- `appId` новой игры = `max(app_id в games, OWN_APP_ID_MIN - 1) + 1`. `slug` — транслит названия,
  `OwnGameSlug`, правится только в форме создания, уникален.
- Пакет на месте: `GAMES_DIR/<slug>/<version>/` или `<SHARED_LIBRARY_DIR>/own-games/<slug>/<version>/`, в корне
  исполняемый `run`. Временные каталоги агента: `GAMES_DIR/.place-<copyId>`, `<shared>/own-games/.staging/<copyId>`,
  архив — `SCRATCH_DIR/.own-<copyId>.archive`.
- Ключи бакета пакетов — только у api и оркестратора на главном; агент получает подписанную GET-ссылку (6 ч).
- ROM в S3/базу/логи не попадает; сервер архивы на ROM не сканирует (проверка остаётся в `add-game.sh`).
- Пакеты «Из ящика» не вытесняются LRU; `SHARED_RESERVE_BYTES` учитывает и их.
- Порядок выкладки: оркестратор раньше агентов; новые поля протокола — `Schema.optional`.
- Неопубликованную игру запускает только админ (роль на момент запуска); игрокам — 404 и ничего в списках.
- Тексты UI: «Свои сборки», «Добавить игру», «Новая версия», «Продолжить», «Повторить», «Удалить игру»,
  «Открыта игрокам», «Скрыта от игроков», «N из M мест».
- Правила репозитория (`CLAUDE.md`): Effect-сервисы `Context.Service`, ошибки БД — `orDie`, без `any`,
  комментарии по-русски и только «почему», миграции только `bunx drizzle-kit generate`, версии точные,
  коммиты `тип(область): …` + `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

- Обрыв на середине загрузки и повтор той же части (или закрытая вкладка → «Продолжить» с тем же файлом):
  часть перезаписывается, лишних частей нет, итоговый SHA-256 = SHA-256 файла.
- Агент перезапустился или потерял связь во время раскладки: на диске нет «полупакета» с `run` по
  целевому пути, `.place-*`/`.staging/<id>` убраны, оркестратор повторяет команду.
- Архив с одной папкой верхнего уровня **и** с `run` внутри неё; архив без `run` и с пустой командой —
  копия `failed` «нет файла запуска», а не пакет без `run`.
- Новая версия, пока на старой идёт сессия: старая не удаляется, пока слот держит сессия этой игры.
- Общая библиотека почти полна: раскладка ждёт место и не выходит за `SHARED_RESERVE_BYTES` вместе с
  идущими установками Steam/EGS.

---

### Task 1: схема и репозиторий в `@cg/db`

**Files:**
- Modify: `packages/db/src/schema/library.ts` (`ownGames`), Create: `packages/db/src/schema/ownGamePackages.ts`
  (и реэкспорт в `schema/index.ts`), `packages/rpc/src/literals.ts` (списки состояний)
- Create: `packages/db/src/ownGamePlaces.ts`; Modify: `packages/db/src/ownGames.ts`, `packages/db/src/index.ts`
- Migration: `packages/db/migrations/<ts>_own_game_packages/` (генерирует drizzle-kit)
- Test: `packages/db/test/ownGames.test.ts`, Create: `packages/db/test/ownGamePlaces.test.ts`,
  `packages/db/test/ownGameFixture.ts` (экспорт из `@cg/db/test`)

**Interfaces — Produces:**
- `literals.ts`: `ownVersionStates = ["uploading","ready","failed"] as const`,
  `ownCopyStates = ["placing","ready","failed","removing"] as const`, `ownArchiveFormats = ["tar.gz","tar.zst","zip"] as const`.
- `own_games` + колонки: `description text not null default ''`, `controls jsonb not null default '[]'`
  (`OwnGameControl[]`), `source jsonb null` (`{label,url}`), `cover/header/hero text null` (имя файла в S3),
  `screenshots jsonb not null default '[]'` (имена файлов), `deletingAt timestamptz null`; `version` становится
  nullable (у новой игры до первой готовой версии текущей нет).
- `own_game_versions`: `id uuid pk`, `appId → own_games cascade`, `seq int`, `version text`, `objectKey text`,
  `format text enum ownArchiveFormats`, `fileName text`, `sizeBytes bigint(number)`, `sha256 text null`,
  `command text not null default ''`, `state enum ownVersionStates`, `s3UploadId text null`,
  `uploadedAt timestamptz null`, `error text null`, `createdAt`; уникальны `(appId, seq)` и `(appId, version)`.
- `own_game_copies`: `id uuid pk`, `versionId → own_game_versions cascade`, `place text` (`"shared"` или `workers.id`),
  `state enum ownCopyStates`, `error text null`, `spaceBytes bigint null`, `spaceRequestedAt`, `spaceGrantedAt`
  `timestamptz null`, `updatedAt`; уникален `(versionId, place)`. `export const SHARED_PLACE = "shared"`.
- `ownGames.ts`: `nextOwnAppId(): Effect<number, never, Db>`; `OwnGameRow` + `version: string | null`,
  `deletingAt: Date | null`; `syncOwnGames` удаляется (заменяет его импорт в Task 4).
- `ownGamePlaces.ts` (общий для api и оркестратора):
  - `currentOwnPackages(): Effect<ReadonlyArray<CurrentOwnPackage>, never, Db>` —
    `{appId, slug, versionId, version, objectKey, format, sizeBytes, sha256, command}` для игр без `deletingAt`
    с готовой текущей версией.
  - `ownCopies(): Effect<ReadonlyArray<OwnCopyRow>, never, Db>` — все копии с `appId, slug, version, place, state, error, spaceBytes, spaceGrantedAt`.
  - `upsertCopy(versionId, place, state, error?)`, `setCopyState(copyId, state, error?)`, `deleteCopy(copyId)`,
    `requestCopySpace(copyId, bytes, now)`, `grantCopySpace(copyId, now)`.
  - `pendingCopySpace()` / `grantedCopyBytes()` — для учёта места (Task 10).
- `@cg/db/test`: `seedOwnGame(opts: {appId?, slug, name, version?, published?, card?}): Effect<number, never, Db>`
  — вставляет `games`, `own_games` и готовую версию.

- [ ] **Step 1:** тесты `ownGamePlaces.test.ts`: `currentOwnPackages` не отдаёт игру без готовой версии и игру с
  `deletingAt`; `upsertCopy` дважды для того же места даёт одну строку; удаление версии каскадом убирает копии;
  `nextOwnAppId` = `1900000000` на пустой базе и `max+1` после SoH. В `ownGames.test.ts` убрать тесты `syncOwnGames`.
- [ ] **Step 2:** `cd packages/db && bun run test -- --timeout=30000` — FAIL (нет функций/таблиц).
- [ ] **Step 3:** схема, `cd packages/db && bunx drizzle-kit generate --name own_game_packages`, функции, фикстура.
- [ ] **Step 4:** тесты `packages/db` — PASS; `bun run check` покажет места, где жил `syncOwnGames` (их чинит Task 4).
- [ ] **Step 5:** коммит `feat(db): версии и копии пакетов игр «Из ящика»`.

### Task 2: контракты `@cg/rpc`

**Files:** Create `packages/rpc/src/admin/ownGames.ts`; Modify `packages/rpc/src/admin/index.ts`,
`packages/rpc/src/admin/games.ts`, `packages/rpc/src/ownGames.ts`, `packages/rpc/src/library.ts`,
`packages/rpc/src/agent.ts`; Test `packages/rpc/test/ownGames.test.ts`, `packages/rpc/test/agent.test.ts` (если есть, иначе новый `packages/rpc/test/agentOwnGames.test.ts`).

**Interfaces — Produces:**
- `ownGames.ts`: `OWN_ARCHIVE_MAX_BYTES`, `OWN_UPLOAD_PART_BYTES`, `OwnArchiveFormat`, `OwnGameCommand`
  (строка ≤ 512, путь без ведущего `/` и без `..`, допускается пустая), `OwnGameImages {cover, header, hero: NullOr(String), screenshots: Array(String)}`,
  `OWN_IMAGE_SIZES = {cover:[600,900], header:[920,430], hero:[1920,620], screenshot:[1920,1080]}`,
  `ownArchiveFormatOf(fileName): OwnArchiveFormat | undefined`. `OwnGameInfo.source` → `NullOr`, + `published: Boolean`.
  `OwnGameManifest` остаётся только для импорта (Task 4).
- `library.ts`: `LibraryEntry` + `hidden: Schema.optional(Schema.Boolean)`.
- `admin/ownGames.ts` (методы — в конец `AdminRpcs`):
  - `admin.ownGames.get {appId} → AdminOwnGameDetail | "notFound"` — карточка, требования, версии
    (`{id, version, state, sizeBytes, fileName, uploadedParts, createdAt, error}`), копии (`{id, version, place, placeName, state, error}`).
  - `admin.ownGames.create {name, slug} → {appId} | "slugTaken"`; `admin.ownGames.saveCard {appId, name, description,
    controls, source, images: OwnGameImages} → "ok" | "notFound"`.
  - `admin.ownGames.startUpload {appId, fileName, sizeBytes, command} → {versionId, partBytes} | "notFound" | "tooLarge" | "badFormat"`;
    `admin.ownGames.uploadStatus {versionId} → {parts: Array(Int), partBytes, sizeBytes, fileName} | "notFound"`;
    `admin.ownGames.completeUpload {versionId} → "ok" | "missingParts" | "notFound"`; `admin.ownGames.cancelUpload {versionId} → "ok"`.
  - `admin.ownGames.retryCopy {copyId} → "ok" | "notFound"`; `admin.ownGames.delete {appId} → "ok" | "notFound"`.
- `admin/games.ts`: `AdminOwnGame` + `copiesReady: Int`, `copiesTotal: Int`, `copiesFailed: Int`, `uploading: Boolean`;
  поле `version` → `NullOr`.
- `agent.ts`:
  - `AgentCommand` + `PlaceOwnGame {copyId, slug, version, url, sizeBytes, sha256, format, command, target: Literals(["local","shared"])}`,
    `GrantOwnGameSpace {copyId}`, `RemoveOwnGame {copyId, slug, version, target}`.
  - `AgentReport` + `OwnGameNeedsSpace {copyId, sizeBytes}`, `OwnGamePlaced {copyId}`, `OwnGamePlaceFailed {copyId, reason}`,
    `OwnGameRemoved {copyId}`, `OwnGameRemoveFailed {copyId, reason}`.
  - `OWN_GAMES_CAPABILITY = "own-games-place"` в `AgentConnect.capabilities`: оркестратор шлёт команды только таким агентам.

- [ ] **Step 1:** тесты: `ownArchiveFormatOf("Game.TAR.GZ") === "tar.gz"`, `"x.tgz"` → undefined, `"x.zip"` → `"zip"`;
  `OwnGameCommand` отвергает `/bin/sh`, `../x`, принимает `""`, `"bin/game --fullscreen"`; `PlaceOwnGame` с
  `target:"shared"` декодируется; старые тесты про `games/soh/game.json` переписать на объект в тесте.
- [ ] **Step 2:** `cd packages/rpc && bun test` — FAIL.
- [ ] **Step 3:** схемы и методы (порядок методов `AdminRpcs` — новые в конец, комментарий в `index.ts:51`).
- [ ] **Step 4:** `cd packages/rpc && bun test` — PASS. Коммит `feat(rpc): контракты игр «Из ящика» из админки`.

### Task 3: хранилище пакетов в api (`PackageStore`)

**Files:** Create `apps/api/src/ownGames/PackageStore.ts`, `apps/api/src/ownGames/s3Xml.ts`; Modify
`apps/api/src/config.ts` (`ownGamesStoreConfig`), `apps/api/package.json` (`aws4fetch` точной версией,
`bun add aws4fetch --exact`); Test `apps/api/test/ownGames/packageStore.test.ts`.

**Interfaces — Produces:**
- Конфиг (отдельно от `appConfig`, как `desktopConfig`): `OWN_GAMES_S3_ENDPOINT` (умолч. `http://cg-rustfs:9000`),
  `OWN_GAMES_S3_BUCKET` (умолч. `cg-own-games`), `OWN_GAMES_S3_ACCESS_KEY`/`SECRET_KEY` (`Redacted`, пара или ничего).
- `class PackageStore extends Context.Service<PackageStore, Shape>()("@cg/api/PackageStore")`, `layer`, `none`
  (все методы `die("не настроено")`), `test(map)` — в памяти. Shape:
  - `createUpload(key): Effect<string>` (uploadId), `putPart(key, uploadId, n, bytes: Uint8Array): Effect<void>`,
    `listParts(key, uploadId): Effect<ReadonlyArray<{n: number; size: number; etag: string}>>` (с пагинацией),
    `complete(key, uploadId, parts)`, `abort(key, uploadId)`, `staleUploads(olderThan: Date): Effect<ReadonlyArray<{key, uploadId}>>`.
  - `hash(key): Effect<{sha256: string; sizeBytes: number}>` — потоком через `Bun.CryptoHasher`.
  - `putObject(key, bytes, type)`, `getObject(key): Effect<Response | undefined>`, `deleteObject(key)`, `deletePrefix(prefix)`.
- Ключи: `packages/<appId>/<versionId>.<format>`, `images/<appId>/<sha256[0..16]>.jpg` (`packageKey`, `imageKey`).
- Ошибки S3 — дефекты (`orDie`), отсутствие объекта — `undefined`.
- multipart — подпись `aws4fetch` (`AwsClient`, `service:"s3"`, path-style); `s3Xml.ts`: `xmlValues(xml, tag): string[]`,
  разбор `UploadId`, `Part{PartNumber,ETag,Size}`, `Upload{Key,UploadId,Initiated}`, `IsTruncated`/`NextPartNumberMarker`.

- [ ] **Step 1:** тесты `s3Xml` на образцах ответов S3 (ListParts с `IsTruncated=true`, ListMultipartUploads, CompleteMultipartUpload body
  с частями по возрастанию); тест `PackageStore.layer` с подменённым `fetch` (`Context.Reference` `S3Fetch`):
  `putPart` шлёт `PUT …?partNumber=3&uploadId=u1` с `Authorization` `AWS4-HMAC-SHA256`; `listParts` проходит две страницы;
  `test(map)` — `hash` даёт SHA-256 содержимого.
- [ ] **Step 2:** `cd apps/api && bun run test -- --timeout=30000 test/ownGames` — FAIL.
- [ ] **Step 3:** реализация (чтение/запись целых объектов — `Bun.S3Client` как в `DesktopReleases.ts`).
- [ ] **Step 4:** PASS. Коммит `feat(api): хранилище пакетов игр в S3`.

### Task 4: карточка из базы, картинки из S3, импорт SoH

**Files:** Create `apps/api/src/ownGames/{OwnGamesAdmin.ts, imagesRoute.ts, legacyImport.ts, slug.ts}`;
Modify `apps/api/src/library/{OwnGameCatalog.ts → удалить, OwnGamesRepo.ts, GameService.ts}`, `apps/api/src/admin/{games.ts, rpc.ts}`,
`apps/api/src/{main.ts, http.ts, bodyLimit.ts}`, `apps/api/src/brand/route.ts` (`isReservedPath` + `/own-games/`),
`apps/web/{build.ts, dev.ts}`, удалить `apps/web/scripts/ownGameAssets.ts`; все тесты api, где был `OwnGameCatalog`
(`grep -rl OwnGameCatalog apps/api/test`); Test: `apps/api/test/ownGames/{admin.test.ts, imagesRoute.test.ts, legacyImport.test.ts, slug.test.ts}`.

**Interfaces:**
- Consumes: Task 1 (`nextOwnAppId`, `seedOwnGame`), Task 2 (`admin.ownGames.get/create/saveCard/delete`), Task 3 (`PackageStore`).
- Produces:
  - `slugFromName(name): string` — транслит ГОСТ-подобный (а→a, ж→zh, х→kh, ц→ts, ч→ch, ш→sh, щ→shch, ы→y, э→e, ю→yu, я→ya, ъ/ь→''),
    всё не `[a-z0-9]` → `-`, схлопнуть, обрезать до 32, пусто → `game`.
  - `OwnGamesRepo.ownGameCard(appId, {includeHidden}): Effect<OwnGameCard | undefined, never, Db>`; `GameService` строит `GameView.own`
    из неё (картинки → `ownGameAssetUrl(appId, file)`), `published` в `OwnGameInfo`.
  - `PUT /api/admin/own-games/:appId/images` (тело JPEG ≤ 8 МиБ, сессия-кука + роль admin, иначе 403) → `{file}`;
    `GET /own-games/:appId/:file`: `cover.jpg|header.jpg|hero.jpg` → текущий файл из `own_games`, `Cache-Control: public, max-age=300`;
    `<16 hex>.jpg` → `public, max-age=31536000, immutable`; иначе 404. `requireAdmin(request)` в `apps/api/src/admin/rawAuth.ts`.
  - `saveCard` удаляет из S3 картинки игры, на которые карточка больше не ссылается.
  - `admin.ownGames.delete` ставит `deletingAt = now`, `published = false` (дальше — оркестратор, Task 9).
  - `admin.ownGames.retryCopy` = `failed → placing`, `error = null` (дальше — оркестратор). `get` отдаёт копии с именем места
    (`workers.name` или «Общая библиотека»). `listOwnGames` считает `copiesReady/Total/Failed` по текущей версии и `uploading`.
  - `importLegacyOwnGames(dir)` при старте api (вместо `OwnGameCatalog.fromDir`): для каждого `games/*/game.json`, у которого
    в `own_games` нет `cover`, — карточка, требования (`onConflictDoNothing`), картинки в S3, `own_games` (appId из манифеста,
    `published` не трогает). Ничего не снимает с публикации. Без `OWN_GAMES_S3_*` — пропуск с предупреждением.
- В dev (`apps/web/dev.ts`) `/own-games/*` проксируется в api; сборка web больше не копирует картинки.

- [ ] **Step 1:** тесты: `slugFromName("Сборка куба 2") === "sborka-kuba-2"`, `"Ёжик!!"` → `"yozhik"`, `"!!!"` → `"game"`;
  admin: `create` → appId `1900000000`, повтор slug → `"slugTaken"`, игрок → `Forbidden`; `saveCard` + `get` возвращают поля;
  `retryCopy` у `failed` → `placing` без ошибки; список: 2 копии `ready` из 3 мест текущей версии → `copiesReady 2, copiesTotal 3`;
  imagesRoute: игрок → 403, админ → `{file}` вида `^[0-9a-f]{16}\.jpg$`, `GET /own-games/<id>/cover.jpg` после `saveCard` отдаёт байты
  с `max-age=300`, хешированное имя — `immutable`, чужой файл — 404; legacyImport: SoH из временного каталога с `game.json`+`site/`
  создаёт карточку и 6 картинок, повторный запуск ничего не меняет, опубликованность не трогает;
  `rpc.ownGames.test.ts`: `GameView.own.published === true`, `source === null` у игры без ссылки.
- [ ] **Step 2:** `cd apps/api && bun run test -- --timeout=30000` — FAIL.
- [ ] **Step 3:** реализация; из тестовых слоёв убрать `OwnGameCatalog`, данные — `seedOwnGame`.
- [ ] **Step 4:** тесты api, `cd apps/web && bun run test`, `bun run check` — PASS. Коммит `feat(api): карточка и картинки игр «Из ящика» из базы и S3`.

### Task 5: загрузка архива и проверка версии

**Files:** Create `apps/api/src/ownGames/{uploads.ts, uploadRoute.ts, PackageVerifier.ts, cli.ts}`; Modify
`apps/api/src/bodyLimit.ts`, `apps/api/src/http.ts`, `apps/api/src/main.ts`, `apps/api/src/admin/rpc.ts`;
Test `apps/api/test/ownGames/{upload.test.ts, packageVerifier.test.ts}`, `apps/api/test/bodyLimit.test.ts`.

**Interfaces:**
- Consumes: Task 3 `PackageStore`, Task 1 таблицы, Task 2 RPC `startUpload/uploadStatus/completeUpload/cancelUpload`.
- Produces:
  - `startUpload`: формат по имени (`ownArchiveFormatOf`), `sizeBytes ≤ OWN_ARCHIVE_MAX_BYTES`, строка версии `uploading`
    (`seq = max+1`, `version = String(seq)`), `createUpload` → `s3UploadId`.
  - `PUT /api/admin/own-games/uploads/:versionId/parts/:n` — админ; `n` от 1 до `ceil(size/part)`; тело ровно `partBytes`
    (последняя — остаток), заголовок `x-cg-part-sha256` (hex) сверяется до записи; повтор той же части перезаписывает её.
    Ответ 204; неверный размер/хеш — 400; версия не `uploading` — 409.
  - `uploadStatus.parts` — номера из `listParts`; `completeUpload` при всех частях → `complete`, `uploadedAt = now`.
  - `PackageVerifier` (`Context.Service`, цикл 10 с): версии `uploading` с `uploadedAt` → `hash` → размер не совпал → `failed`,
    иначе `sha256`, `ready`, `own_games.version = version` (только если `seq` больше текущей готовой). Раз в час: `staleUploads(сутки назад)`
    → `abort`, версии → `failed` «Загрузка брошена». После рестарта api продолжает с того же места (состояние в базе).
  - `bodyLimit.ts`: исключение для `PUT` на `^/api/admin/own-games/(uploads/[0-9a-f-]+/parts/\d+|\d+/images)$`;
    маршруты сами ограничивают тело (часть ≤ 64 МиБ, картинка ≤ 8 МиБ).
  - `cli.ts add-version --slug <slug> [--version <v>] [--command <c>] --format <f> < архив` — читает stdin частями
    `OWN_UPLOAD_PART_BYTES`, пишет multipart, считает SHA-256 потоком, заводит версию сразу `ready` и делает текущей.
    Печатает `appId version sha256 size`. Без настроек S3 — выход 1 с текстом.

- [ ] **Step 1:** тесты (`PackageStore.test`): 3 части по `partBytes` (в тесте `partBytes` 1 КиБ через `Context.Reference` `UploadPartBytes`),
  повтор части 2 — `uploadStatus.parts` `[1,2]`; часть 2 с неверным хешем — 400; `completeUpload` без части 3 — `"missingParts"`;
  verifier: после complete версия `ready`, `sha256` = хеш склейки, `own_games.version === "1"`; вторая версия → `"2"`;
  брошенная загрузка старше суток → `failed`; `bodyLimit`: `PUT` 2 МиБ на путь части проходит, на `/rpc` — 413.
- [ ] **Step 2:** FAIL. **Step 3:** реализация. **Step 4:** тесты api PASS, `bun run check`.
- [ ] **Step 5:** коммит `feat(api): загрузка архивов игр «Из ящика» частями`.

### Task 6: админ запускает неопубликованную игру

**Files:** Modify `apps/api/src/session/SessionCommands.ts`, `apps/api/src/library/{GameService.ts, LibraryService.ts, OwnGamesRepo.ts}`,
`apps/orchestrator/src/sessions/queueConditions.ts`, `apps/orchestrator/src/scheduler/Scheduler.ts` (`lockQueueHead`, ветка своей игры ~673-690);
Test `apps/api/test/library/rpc.ownGames.test.ts`, `apps/orchestrator/test/scheduler/scheduler.test.ts`, `apps/orchestrator/test/cloud/cloudScaler.test.ts` (снимок очереди).

**Interfaces:**
- `queueConditions.ts`: `ownerAdmin: SQL` (`exists (select 1 from user where user.id = sessions.user_id and user.role = 'admin')`);
  `placeableGame = ownGamePublished or not ownGameRow or ownerAdmin`; у игры с `deletingAt` — не годна ни для кого.
- `Scheduler`: `lockQueueHead` отдаёт `ownerAdmin: boolean`, проверка `!row.published && !head.ownerAdmin` → пропуск.
- api: `startSession` получает роль (из `CurrentUser`); `ownsGame` для своей игры = опубликована или админ, и нет `deletingAt`.
  `GameService`: админ видит неопубликованную (`own.published = false`), игрок — `GameNotFound`.
  `LibraryService.ownEntries`: админу — все игры с текущей версией, неопубликованные с `hidden: true`. «Запускал недавно»,
  тренды и поиск — без изменений (только опубликованные).

- [ ] **Step 1:** тесты: игрок стартует неопубликованную → `"NotOwned"`, админ → сессия создана; админ получает страницу с
  `own.published === false`, игрок — `GameNotFound`; библиотека админа содержит запись с `hidden: true`, игрока — нет;
  планировщик: сессия админа на неопубликованную игру размещается, сессия игрока остаётся в очереди; игра снята с публикации,
  пока игрок в очереди → не стартует.
- [ ] **Step 2:** FAIL. **Step 3:** реализация. **Step 4:** тесты api и оркестратора PASS.
- [ ] **Step 5:** коммит `feat(api,orchestrator): админ запускает неопубликованную игру «Из ящика»`.

### Task 7: агент раскладывает и удаляет пакет

**Files:** Create `apps/agent/src/ownGames/{archive.ts, download.ts, OwnGamePlacer.ts}` (перенести `apps/agent/src/OwnGames.ts` в
`apps/agent/src/ownGames/scan.ts`, поправив импорты); Modify `apps/agent/src/{OrchestratorLink.ts, main.ts}`, `deploy/Dockerfile`
(`apt-get install -y --no-install-recommends zstd unzip`); Test `apps/agent/test/ownGames/{archive.test.ts, ownGamePlacer.test.ts}`,
`apps/agent/test/orchestratorLink.test.ts` (fake сервиса).

**Interfaces:**
- Consumes: Task 2 команды/отчёты, `ShareCommand`, `sharedPath`, `FreeSpace`, `hasFreeSpace`, `AgentConfig`.
- Produces:
  - `archive.ts`: `unpackedBytes(path, format): Effect<number, PlaceError>` (`tar -tv…` — сумма 3-й колонки; `unzip -Zt` — «… bytes uncompressed»);
    `unpackArgv(format, archive, dest): string[]` (`tar -xzf`, `tar --zstd -xf`, `unzip -q`); `runScript(command): string` —
    `#!/bin/sh\ncd "$(dirname "$0")/<dir>" && exec ./<file> <args> "$@"\n`.
  - `download.ts`: `downloadVerified(url, dest, {sizeBytes, sha256}): Effect<void, PlaceError>` — `fetch` потоком в файл с
    `Bun.CryptoHasher`; несовпадение — `PlaceError` «Пакет повреждён: размер/хеш не совпал».
  - `class OwnGamePlacer` (`@cg/agent/OwnGamePlacer`): `place(cmd: PlaceOwnGame)`, `grant(copyId)`, `remove(cmd: RemoveOwnGame)`,
    `reports: Queue<AgentReport>`; дедуп по `copyId` (идёт — игнор); при старте удаляет `GAMES_DIR/.place-*` и `SCRATCH_DIR/.own-*`.
  - Шаги `place`: целевой каталог уже есть с `run` → `OwnGamePlaced`; скачать в `SCRATCH_DIR/.own-<copyId>.archive`;
    `unpackedBytes`; local: свободно ≥ распакованное + `minFreeGb`, иначе `failed` «Мало места: нужно N ГБ»; shared: проверка
    маркера, `OwnGameNeedsSpace` и ждать `GrantOwnGameSpace`; распаковать в `stage/x` (local `GAMES_DIR/.place-<id>`,
    shared `own-games/.staging/<id>`, все команды через `share.run`); корень = единственная папка верхнего уровня, иначе `stage/x`;
    команда непустая → `run` из `runScript` (пишется в scratch и `cp` с правами 0755), пустая и нет исполняемого `run` →
    `failed` «В пакете нет файла запуска run»; файл из команды не найден → `failed` «Нет файла запуска <path>»;
    `mkdir -p <slug>`, `mv -T root target` (не вышло, но target есть → успех); `ensuring`: `rm -rf` stage и архива.
  - `remove`: `mv -T target <stage-dir>/trash-<copyId>` → `rm -rf`; цели нет → `OwnGameRemoved`.
  - `OrchestratorLink`: `reports` в outbox, `case` в `route`, `OwnGamePlaced/PlaceFailed/Removed/RemoveFailed` в `isTerminal`,
    `OWN_GAMES_CAPABILITY` в `capabilities`.

- [ ] **Step 1:** тесты (временные каталоги, `syncShare` из `test/installer/harness.ts`, локальный `Bun.serve` для ссылки):
  tar.gz с одной папкой `Game/` и `Game/run` → `<slug>/<version>/run` есть, `.place-*` нет; zip (skipIf нет `unzip`) с командой
  `bin/game --x` → `run` исполняемый и содержит `cd "$(dirname "$0")/bin" && exec ./game --x "$@"`; tar.zst (skipIf нет `zstd`);
  неверный sha256 → `OwnGamePlaceFailed`, целевого каталога нет; пустая команда без `run` → failed «нет файла запуска»;
  shared: `OwnGameNeedsSpace` с суммой размеров, без `grant` ничего не распаковано, после `grant` → `OwnGamePlaced` в `own-games/`;
  повтор той же команды во время работы — один отчёт; `remove` убирает каталог; старт сервиса удаляет оставшийся `.place-x`.
- [ ] **Step 2:** `cd apps/agent && bun run test -- --timeout=30000 test/ownGames` — FAIL.
- [ ] **Step 3:** реализация. **Step 4:** тесты агента PASS. Коммит `feat(agent): раскладка пакетов игр «Из ящика»`.

### Task 8: агент видит пакеты общей библиотеки

**Files:** Modify `apps/agent/src/WorkerMonitor.ts`, `apps/agent/src/ownGames/scan.ts`, `apps/agent/src/supervisor/{specs.ts, launch.ts, adopt.ts}`;
Test `apps/agent/test/workerMonitor.test.ts`, `apps/agent/test/supervisor/ownGame.test.ts`.

**Interfaces:**
- `scanSharedOwnGames(share, root): Effect<ReadonlyArray<OwnGamePackage>>` — `share.list` по `own-games/` и `<slug>/`, `share.exists(.../run)`;
  имена, не проходящие `OwnGameSlug`/`OwnGameVersion`, пропускаются.
- `WorkerMonitor`: `ownGames` = локальные ∪ общие (без повторов); общие — один фоновой скан (паттерн `sharedProbe` в `sharedFsInfo`),
  `timeoutOption(SHARED_PROBE_TIMEOUT)`; недоступно/таймаут → только локальные. Поле есть, если роль `worker` и есть `GAMES_DIR`
  **или** общая библиотека.
- `resolveOwnGameDir(config, pkg): Effect<Option<string>>` в `specs.ts`: локальный каталог есть → он, иначе `share.exists` в общей.
  `sessionSpec` получает готовый `ownGameDir: string` вместо вызова `ownGameSource`; `launch.ts` вызывает `resolveOwnGameDir`
  до спеки, нет — `failReasons.ownGameMissing`.

- [ ] **Step 1:** тесты: монитор с общей библиотекой `own-games/x/1/run` и локальным `soh/9.3.1-1` отдаёт оба; зависший `list`
  (fake `ShareCommand`, никогда не завершается) — через 5 с только локальные и следующий сэмпл не ждёт; сессия своей игры
  только в общей → bind `<shared>/own-games/x/1:/opt/cg-game:ro`; нигде нет → `Failed` с `ownGameMissing`.
- [ ] **Step 2:** FAIL. **Step 3:** реализация. **Step 4:** PASS. Коммит `feat(agent): пакеты «Из ящика» из общей библиотеки`.

### Task 9: оркестратор раскладывает копии

**Files:** Create `apps/orchestrator/src/ownGames/{OwnGamePlacer.ts, places.ts, PackageLinks.ts}`; Modify
`apps/orchestrator/src/{config.ts, main.ts}`, `apps/orchestrator/src/logs/DbLogger.ts` (маски новых ключей), `CLAUDE.md`
(слой `ownGames` → корень, `agents`; `scheduler` не трогаем); Test `apps/orchestrator/test/ownGames/{places.test.ts, ownGamePlacer.test.ts}`.

**Interfaces:**
- Consumes: Task 1 (`currentOwnPackages`, `ownCopies`, `upsertCopy`, …), Task 2 команды/отчёты, `AgentHub`, `sharedCloudWorkerIds`, `loadCloudSettings`.
- Produces:
  - Конфиг: `OWN_GAMES_S3_PUBLIC_ENDPOINT` (умолч. = `S3_PUBLIC_ENDPOINT`), `OWN_GAMES_S3_BUCKET` (`cg-own-games`),
    `OWN_GAMES_S3_ACCESS_KEY/SECRET_KEY` (Redacted, необязательные: без них раскладка выключена с одним предупреждением).
  - `PackageLinks` (`Context.Service`): `presign(objectKey): string` (GET, 6 ч, `Bun.S3Client.presign`), `deleteKeys(prefix)`; `test`.
  - `places.ts`: `ownPlaces(workers, hub, shared): ReadonlyArray<Place>` — чистая: `Place = {place: string; workerId: string; target: "local"|"shared"}`.
    Своё место — подключённый агент с `OWN_GAMES_CAPABILITY`, ролью `worker`, `stats.ownGames` присутствует и сервер не в общем режиме;
    общее — `"shared"`, если `sharedLibrary.enabled` или есть живой сервер общего режима; писатель — первый подключённый
    сервер общего режима с `sharedLibrary === "ready"` и capability, нет — место есть, но команда не уходит.
  - `OwnGamePlacer` (`handle(event)`, `tick(now)`, `layerWithoutLoops`, `layer`, цикл 5 с, `Semaphore(1)`, `delivered: Map<copyId, workerId>`
    сбрасывается на `Connected`/`Disconnected` агента):
    1. Для каждого места × текущий пакет: нет строки → `upsertCopy(placing)`; у своего места пакет уже в `stats.ownGames` → `ready`
       (так копия brofrong SoH становится готовой без скачивания); `placing` и не доставлено → `PlaceOwnGame` с `presign`.
    2. Копии не текущих версий (или игры с `deletingAt`) в `ready`/`failed`: место свободно (нет сессии этой `appId`, держащей слот,
       на этом воркере; для `shared` — ни на одном воркере) → `removing` + `RemoveOwnGame`; `failed` — просто удалить строку.
    3. Строки мест, которых больше нет в `workers`, удаляются.
    4. Версия не текущая и без копий → `PackageLinks.deleteKeys(objectKey)` и строка версии; игра с `deletingAt` без копий,
       версий и сессий → удалить `images/<appId>/`, `own_game_versions`, `own_games` (строка `games` остаётся ради истории сессий).
    - Отчёты: `OwnGamePlaced` → `ready`; `OwnGamePlaceFailed` → `failed` + причина (повтор только по «Повторить»);
      `OwnGameRemoved` → `deleteCopy`; `OwnGameRemoveFailed` → обратно `ready` + причина в `error`; `OwnGameNeedsSpace` → `requestCopySpace`.
  - Проверить, что облачный сервер без общего режима получает `GAMES_DIR` (`cloud/userData.ts`, `deploy/compose.worker.yaml`,
    `deploy/selectel/build-image.sh`); нет — добавить, иначе у него нет места для копии.

- [ ] **Step 1:** тесты `places`: свой воркер без `ownGames` в stats — не место; облачный общего режима — не своё место, но даёт `shared`;
  писатель — только `sharedLibrary: "ready"`. `OwnGamePlacer` (`makeFakeHub`, `connectWorker`, `DbTest`): новая версия → `PlaceOwnGame`
  каждому месту с `url` из `PackageLinks.test`; повторный `tick` не шлёт второй раз; переподключение — шлёт снова; worker уже
  сообщает пакет в stats → `ready` без команды; новая версия готова на месте → старая `RemoveOwnGame`, но не пока на этом воркере
  сессия этой игры держит слот; удаление игры: после `OwnGameRemoved` всех копий удалены объекты (`PackageLinks.test` видит префиксы)
  и строки; агент без capability команд не получает.
- [ ] **Step 2:** `cd apps/orchestrator && bun run test -- --timeout=30000 test/ownGames` — FAIL.
- [ ] **Step 3:** реализация, сервис в `Sessions` в `main.ts`. **Step 4:** PASS, `bun run check`.
- [ ] **Step 5:** коммит `feat(orchestrator): раскладка пакетов «Из ящика» по местам`.

### Task 10: место в общей библиотеке для пакетов

**Files:** Modify `apps/orchestrator/src/installs/{SharedLibrary.ts, SharedLibraryRepo.ts}`, `packages/db/src/sharedLibrary.ts` (`librarySpace`);
Test `apps/orchestrator/test/installs/sharedLibrary.test.ts`.

**Interfaces:**
- `SharedLibraryRepo.pendingSpace()` и `inFlightBytes()` включают копии `place = "shared"`, `state = "placing"` с `spaceRequestedAt` /
  `spaceGrantedAt` (`pendingCopySpace`, `grantedCopyBytes` из Task 1). Запрос копии идёт в `planSpace` в общей
  очереди с запросами установок (по времени запроса); `Grant` → `grantCopySpace` + `GrantOwnGameSpace{copyId}` писателю (агенту, приславшему `OwnGameNeedsSpace`).
- `librarySpace` без свежих stats вычитает и размеры готовых копий `shared` (`spaceBytes`).
- `evictionCandidates` не меняется (пакеты не вытесняются); уборка не начинается, пока есть копия `shared` в `placing` с грантом.

- [ ] **Step 1:** тесты: запрос копии 30 ГиБ при свободных 40 ГиБ и установке Steam в полёте 15 ГиБ → ждёт (20 ГиБ резерва);
  после завершения установки → `GrantOwnGameSpace`; копии не попадают в кандидаты вытеснения; повторный `tick` не шлёт грант дважды.
- [ ] **Step 2:** FAIL. **Step 3:** реализация. **Step 4:** тесты оркестратора PASS.
- [ ] **Step 5:** коммит `feat(orchestrator): пакеты «Из ящика» в учёте места общей библиотеки`.

### Task 11: облако поднимается под игру «Из ящика»

**Files:** Modify `apps/orchestrator/src/cloud/CloudScaler.ts:93-100` (убрать `lt(sessions.appId, OWN_APP_ID_MIN)` и импорт),
`packages/db/src/placement.ts:239` (убрать ранний `return false` для своих игр: облако годно, если игра с текущей версией и подходит
по требованиям), `apps/api/src/library/CloudRepo.ts` (если различает свои игры); Test `apps/orchestrator/test/cloud/cloudScaler.test.ts:1075`
(перевернуть), `packages/db/test/placement.test.ts`.

- [ ] **Step 1:** тесты: очередь своей игры при `min=0` создаёт сервер; `cloudCanServe` для своей игры с текущей версией — true,
  без текущей версии — false; `gameAvailable` своей игры без живых воркеров и с облаком — true.
- [ ] **Step 2:** FAIL. **Step 3:** правка. **Step 4:** тесты `packages/db`, оркестратора, api PASS.
- [ ] **Step 5:** коммит `feat(orchestrator): облачные серверы под игры «Из ящика»`.

### Task 12: админка — список и «Добавить игру»

**Files:** Create `apps/web/src/features/admin/ownGames/{AddOwnGameDialog.tsx, CardFields.tsx, ImagePicker.tsx, cropImage.ts,
upload.ts, ArchiveUpload.tsx, rpc.ts}`; Modify `apps/web/src/features/admin/{GamesTab.tsx, rpc.ts}`, `apps/web/test/moduleStubs.ts`;
Test `apps/web/test/features/admin/ownGames/{cropImage.test.ts, upload.test.ts, addOwnGame.test.tsx}`, `apps/web/test/features/admin/adminGames.test.tsx`.

**Interfaces:**
- Consumes: Task 2 RPC, Task 4 `PUT /api/admin/own-games/:appId/images`, Task 5 `PUT …/uploads/:versionId/parts/:n`.
- Produces:
  - `centerCrop(srcW, srcH, dstW, dstH): {sx, sy, sw, sh}`; `cropToJpeg(file, [w,h]): Promise<Blob>` (canvas, качество 0.88).
  - `uploadArchive(file, {versionId, partBytes, done: ReadonlySet<number>}, {onProgress, signal, put?}): Promise<void>` — части по
    одной, `x-cg-part-sha256` через `crypto.subtle`, повтор части до 5 раз с паузой 2/4/8/16 с; `put` подменяют тесты.
  - Список «Свои сборки»: обложка (`ownGameAssetUrl(appId,"cover.jpg")`), название, версия, «Открыта игрокам», «N из M мест»
    (есть `copiesFailed` — красным), запуски, активные сессии, «Загружается» при `uploading`; строка ведёт на страницу игры (Task 13).
  - «Добавить игру»: название → slug (`slugFromName` копией в web, правится), описание, «Управление» (строки + «Добавить строку»),
    ссылка на источник (необязательно), требования (умолчания как у SoH), 4 вида картинок с превью обрезки, команда запуска,
    файл архива с полосой. Порядок: `create` → картинки → `saveCard` → `startUpload` → части → `completeUpload`.
    Закрытая вкладка: страница игры показывает незавершённую версию с «Продолжить» (Task 13).

- [ ] **Step 1:** тесты: `centerCrop(4000,3000,600,900)` → `{sx:1000, sy:0, sw:2000, sh:3000}`; `centerCrop(1000,1000,1920,620)`
  → `{sx:0, sy:177.5, sw:1000, sh:≈322.9}`; `uploadArchive` при `done={1}` шлёт только 2 и 3, ошибка части 2 дважды — повторяет
  и доходит до конца, хеш части = SHA-256 её байтов; форма: пустое название — кнопка неактивна; «Сборка куба» → slug `sborka-kuba`;
  отправка вызывает `create`, `saveCard`, `startUpload` в этом порядке.
- [ ] **Step 2:** `cd apps/web && bun run test` — FAIL. **Step 3:** реализация. **Step 4:** PASS, `bun run check`.
- [ ] **Step 5:** коммит `feat(web): добавление игры «Из ящика» в админке`.

### Task 13: админка — страница игры

**Files:** Create `apps/web/src/features/admin/ownGames/{OwnGamePage.tsx, CopiesTable.tsx, VersionsList.tsx}`,
`apps/web/src/routes/adminOwnGame.tsx` (`/admin/own-games/$appId`); Modify `apps/web/src/main.tsx`, `features/admin/index.ts`;
Test `apps/web/test/features/admin/ownGames/ownGamePage.test.tsx`.

**Interfaces:** `admin.ownGames.get/saveCard/startUpload/uploadStatus/completeUpload/cancelUpload/retryCopy/delete`, `admin.games.setPublished`.
- Правка карточки и картинок (`CardFields`/`ImagePicker` из Task 12) — «Сохранить», без новой версии.
- «Новая версия» — `ArchiveUpload`; версия `uploading` без `uploadedAt` → «Продолжить»: выбрать тот же файл (имя и размер должны
  совпасть, иначе текст «Это другой файл»), дослать недостающие части; «Отменить загрузку».
- Копии: место (имя сервера или «Общая библиотека»), версия, состояние, ошибка, «Повторить» у `failed`.
- «Удалить игру» через `alert-dialog`; после удаления — назад к списку.

- [ ] **Step 1:** тесты: копия `failed` с ошибкой показывает текст и «Повторить» вызывает `retryCopy({copyId})`; версия в загрузке
  показывает «Продолжить»; файл с другим размером → «Это другой файл»; «Удалить игру» → подтверждение → `delete`.
- [ ] **Step 2:** FAIL. **Step 3:** реализация. **Step 4:** PASS. Коммит `feat(web): страница игры «Из ящика» в админке`.

### Task 14: витрина — скрытая игра и необязательный источник

**Files:** Modify `apps/web/src/features/library/{CratePage.tsx, game/OwnGamePanel.tsx, game/GamePage.tsx}`;
Test `apps/web/test/features/library/{cratePage.test.tsx, ownGamePanel.test.tsx}` (существующие или новые).

- [ ] **Step 1:** тесты: запись `hidden: true` в `/app/crate` с бейджем «Скрыта от игроков»; страница игры с `own.published === false` —
  тот же бейдж; `own.source === null` — блока источника нет.
- [ ] **Step 2:** FAIL. **Step 3:** реализация. **Step 4:** PASS. Коммит `feat(web): скрытые игры «Из ящика» видны админу`.

### Task 15: деплой, `add-game.sh`, документация

**Files:** Modify `deploy/compose.main.yaml` (env `OWN_GAMES_S3_*` у `cg-api` и `cg-orchestrator`, по умолчанию ключи RustFS),
`deploy/README.md` (бакет `cg-own-games` через `cg-rustfs-bucket`; nginx `location /api/admin/own-games/ { client_max_body_size 80m; }`;
правило жизненного цикла не нужно — брошенные загрузки убирает api), `deploy/add-game.sh`, Create `games/soh/build.json`
(`slug`, `binary`, `upstream`, `inputs` — поля сборки из `game.json`), `games/README.md`, `docs/architecture.md`, `docs/architecture/state-writers.md`
(кто пишет `own_game_versions`/`own_game_copies`); Test `deploy/test/addGame.test.ts` (если есть тесты скрипта — обновить).

- `add-game.sh <slug> --input …`: читает `build.json`, собирает пакет во временный каталог на сервере сборки (по умолчанию brofrong),
  проверка «пакет без ROM» прежняя, затем на сервере сборки
  `tar -C <pkg> -czf - . | ssh <main> docker exec -i cg-api bun apps/api/src/ownGames/cli.ts add-version --slug <slug> --format tar.gz`
  (`--main` по умолчанию srv5; нужен ssh с сервера сборки на главный — скрипт проверяет `ssh <main> true` заранее и подсказывает `ssh -A`).
  Раскладку в `GAMES_DIR` и `--rebuild` убрать.
- `game.json`/`site/` удаляются в Task 16 после импорта на проде (импорт при старте api читает их).

- [ ] **Step 1:** правки; `bash -n deploy/add-game.sh`, `bun test deploy/test`.
- [ ] **Step 2:** `bun run check`, `bun run lint`, `bun run fmt` до чистого `bun run fmt:check`, тесты всех затронутых пакетов
  (`packages/rpc`, `packages/db`, `apps/api`, `apps/orchestrator`, `apps/agent`, `apps/web`) — PASS.
- [ ] **Step 3:** коммит `chore(deploy): бакет пакетов и add-game.sh через загрузку версии`.

### Task 16: переезд SoH (только с OK владельца, после выкладки)

Не код, а runbook; каждое действие на srv5/brofrong — с подтверждения владельца.

- [ ] Бакет: `docker compose run --rm -e BUCKET=cg-own-games cg-rustfs-bucket`; nginx-location из Task 15.
- [ ] Выкладка: сначала api и оркестратор (карточка SoH импортируется при старте, `/own-games/1900000001/cover.jpg` отдаёт api), потом агенты.
- [ ] Пакет: на brofrong `tar -C /raid/cloud-gaming/games/soh/9.3.1-1 -czf - . | ssh srv5 docker exec -i cg-api bun apps/api/src/ownGames/cli.ts add-version --slug soh --version 9.3.1-1 --command '' --format tar.gz`
  (если у brofrong нет ssh на srv5 — `ssh -A`). Проверить: копия brofrong в админке `ready` без скачивания.
- [ ] Включить общий режим (по решению владельца) — копия `shared` раскладывается; запуск SoH на облачном сервере.
- [ ] Коммит `chore(games): карточка SoH живёт в базе` — удалить `games/soh/game.json`, `games/soh/site/`, `legacyImport.ts`,
  `OWN_GAMES_DIR` из конфига api; обновить память `project-free-games.md`.

---

## Итог исполнения

Задачи 1–15 сделаны субагентами с ревью после каждой. Финальное ревью всей ветки: 0 критичных,
1 важная, 11 мелких проблем. Важную (`I1`) и мелкие M1, M2, M4, M6, M8, M10 починили одним раундом,
повторное ревью чистое. Проверки на последнем коммите:

- `check` 8/8, `lint`, `fmt:check` (и на Bun 1.4.5) чистые;
- тесты: api 694/0, orchestrator 593/0, agent 728/0, web 1056/0, deploy/test 38/0.

Задача 16 (перенос SoH на проде) не начата: она ждёт решения владельца.

### Отложено (follow-up)

**Загрузка и api**

- `uploadStatus` падает «Сервер не ответил», если multipart в S3 уже нет. Нужен HEAD объекта:
  при совпадении размера записать `uploadedAt`. Тот же HEAD чинит 500 у `completeUpload` после
  сбоя между complete в S3 и записью в БД.
- Гонка первичного ключа `appId` в `createOwnGame` даёт 500.
- `saveCard` падает, если после коммита не удалась уборка картинки в S3.
- Проверщик бесконечно повторяет сбойный хеш.
- `placeName` отдаёт id воркера вместо имени.
- CLI оставляет объект-сироту, если БД упала после complete.
- CLI `add-version` не входит в лимит «2 части в памяти». Это одна лишняя часть, около 64 МиБ.
- Поздняя часть или гонка с complete даёт 500 вместо 409.

**Раскладка**

- Гонка версии между `eligibleWorkers` и перепроверкой под `FOR SHARE` (`Scheduler.ts`).
- Общая копия «уже на месте» после смены писателя остаётся без `spaceBytes`.
- Писателем общей копии может стать сервер в draining.
- Копия в `placing` на сервере, который ушёл в draining, не пересылается до конца draining.
- `trash-<copyId>-*` в `.staging` не убираются. При старте `.staging` не подметается.
- Локальный `requireSpace` работает вне `unpackLock`.
- `mv -T` на NFS прерывается удалением.
- `chmod` идёт через симлинк.
- `run` без права исполнения называется «нет файла запуска».
- Копия, которая никогда не влезет, ждёт вечно, и в админке это не видно.
- Локальная копия `ready`, у которой пропал пакет, заново не раскладывается.
- Общие пакеты мигают, если скан идёт дольше 5 с (нет кеша последнего хорошего списка).

**Админка (web)**

- `OwnGamePage.tsx` занимает 677 строк, `AddOwnGameDialog` около 450: стоит разбить.
- Сырые тексты ошибок.
- Ответ 400 (хеш или размер части) не повторяется.
- Нет отмены при уходе со страницы.
- Утекают object URL картинок.
- Команда новой версии не подставляется заранее.
- У `PublishedSwitch` нет состояния ожидания.
- После обновления остаются старые `errors[version.id]`.
- Повторный выбор того же файла с диска считается новым файлом.
- Нет тестов на отмену загрузки, сохранение карточки и `setPublished`.

**Скрипт `add-game.sh`**

- У ssh нет keepalive.
- Если связь оборвалась во время сборки, скрипт не печатает команду загрузки.
- Неточная формулировка «сутки».
- В README нет предупреждения о памяти cg-api (`mem_limit 512m`).
- Копятся образы сборщика.
- У проверки ssh нет ConnectTimeout.

**Тесты агента**

- Не покрыты: `__MACOSX`, удаление, которое отменяет раскладку, «уже есть без run», путь `chmod`.
