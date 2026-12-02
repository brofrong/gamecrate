// Сверка облачных серверов с Selectel (план «Автомасштабирование», Task 5;
// спека «Сбои и сверка», раз в ~1 мин): после падения процесса между вызовом
// Selectel и записью в базу (или ручной правки в консоли Selectel) база и
// Selectel могут разойтись — этот проход доводит дело до конца. Трогает
// только объекты с нашей меткой (`cg-managed = tag`); чужие объекты и
// объекты вовсе без метки не задевает ни при каких условиях.
//
// Правила (сверены с постановщиком задачи):
// 1. Сервер с нашей меткой — потерянный (удалить вместе с его дисками),
//    если строки `cg-server` нет в базе, строка не «живая»
//    (`LIVE_CLOUD_STATES`, например `failed`/`deleted`), либо у строки свой
//    `osServerId`, отличный от этого сервера (дубликат из-за неоднозначного
//    повтора `createServer` — настоящий сервер строки остаётся цел).
// 2. Строка `creating` без `osServerId` старше 2 мин (от `createdAt` —
//    момента заказа сервера, Ruling D): среди сверенных серверов есть
//    сервер с её `cg-server` — записать `osServerId`; нет — `failed`.
//    Строки `requested` не трогаем: у них `osServerId` не положено по
//    смыслу состояния, это не сбой — они просто ждут своей очереди
//    (например, достигнут `maxServers`).
// 3. Живая строка с `osServerId`, которого среди сверенных серверов нет —
//    сервер пропал из Selectel. Переводим строку в `deleting`: доделает
//    обычный тик (`CloudScaler.advance` → `teardown`), как и любую другую
//    строку `deleting`, — так шаги удаления не дублируются.
// 4. Диск `available` с нашей меткой, не принадлежащий ни одной живой
//    строке (её `volumeId`), и плавающий IP с нашей меткой без порта, не
//    принадлежащий ни одной живой строке (её `floatingIpId`) — потерянные,
//    удалить. Диск/IP, который живая строка только заказала (ещё не успела
//    записать дальше), своей меткой числится за ней и не трогается.
import { cloudServers, Db, LIVE_CLOUD_STATES } from "@cg/db";
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import { type CloudRow, failRow } from "./cloudRows";
import { Selectel, SelectelError } from "./Selectel";

const TWO_MINUTES_MS = 2 * 60_000;

/**
 * Один потерянный объект — лучшим усилием: ошибка Selectel для него в лог
 * (`status.error` сверке не нужен — это фоновый проход, не тик очереди),
 * остальные объекты сверка обрабатывает дальше.
 */
const bestEffort = (
  what: string,
  id: string,
  step: Effect.Effect<unknown, SelectelError>,
): Effect.Effect<void> =>
  step.pipe(
    Effect.asVoid,
    Effect.catch((error: SelectelError) =>
      Effect.logWarning("Cloud reconcile step failed", {
        what,
        id,
        error: error.message,
      }),
    ),
  );

export const reconcile = (
  now: Date,
  tag: string,
): Effect.Effect<void, never, Db | Selectel> =>
  Effect.gen(function* () {
    const db = yield* Db;
    const selectel = yield* Selectel;

    // Сверке нужны полные списки: частичный список из-за сбоя одного вызова
    // дал бы ложные «потерянные» объекты — лучше пропустить весь проход и
    // повторить его в следующий раз (ошибка ниже уходит наружу через `yield*`
    // и ловится общим `Effect.catch` в самом конце).
    const servers = (yield* selectel.listServers()).filter(
      (server) => server.metadata["cg-managed"] === tag,
    );
    const volumes = (yield* selectel.listVolumes()).filter(
      (volume) => volume.metadata["cg-managed"] === tag,
    );
    const fips = yield* selectel.listFloatingIps(tag);

    const rows = yield* db.select().from(cloudServers).pipe(Effect.orDie);
    const rowById = new Map<string, CloudRow>(rows.map((row) => [row.id, row]));
    const liveRows = rows.filter((row) => LIVE_CLOUD_STATES.includes(row.state));

    // 1. Потерянные серверы (правило 1).
    for (const server of servers) {
      const rowId = server.metadata["cg-server"];
      const row = rowId === undefined ? undefined : rowById.get(rowId);
      const orphan =
        row === undefined ||
        !LIVE_CLOUD_STATES.includes(row.state) ||
        (row.osServerId !== null && row.osServerId !== server.id);
      if (!orphan) continue;
      yield* bestEffort("deleteServer", server.id, selectel.deleteServer(server.id));
      for (const volumeId of server.volumeIds)
        yield* bestEffort("deleteVolume", volumeId, selectel.deleteVolume(volumeId));
    }

    // 2. Строка `creating` без `osServerId` старше 2 мин — усыновить или завалить (правило 2).
    for (const row of liveRows) {
      if (row.state !== "creating" || row.osServerId !== null) continue;
      if (now.getTime() - row.createdAt.getTime() <= TWO_MINUTES_MS) continue;
      const found = servers.find((server) => server.metadata["cg-server"] === row.id);
      if (found !== undefined)
        yield* db
          .update(cloudServers)
          .set({ osServerId: found.id })
          .where(eq(cloudServers.id, row.id))
          .pipe(Effect.orDie);
      else yield* failRow(row, "сверка: сервер не найден дольше 2 мин после заказа");
    }

    // 3. Живая строка, у которой сервер в Selectel пропал — на удаление,
    // доделает обычный тик (правило 3).
    for (const row of liveRows) {
      if (row.osServerId === null) continue;
      if (servers.some((server) => server.id === row.osServerId)) continue;
      yield* db
        .update(cloudServers)
        .set({ state: "deleting", deletingAt: now })
        .where(eq(cloudServers.id, row.id))
        .pipe(Effect.orDie);
    }

    // 4. Висящие диски и IP с нашей меткой, не принадлежащие живой строке (правило 4).
    const liveVolumeIds = new Set(
      liveRows.flatMap((row) => (row.volumeId === null ? [] : [row.volumeId])),
    );
    for (const volume of volumes) {
      if (volume.status !== "available" || liveVolumeIds.has(volume.id)) continue;
      yield* bestEffort("deleteVolume", volume.id, selectel.deleteVolume(volume.id));
    }

    const liveFipIds = new Set(
      liveRows.flatMap((row) => (row.floatingIpId === null ? [] : [row.floatingIpId])),
    );
    for (const fip of fips) {
      if (fip.portId !== null || liveFipIds.has(fip.id)) continue;
      yield* bestEffort("deleteFloatingIp", fip.id, selectel.deleteFloatingIp(fip.id));
    }
  }).pipe(
    Effect.catch((error: SelectelError) =>
      Effect.logWarning("Cloud reconcile skipped: Selectel error", {
        kind: error.kind,
        error: error.message,
      }),
    ),
    Effect.catchDefect((defect) =>
      Effect.logError("Cloud reconcile crashed", String(defect)),
    ),
  );
