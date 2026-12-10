// Решение «сколько создать, что удалить» (спека «Сколько серверов нужно» /
// «Удаление»): чистая функция без БД, вызывается циклом `CloudScaler`
// каждые ~5 с (Task 4).
import { describe, expect, it } from "bun:test";
import { type CloudSettings, defaultCloudSettings } from "@cg/rpc";
import { inDeleteWindow, planScale, type ScaleServer } from "../../src/cloud/planScale";

const T0 = new Date("2026-12-02T14:00:00.000Z");
const at = (minute: number) =>
  new Date(`2026-12-02T14:${String(minute).padStart(2, "0")}:00.000Z`);

const server = (
  id: string,
  opts: Partial<ScaleServer> = {},
): ScaleServer => ({
  id,
  state: "ready",
  createdAt: T0,
  busy: false,
  deleteRequested: false,
  contributesSlot: true,
  ...opts,
});

const settings = (overrides: Partial<CloudSettings> = {}): CloudSettings => ({
  ...defaultCloudSettings,
  enabled: true,
  ...overrides,
});

describe("planScale — create", () => {
  it("creates for waiting players up to max", () => {
    const decision = planScale({
      settings: settings({ maxServers: 2, spareSlots: 0 }),
      now: T0,
      paused: false,
      waiting: 3,
      freeSlots: 0,
      servers: [],
    });
    expect(decision.create).toBe(2);
    expect(decision.drain).toEqual([]);
  });

  it("servers being created count as free", () => {
    const decision = planScale({
      settings: settings({ maxServers: 2 }),
      now: T0,
      paused: false,
      waiting: 1,
      freeSlots: 0,
      servers: [server("booting-1", { state: "booting" })],
    });
    expect(decision.create).toBe(0);
  });

  it("keeps spare free slots", () => {
    const withFree = (freeSlots: number) =>
      planScale({
        settings: settings({ maxServers: 2, spareSlots: 1 }),
        now: T0,
        paused: false,
        waiting: 0,
        freeSlots,
        servers: [],
      }).create;
    expect(withFree(0)).toBe(1);
    expect(withFree(1)).toBe(0);
  });

  it("min servers kept even without demand", () => {
    const decision = planScale({
      settings: settings({ minServers: 1, maxServers: 2 }),
      now: T0,
      paused: false,
      waiting: 0,
      freeSlots: 0,
      servers: [],
    });
    expect(decision.create).toBe(1);
  });

  it("paused creates nothing", () => {
    const decision = planScale({
      settings: settings({ minServers: 1, maxServers: 2 }),
      now: T0,
      paused: true,
      waiting: 5,
      freeSlots: 0,
      servers: [],
    });
    expect(decision.create).toBe(0);
  });
});

describe("planScale — drain", () => {
  it("drains idle ready server only inside the delete window", () => {
    const run = (now: Date) =>
      planScale({
        settings: settings({ minServers: 0, spareSlots: 0 }),
        now,
        paused: false,
        waiting: 0,
        freeSlots: 1,
        servers: [server("s1")],
      }).drain;
    expect(run(at(30))).toEqual([]);
    expect(run(at(52))).toEqual(["s1"]);
  });

  it("never drains a busy server, even when disabled or over max", () => {
    const decision = planScale({
      settings: settings({ enabled: false, maxServers: 0 }),
      now: at(52),
      paused: false,
      waiting: 0,
      freeSlots: 0,
      servers: [server("s1", { busy: true, deleteRequested: true })],
    });
    expect(decision.drain).toEqual([]);
  });

  it("disabled drains idle servers in the window regardless of min", () => {
    const decision = planScale({
      settings: settings({ enabled: false, minServers: 5 }),
      now: at(52),
      paused: false,
      waiting: 0,
      freeSlots: 1,
      servers: [server("s1")],
    });
    expect(decision.drain).toEqual(["s1"]);
  });

  it("drain keeps spare and min — drains the oldest first", () => {
    const decision = planScale({
      settings: settings({ minServers: 0, spareSlots: 1 }),
      now: at(52),
      paused: false,
      waiting: 0,
      freeSlots: 2,
      servers: [
        server("older", { createdAt: at(10) }),
        server("newer", { createdAt: at(40) }),
      ],
    });
    expect(decision.drain).toEqual(["older"]);
  });

  it("delete requested drains outside the window once idle", () => {
    const decision = planScale({
      settings: settings(),
      now: at(30),
      paused: false,
      waiting: 0,
      freeSlots: 0,
      servers: [server("s1", { deleteRequested: true, busy: false })],
    });
    expect(decision.drain).toEqual(["s1"]);
  });

  it("waiting players block window drain", () => {
    const decision = planScale({
      settings: settings({ minServers: 0, spareSlots: 0 }),
      now: at(52),
      paused: false,
      waiting: 1,
      freeSlots: 1,
      servers: [server("s1")],
    });
    expect(decision.drain).toEqual([]);
  });
});

// Итоговое ревью, Important 2: готовый сервер без подключённого агента
// не входит во `freeSlots` — его удаление свободных мест не убавляет.
describe("planScale — ready server without agent", () => {
  it("delete-requested server without agent does not use up a free slot", () => {
    const decision = planScale({
      settings: settings({ minServers: 0, spareSlots: 0 }),
      now: at(52),
      paused: false,
      waiting: 0,
      freeSlots: 1,
      servers: [
        server("gone", { deleteRequested: true, contributesSlot: false }),
        server("idle", { createdAt: at(10) }),
      ],
    });
    expect(decision.drain.toSorted()).toEqual(["gone", "idle"]);
  });

  it("idle server without agent is drained without touching the spare", () => {
    const decision = planScale({
      settings: settings({ minServers: 0, spareSlots: 1 }),
      now: at(52),
      paused: false,
      waiting: 0,
      freeSlots: 1,
      servers: [
        server("gone", { createdAt: at(10), contributesSlot: false }),
        server("idle", { createdAt: at(40) }),
      ],
    });
    expect(decision.drain).toEqual(["gone"]);
  });
});

describe("inDeleteWindow", () => {
  it("is inclusive on both ends", () => {
    const s = settings({ deleteWindowStartMinute: 50, deleteWindowEndMinute: 58 });
    expect(inDeleteWindow(at(49), s)).toBe(false);
    expect(inDeleteWindow(at(50), s)).toBe(true);
    expect(inDeleteWindow(at(58), s)).toBe(true);
    expect(inDeleteWindow(at(59), s)).toBe(false);
  });
});
