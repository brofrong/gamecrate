// Сверка с Selectel (`reconcile`, Task 5 плана «Автомасштабирование»; спека
// «Сбои и сверка»): база и Selectel разошлись (процесс упал между вызовом
// Selectel и записью в базу, либо кто-то вручную правил консоль Selectel) —
// проверяем, что сверка чинит это, трогая только объекты с нашей меткой.
// Selectel — фейк в памяти (`makeFakeSelectel`), часть сценариев заводит
// объекты в нём напрямую через реальные методы `Selectel` (как это делал бы
// упавший на середине `createServer`/`createFloatingIp` оркестратор).
import { describe, expect, it } from "bun:test";
import { cloudServers, Db, workerCredentials } from "@cg/db";
import { eq } from "drizzle-orm";
import { Effect, Layer } from "effect";
import * as CloudScaler from "../src/cloud/CloudScaler";
import { CLOUD_ZONE } from "../src/cloud/cloudRows";
import { reconcile } from "../src/cloud/reconcile";
import type { CreateServerRequest } from "../src/cloud/Selectel";
import { Selectel } from "../src/cloud/Selectel";
import type { OrchestratorConfig } from "../src/config";
import {
  at,
  type Env,
  fakeInfra,
  type FakeSelectel,
  makeFakeSelectel,
  run,
  seedWorker,
  TestOrchestratorConfig,
} from "./support";

/** Метка установки тестового конфига (хост `publicUrl`), как в `cloudScaler.test.ts`. */
const TAG = "game.example.ru";

const T0 = new Date("2026-12-02T10:00:00.000Z");

const runReconcile = <A, E>(
  body: (sel: FakeSelectel) => Effect.Effect<A, E, Env | Selectel | OrchestratorConfig>,
) => {
  const sel = makeFakeSelectel();
  return run(() =>
    body(sel).pipe(Effect.provide(Layer.merge(sel.layer, TestOrchestratorConfig))),
  );
};

/** Запрос создания сервера с заданными метками — остальное неважно для сверки. */
const orderReq = (metadata: Record<string, string>): CreateServerRequest => ({
  name: `sel-${crypto.randomUUID().slice(0, 8)}`,
  flavorId: "3101",
  imageId: "img-1",
  volumeGb: 50,
  volumeType: "fast",
  zone: CLOUD_ZONE,
  networkId: fakeInfra.networkId,
  securityGroupId: fakeInfra.securityGroupId,
  userData: "",
  metadata,
});

