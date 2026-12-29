import { describe, expect, it } from "bun:test";
import { Effect } from "effect";
import {
  acf,
  type Fake,
  failed,
  type Harness,
  install,
  run,
  steamInstalls,
} from "./harness";

const RIX = "cache4-rix-retn.steamcontent.com";
const STO = "cache1-sto2.steamcontent.com";
const RIX_IP = "139.45.205.43";
const STO_IP = "162.254.198.40";

const netTcp = (...ips: ReadonlyArray<string>) =>
  [
    "  sl  local_address rem_address   st",
    ...ips.map((ip) => {
      const hex = ip
        .split(".")
        .reverse()
        .map((part) => Number(part).toString(16).padStart(2, "0"))
        .join("")
        .toUpperCase();
      return `   0: 03F01FAC:A1B2 ${hex}:01BB 01 00000000:00000000`;
    }),
    "",
  ].join("\n");

const created = (host: string) =>
  `[t] Created download interface of type 'SteamCache' (7) to host ${host} (${host})\n`;

const rate = (h: Harness, mbps: number) =>
  Effect.gen(function* () {
    h.fake.state.contentLog += `[t] Current download rate: ${mbps.toFixed(3)} Mbps\r\n`;
    yield* h.tick("60 seconds");
  });

/** Адреса, закрытые помощниками: по строке правил на помощника. */
const blocked = (fake: Fake) =>
  fake.state.created
    .filter((spec) => spec.labels["cg.helper"] === "block-server")
    .map((spec) => /daddr \{ ([^}]*) \}/.exec(spec.entrypoint?.[1] ?? "")?.[1]);

const setup = (fake: Fake) => {
  fake.state.dns = { [RIX]: [RIX_IP], [STO]: [STO_IP] };
  fake.state.contentLog = created(RIX);
  fake.state.netTcp = netTcp(RIX_IP, RIX_IP);
  fake.state.manifest = acf({
    appid: "736260",
    StateFlags: "1026",
    BytesToDownload: "100",
    BytesDownloaded: "1",
  });
};

/** Второй тик — первое чтение журнала. */
const start = (h: Harness, jobId = "j1") =>
  Effect.gen(function* () {
    yield* h.installer.install({ ...install, jobId });
    yield* h.tick("0 seconds");
    yield* h.tick("10 seconds");
  });

