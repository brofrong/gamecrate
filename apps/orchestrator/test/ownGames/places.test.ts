// Места копий пакетов «Из ящика»: свои серверы и общая библиотека, писатель общей копии.
import { describe, expect, it } from "bun:test";
import {
  type AgentRoles,
  OWN_GAMES_CAPABILITY,
  type WorkerStats,
} from "@cg/rpc";
import { ownPlaces, sharedWriter } from "../../src/ownGames/places";
import { makeFakeHub } from "../support";

const stats = (ownGames: WorkerStats["ownGames"]): WorkerStats => ({
  cpuPercent: 0,
  memory: { totalBytes: 0, usedBytes: 0, cacheBytes: 0 },
  gpus: [],
  filesystems: [],
  uptimeSeconds: 0,
  ...(ownGames !== undefined && { ownGames }),
});

const connect = (
  fake: ReturnType<typeof makeFakeHub>,
  workerId: string,
  opts: {
    readonly roles?: AgentRoles;
    readonly capable?: boolean;
    readonly sharedLibrary?: "ready" | "unavailable";
  } = {},
) =>
  fake.infos.set(workerId, {
    workerId,
    publicIp: "203.0.113.7",
    slots: 1,
    udpPortBase: 59000,
    roles: opts.roles ?? ["worker"],
    ...(opts.capable !== false && { capabilities: [OWN_GAMES_CAPABILITY] }),
    ...(opts.sharedLibrary !== undefined && {
      sharedLibrary: opts.sharedLibrary,
    }),
  });

const noShared = { enabled: false, sharedMode: new Set<string>() };

describe("ownPlaces", () => {
  it("a connected capable worker that reports its packages is a local place", () => {
    const fake = makeFakeHub();
    connect(fake, "w2");
    connect(fake, "w1");
    const workers = [
      { id: "w2", stats: stats([]), draining: false },
      {
        id: "w1",
        stats: stats([{ slug: "soh", version: "1" }]),
        draining: false,
      },
    ];

    expect(ownPlaces(workers, fake.hub, noShared)).toEqual([
      { place: "w1", workerId: "w1", target: "local" },
      { place: "w2", workerId: "w2", target: "local" },
    ]);
  });

  it("a worker without ownGames in stats is not a place", () => {
    const fake = makeFakeHub();
    connect(fake, "no-field");
    connect(fake, "no-stats");

    expect(
      ownPlaces(
        [
          { id: "no-field", stats: stats(undefined), draining: false },
          { id: "no-stats", stats: null, draining: false },
        ],
        fake.hub,
        noShared,
      ),
    ).toEqual([]);
  });

  it("an offline, incapable or gamestore-only worker is not a place", () => {
    const fake = makeFakeHub();
    connect(fake, "old-agent", { capable: false });
    connect(fake, "store", { roles: ["gamestore"] });
    const workers = ["offline", "old-agent", "store"].map((id) => ({
      id,
      stats: stats([]),
      draining: false,
    }));

    expect(ownPlaces(workers, fake.hub, noShared)).toEqual([]);
  });

  it("сервер в обслуживании (draining) — не место для новых копий", () => {
    const fake = makeFakeHub();
    connect(fake, "w1");
    connect(fake, "w2");

    expect(
      ownPlaces(
        [
          { id: "w1", stats: stats([]), draining: true },
          { id: "w2", stats: stats([]), draining: false },
        ],
        fake.hub,
        noShared,
      ),
    ).toEqual([{ place: "w2", workerId: "w2", target: "local" }]);
  });

  it("a shared-mode cloud server is not a local place but gives the shared one", () => {
    const fake = makeFakeHub();
    connect(fake, "sel-1", { sharedLibrary: "ready" });

    expect(
      ownPlaces(
        [{ id: "sel-1", stats: stats([]), draining: false }],
        fake.hub,
        {
          enabled: false,
          sharedMode: new Set(["sel-1"]),
        },
      ),
    ).toEqual([{ place: "shared", workerId: "sel-1", target: "shared" }]);
  });

  it("the shared place exists without a writer while the library is enabled", () => {
    const fake = makeFakeHub();

    expect(
      ownPlaces([], fake.hub, { enabled: true, sharedMode: new Set() }),
    ).toEqual([{ place: "shared", workerId: undefined, target: "shared" }]);
  });
});

describe("sharedWriter", () => {
  it("picks the first connected capable shared-mode server with a ready library", () => {
    const fake = makeFakeHub();
    connect(fake, "sel-a", { sharedLibrary: "unavailable" });
    connect(fake, "sel-b", { sharedLibrary: "ready", capable: false });
    connect(fake, "sel-d", { sharedLibrary: "ready" });
    connect(fake, "sel-c", { sharedLibrary: "ready" });
    connect(fake, "local", { sharedLibrary: "ready" });
    const sharedMode = new Set(["sel-a", "sel-b", "sel-c", "sel-d", "gone"]);

    expect(sharedWriter(fake.hub, sharedMode)).toBe("sel-c");
    expect(sharedWriter(fake.hub, new Set(["sel-a", "sel-b"]))).toBeUndefined();
  });
});