describe("reconcile", () => {
  it("orphan server with our tag and no row is deleted with its volume", () =>
    runReconcile((sel) =>
      Effect.gen(function* () {
        const selectel = yield* Selectel;
        const server = yield* selectel.createServer(
          orderReq({ "cg-managed": TAG, "cg-server": crypto.randomUUID() }),
        );
        const volumeId = sel.state.servers.get(server.id)!.volumeIds[0]!;

        yield* reconcile(T0, TAG);

        expect(sel.state.servers.has(server.id)).toBe(false);
        expect(sel.state.volumes.has(volumeId)).toBe(false);
      }),
    ));

  it("server of another install tag is left alone", () =>
    runReconcile((sel) =>
      Effect.gen(function* () {
        const selectel = yield* Selectel;
        const server = yield* selectel.createServer(
          orderReq({ "cg-managed": "other-tag", "cg-server": crypto.randomUUID() }),
        );
        const volumeId = sel.state.servers.get(server.id)!.volumeIds[0]!;

        yield* reconcile(T0, TAG);

        expect(sel.state.servers.has(server.id)).toBe(true);
        expect(sel.state.volumes.has(volumeId)).toBe(true);
      }),
    ));

  it("row creating without os id adopts the server found by cg-server after restart", () =>
    runReconcile((sel) =>
      Effect.gen(function* () {
        const db = yield* Db;
        const selectel = yield* Selectel;
        const rowId = crypto.randomUUID();
        yield* db.insert(cloudServers).values({
          id: rowId,
          name: "sel-restart",
          state: "creating",
          imageId: "img-1",
          flavorId: "3101",
          createdAt: at(T0, -90),
        });
        const server = yield* selectel.createServer(
          orderReq({ "cg-managed": TAG, "cg-server": rowId }),
        );
        // Запрошенная (не заказанная) строка — без `osServerId`, но это не
        // сбой, она просто ждёт очереди; сверка её никогда не трогает.
        const requestedId = crypto.randomUUID();
        yield* db.insert(cloudServers).values({
          id: requestedId,
          name: "sel-queued",
          state: "requested",
          imageId: "img-1",
          flavorId: "3101",
          createdAt: at(T0, -1000),
        });

        // Моложе 2 мин (90 с) — сверка ничего не трогает.
        yield* reconcile(T0, TAG);
        let [row] = yield* db.select().from(cloudServers).where(eq(cloudServers.id, rowId));
        expect(row!.osServerId).toBeNull();
        expect(row!.state).toBe("creating");
        expect(sel.state.servers.has(server.id)).toBe(true);

        // Старше 2 мин (121 с) — усыновляет сервер, найденный по `cg-server`.
        yield* reconcile(at(T0, 31), TAG);
        [row] = yield* db.select().from(cloudServers).where(eq(cloudServers.id, rowId));
        expect(row!.osServerId).toBe(server.id);
        expect(row!.state).toBe("creating");
        expect(sel.state.servers.has(server.id)).toBe(true);

        const [requested] = yield* db
          .select()
          .from(cloudServers)
          .where(eq(cloudServers.id, requestedId));
        expect(requested!.state).toBe("requested");
        expect(requested!.osServerId).toBeNull();
      }),
    ));

  it("row whose server vanished goes to deleting and frees ip and credentials", () =>
    runReconcile((sel) =>
      Effect.gen(function* () {
        const db = yield* Db;
        const selectel = yield* Selectel;
        yield* seedWorker("sel-gone", { token: "tok-sel-gone" });
        const fip = yield* selectel.createFloatingIp(fakeInfra.externalNetworkId, TAG);
        yield* db.insert(cloudServers).values({
          name: "sel-gone",
          workerId: "sel-gone",
          state: "ready",
          imageId: "img-1",
          flavorId: "3101",
          osServerId: "srv-does-not-exist",
          floatingIpId: fip.id,
          publicIp: fip.address,
          createdAt: at(T0, -600),
          readyAt: at(T0, -500),
        });

        yield* reconcile(T0, TAG);

        const [row] = yield* db
          .select()
          .from(cloudServers)
          .where(eq(cloudServers.workerId, "sel-gone"));
        expect(row!.state).toBe("deleting");
        expect(row!.deletingAt?.toISOString()).toBe(T0.toISOString());

        // Доделает обычный тик (`CloudScaler.advance` → `teardown`) — сверка
        // шаги удаления не дублирует.
        yield* CloudScaler.tick(at(T0, 5));

        const [after] = yield* db
          .select()
          .from(cloudServers)
          .where(eq(cloudServers.workerId, "sel-gone"));
        expect(after!.state).toBe("deleted");
        expect(sel.state.fips.has(fip.id)).toBe(false);

        const [creds] = yield* db
          .select()
          .from(workerCredentials)
          .where(eq(workerCredentials.workerId, "sel-gone"));
        expect(creds!.tokenHash).toBeNull();
        expect(creds!.revokedAt).not.toBeNull();
      }),
    ));

  it("loose tagged ip and available tagged volume are deleted", () =>
    runReconcile((sel) =>
      Effect.gen(function* () {
        const selectel = yield* Selectel;

        // Диск отвязан (сервер удалён), но метка на нём осталась.
        const server = yield* selectel.createServer(orderReq({}));
        const volumeId = sel.state.servers.get(server.id)!.volumeIds[0]!;
        yield* selectel.tagVolume(volumeId, { "cg-managed": TAG });
        yield* selectel.deleteServer(server.id);

        // Повисший IP: заказан, ни к одному серверу не привязан.
        const fip = yield* selectel.createFloatingIp(fakeInfra.externalNetworkId, TAG);

        // Контрольный диск: тоже с нашей меткой, но ещё подключён — не трогаем.
        const busyServer = yield* selectel.createServer(orderReq({}));
        const busyVolumeId = sel.state.servers.get(busyServer.id)!.volumeIds[0]!;
        yield* selectel.tagVolume(busyVolumeId, { "cg-managed": TAG });

        yield* reconcile(T0, TAG);

        expect(sel.state.volumes.has(volumeId)).toBe(false);
        expect(sel.state.fips.has(fip.id)).toBe(false);
        expect(sel.state.volumes.has(busyVolumeId)).toBe(true);
      }),
    ));

  it("orphan server of a failed row, and a duplicate of a live row's server, are both deleted", () =>
    runReconcile((sel) =>
      Effect.gen(function* () {
        const db = yield* Db;
        const selectel = yield* Selectel;

        // Строка `failed` — её сервер больше никому не нужен.
        const failedRowId = crypto.randomUUID();
        const failedServer = yield* selectel.createServer(
          orderReq({ "cg-managed": TAG, "cg-server": failedRowId }),
        );
        yield* db.insert(cloudServers).values({
          id: failedRowId,
          name: "sel-failed",
          state: "failed",
          imageId: "img-1",
          flavorId: "3101",
          osServerId: failedServer.id,
          error: "test",
          createdAt: at(T0, -10),
        });

        // Живая строка с настоящим сервером (`osServerId`) и дубликатом с
        // той же меткой `cg-server` (неоднозначный повтор `createServer`).
        const liveRowId = crypto.randomUUID();
        const realServer = yield* selectel.createServer(
          orderReq({ "cg-managed": TAG, "cg-server": liveRowId }),
        );
        const duplicateServer = yield* selectel.createServer(
          orderReq({ "cg-managed": TAG, "cg-server": liveRowId }),
        );
        yield* db.insert(cloudServers).values({
          id: liveRowId,
          name: "sel-live",
          state: "creating",
          imageId: "img-1",
          flavorId: "3101",
          osServerId: realServer.id,
          createdAt: at(T0, -10),
        });

        yield* reconcile(T0, TAG);

        expect(sel.state.servers.has(failedServer.id)).toBe(false);
        expect(sel.state.servers.has(duplicateServer.id)).toBe(false);
        expect(sel.state.servers.has(realServer.id)).toBe(true);
      }),
    ));

  it("a live row's own floating ip is not swept even before it has a port", () =>
    runReconcile((sel) =>
      Effect.gen(function* () {
        const db = yield* Db;
        const selectel = yield* Selectel;
        const fip = yield* selectel.createFloatingIp(fakeInfra.externalNetworkId, TAG);
        yield* db.insert(cloudServers).values({
          name: "sel-ordering",
          state: "creating",
          imageId: "img-1",
          flavorId: "3101",
          floatingIpId: fip.id,
          publicIp: fip.address,
          createdAt: at(T0, -5),
        });

        yield* reconcile(T0, TAG);

        expect(sel.state.fips.has(fip.id)).toBe(true);
      }),
    ));
});