describe("Installer slow Steam server", () => {
  it("blocks the only server inside the install container", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* start(h);
          yield* rate(h, 30);
          expect(blocked(h.fake)).toEqual([]);
          yield* rate(h, 31);
          expect(blocked(h.fake)).toEqual([RIX_IP]);
          const helper = h.fake.state.created.at(-1);
          expect(helper?.network).toBe("container:cg-install-j1");
          expect(helper?.capAdd).toEqual(["NET_ADMIN"]);
          expect(helper?.user).toBe("0:0");
        }),
      { setup },
    ));

  it("leaves a fast server alone", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* start(h);
          for (const mbps of [30, 400, 30, 400]) yield* rate(h, mbps);
          expect(blocked(h.fake)).toEqual([]);
        }),
      { setup },
    ));

  it("ignores rates logged before this install", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* start(h);
          yield* rate(h, 30);
          expect(blocked(h.fake)).toEqual([]);
        }),
      {
        setup: (fake) => {
          setup(fake);
          fake.state.contentLog +=
            "[t] Current download rate: 1.000 Mbps\n".repeat(5);
        },
      },
    ));

  it("does nothing when Steam already uses several servers", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          h.fake.state.contentLog += created(STO);
          h.fake.state.netTcp = netTcp(RIX_IP, STO_IP);
          yield* start(h);
          for (let i = 0; i < 4; i++) yield* rate(h, 10);
          expect(blocked(h.fake)).toEqual([]);
        }),
      { setup },
    ));

  it("stops switching when another server is no faster", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* start(h);
          yield* rate(h, 30);
          yield* rate(h, 30);
          expect(blocked(h.fake)).toEqual([RIX_IP]);
          // Steam перешёл на другой сервер, а скорость та же: узкое место — канал.
          h.fake.state.contentLog += created(STO);
          h.fake.state.netTcp = netTcp(STO_IP);
          for (let i = 0; i < 6; i++) yield* rate(h, 32);
          expect(blocked(h.fake)).toEqual([RIX_IP]);
          // Рижский сервер ни при чём: следующая установка его не обходит.
          yield* h.installer.cancel("j1");
          yield* h.tick("10 seconds");
          yield* start(h, "j2");
          expect(blocked(h.fake)).toEqual([RIX_IP]);
        }),
      { setup },
    ));

  it("moves on from a second slow server when the first switch helped", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* start(h);
          yield* rate(h, 0.3);
          yield* rate(h, 0.02);
          h.fake.state.contentLog += created(STO);
          h.fake.state.netTcp = netTcp(STO_IP);
          for (let i = 0; i < 4; i++) yield* rate(h, 30);
          expect(blocked(h.fake)).toEqual([RIX_IP, STO_IP]);
        }),
      { setup },
    ));

  it("avoids a known slow server from the start of the next install for a day", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* start(h);
          yield* rate(h, 30);
          yield* rate(h, 30);
          yield* h.installer.cancel("j1");
          yield* h.tick("10 seconds");
          yield* start(h, "j2");
          expect(blocked(h.fake)).toEqual([RIX_IP, RIX_IP]);
          expect(h.fake.state.created.at(-1)?.network).toBe(
            "container:cg-install-j2",
          );
          yield* h.installer.cancel("j2");
          yield* h.tick("25 hours");
          yield* start(h, "j3");
          expect(blocked(h.fake)).toEqual([RIX_IP, RIX_IP]);
        }),
      { setup },
    ));

  it("keeps installing when the helper fails", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* start(h);
          yield* rate(h, 30);
          yield* rate(h, 30);
          expect(blocked(h.fake)).toEqual([RIX_IP]);
          yield* h.drain;
          steamInstalls(h.fake);
          yield* h.tick("10 seconds");
          const reports = yield* h.drain;
          expect(reports.map((report) => report._tag)).toContain(
            "InstallFinished",
          );
          expect(reports).not.toContainEqual(failed("Загрузка остановилась"));
        }),
      {
        setup: (fake) => {
          setup(fake);
          fake.state.blockHelperExit = 1;
        },
      },
    ));

  it("resets silent connections while the download stands still", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          const resets = () =>
            h.fake.state.created.filter(
              (spec) => spec.labels["cg.helper"] === "reset-connections",
            );
          yield* start(h);
          yield* h.tick("18 seconds");
          expect(resets()).toEqual([]);
          yield* h.tick("6 seconds");
          expect(resets()).toHaveLength(1);
          const helper = resets()[0];
          expect(helper?.network).toBe("container:cg-install-j1");
          expect(helper?.capAdd).toEqual(["NET_ADMIN"]);
          expect(helper?.user).toBe("0:0");
          expect(helper?.entrypoint?.slice(0, 2)).toEqual(["ss", "-K"]);
          // Новым соединениям нужно время: сброс повторяется, но не на каждом опросе.
          yield* h.tick("20 seconds");
          expect(resets()).toHaveLength(1);
          yield* h.tick("12 seconds");
          expect(resets()).toHaveLength(2);
        }),
      { setup },
    ));

  it("does not touch the connections of a download that goes on", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* start(h);
          for (let bytes = 2; bytes < 12; bytes++) {
            h.fake.state.manifest = acf({
              appid: "736260",
              StateFlags: "1026",
              BytesToDownload: "100",
              BytesDownloaded: String(bytes),
            });
            yield* h.tick("10 seconds");
          }
          expect(
            h.fake.state.created.some(
              (spec) => spec.labels["cg.helper"] === "reset-connections",
            ),
          ).toBe(false);
        }),
      { setup },
    ));

  it("a failed reset does not fail the install", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          h.fake.state.resetExit = 1;
          yield* start(h);
          yield* h.tick("30 seconds");
          steamInstalls(h.fake);
          yield* h.tick("2 seconds");
          expect((yield* h.drain).map((report) => report._tag)).toContain(
            "InstallFinished",
          );
        }),
      { setup },
    ));
});
