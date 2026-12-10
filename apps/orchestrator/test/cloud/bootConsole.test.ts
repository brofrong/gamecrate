// Консоль облачного сервера (спека 2026-12-07 «Логи в админке», §«Загрузка
// облачного сервера», Task 9): разбор текста консоли Nova на строки с
// временем и сохранение их в центральные логи. Selectel — фейк в памяти
// (`makeFakeSelectel`).
import { describe, expect, it } from "bun:test";
import { Db, logs } from "@cg/db";
import { eq } from "drizzle-orm";
import { Effect, Logger, References } from "effect";
import { captureBootConsole, parseConsole } from "../../src/cloud/bootConsole";
import type { CreateServerRequest } from "../../src/cloud/Selectel";
import { Selectel, SelectelError } from "../../src/cloud/Selectel";
import { type Env, type FakeSelectel, makeFakeSelectel, run } from "../support";

const runBoot = <A, E>(
  body: (sel: FakeSelectel) => Effect.Effect<A, E, Env | Selectel>,
) => {
  const sel = makeFakeSelectel();
  return run(() => body(sel).pipe(Effect.provide(sel.layer)));
};

/** Запрос создания сервера — для тестов нужен только существующий `osServerId`. */
const orderReq = (name: string): CreateServerRequest => ({
  name,
  flavorId: "3101",
  imageId: "img-1",
  volumeGb: 50,
  volumeType: "fast",
  zone: "ru-6a",
  networkId: "net-1",
  securityGroupId: "sg-1",
  userData: "",
  metadata: {},
});

describe("parseConsole", () => {
  it("takes UTC time from stamped lines and read time for the rest", () => {
    const readAt = new Date("2026-12-07T10:20:00.000Z");
    const result = parseConsole(
      "10:15:02 + docker pull\n[    1.234] Linux version\n",
      readAt,
    );
    expect(result).toEqual([
      { at: new Date("2026-12-07T10:15:02.000Z"), message: "+ docker pull" },
      { at: readAt, message: "[    1.234] Linux version" },
    ]);
  });

  it("rolls the stamp back a day when its time is after readAt", () => {
    const readAt = new Date("2026-12-07T00:00:05.000Z");
    const result = parseConsole("23:59:58 x\n", readAt);
    expect(result).toEqual([
      { at: new Date("2026-12-06T23:59:58.000Z"), message: "x" },
    ]);
  });

  it("strips \\r and ANSI sequences, skips empty lines", () => {
    const readAt = new Date("2026-12-07T10:20:00.000Z");
    const result = parseConsole(
      "\x1b[31mred\x1b[0m line\r\n\n10:00:00 ok\r\n",
      readAt,
    );
    expect(result).toEqual([
      { at: readAt, message: "red line" },
      { at: new Date("2026-12-07T10:00:00.000Z"), message: "ok" },
    ]);
  });

  it("leaves garbled non-ASCII as is", () => {
    const readAt = new Date("2026-12-07T10:20:00.000Z");
    const result = parseConsole("g�rbled\n", readAt);
    expect(result).toEqual([{ at: readAt, message: "g�rbled" }]);
  });

  it("treats out-of-range digits as a plain line, not a stamp", () => {
    const readAt = new Date("2026-12-07T10:20:00.000Z");
    const result = parseConsole("99:99:99 x\n", readAt);
    expect(result).toEqual([{ at: readAt, message: "99:99:99 x" }]);
  });
});

describe("captureBootConsole", () => {
  it("capture twice stores each console line once", () =>
    runBoot((sel) =>
      Effect.gen(function* () {
        const db = yield* Db;
        const selectel = yield* Selectel;
        const server = yield* selectel.createServer(orderReq("sel-abc123"));
        sel.setConsole(server.id, "10:00:00 line one\n10:00:01 line two\n");
        const now = new Date("2026-12-07T10:05:00.000Z");

        yield* captureBootConsole("sel-abc123", server.id, now);
        yield* captureBootConsole("sel-abc123", server.id, now);

        const rows = yield* db
          .select()
          .from(logs)
          .where(eq(logs.cloudServer, "sel-abc123"));
        expect(rows).toHaveLength(2);
        expect(sel.callsOf("consoleOutput")).toHaveLength(2);
      }),
    ));

  it("console read error is logged, does not fail, and reports no marker", () =>
    runBoot((sel) =>
      Effect.gen(function* () {
        const db = yield* Db;
        const logged: Array<ReadonlyArray<unknown>> = [];
        const capture = Logger.make(({ message }) => {
          logged.push(Array.isArray(message) ? message : [message]);
        });
        sel.fail(
          "consoleOutput",
          new SelectelError({
            kind: "api",
            message: "сервер пропал",
            status: 404,
          }),
        );

        const done = yield* captureBootConsole(
          "sel-x",
          "srv-missing",
          new Date("2026-12-07T10:00:00.000Z"),
        ).pipe(
          Effect.provide(Logger.layer([capture])),
          Effect.provideService(References.MinimumLogLevel, "Warn"),
        );
        expect(done).toBe(false);

        const rows = yield* db.select().from(logs);
        expect(rows).toHaveLength(0);
        const warning = logged.find(
          (m) => m[0] === "Cloud console read failed",
        );
        expect(warning?.[1]).toEqual({
          name: "sel-x",
          kind: "api",
          message: "сервер пропал",
        });
      }),
    ));

  it("returns true when a parsed line ends with the cg-net done marker after trim", () =>
    runBoot((sel) =>
      Effect.gen(function* () {
        const selectel = yield* Selectel;
        const server = yield* selectel.createServer(orderReq("sel-marker1"));
        sel.setConsole(
          server.id,
          "10:00:00 cg-net host ok\n10:00:01 cg-net done  \n",
        );

        const done = yield* captureBootConsole(
          "sel-marker1",
          server.id,
          new Date("2026-12-07T10:05:00.000Z"),
        );
        expect(done).toBe(true);
      }),
    ));

  it("returns false when there is no cg-net done marker in the console", () =>
    runBoot((sel) =>
      Effect.gen(function* () {
        const selectel = yield* Selectel;
        const server = yield* selectel.createServer(orderReq("sel-marker2"));
        sel.setConsole(server.id, "10:00:00 cg-net host ok\n");

        const done = yield* captureBootConsole(
          "sel-marker2",
          server.id,
          new Date("2026-12-07T10:05:00.000Z"),
        );
        expect(done).toBe(false);
      }),
    ));

  it("masks secrets in console lines before storing them", () =>
    runBoot((sel) =>
      Effect.gen(function* () {
        const db = yield* Db;
        const server = yield* (yield* Selectel).createServer(
          orderReq("sel-secret1"),
        );
        sel.setConsole(
          server.id,
          "10:00:00 enroll token=cgw_abcdefghijklmnopqrstuvwx ok\n",
        );

        yield* captureBootConsole(
          "sel-secret1",
          server.id,
          new Date("2026-12-07T10:05:00.000Z"),
        );

        const rows = yield* db
          .select()
          .from(logs)
          .where(eq(logs.cloudServer, "sel-secret1"));
        expect(rows).toHaveLength(1);
        expect(rows[0]?.message).toBe("enroll token=*** ok");
      }),
    ));
});
