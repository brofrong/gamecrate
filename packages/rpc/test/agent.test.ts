import { describe, expect, it } from "bun:test";
import { Redacted, Schema } from "effect";
import {
  AgentCommand,
  AgentConnect,
  AgentReport,
  OWN_GAMES_CAPABILITY,
  ProfileCommit,
  WorkerStats,
  WorkerVersions,
} from "../src/agent";
import { InstallStage, SessionStage } from "../src/session";

const startSessionBase = {
  _tag: "StartSession",
  sessionId: "s1",
  userId: "u1",
  appId: 570,
  slot: 0,
  udpPort: 59000,
  profile: null,
  steamLogin: null,
} as const;

describe("agent protocol", () => {
  it("decodes InstallGame and InstallProgress round-trip", () => {
    const install = {
      _tag: "InstallGame",
      jobId: "job-1",
      appId: 570,
      userId: "u1",
      profile: { version: 3, objectKey: "profiles/u1/x.cgp" },
      steamLogin: null,
      steamLoginTimeoutSeconds: 90,
    } as const;
    expect(Schema.decodeUnknownSync(AgentCommand)(install)).toEqual(install);

    const progress = {
      _tag: "InstallProgress",
      jobId: "job-1",
      bytesDownloaded: 10,
      bytesTotal: 100,
    } as const;
    expect(Schema.decodeUnknownSync(AgentReport)(progress)).toEqual(progress);
  });

  it("decodes SessionStage and InstallStage reports round-trip", () => {
    const sessionStage = {
      _tag: "SessionStage",
      sessionId: "s1",
      stage: "login",
    } as const;
    expect(Schema.decodeUnknownSync(AgentReport)(sessionStage)).toEqual(
      sessionStage,
    );

    const installStage = {
      _tag: "InstallStage",
      jobId: "job-1",
      stage: "downloading",
    } as const;
    expect(Schema.decodeUnknownSync(AgentReport)(installStage)).toEqual(
      installStage,
    );
  });

  it("decodes SessionStage with dialog absent, null and a string", () => {
    const withoutDialog = {
      _tag: "SessionStage",
      sessionId: "s1",
      stage: "login",
    } as const;
    expect(Schema.decodeUnknownSync(AgentReport)(withoutDialog)).toEqual(
      withoutDialog,
    );

    const withNullDialog = {
      _tag: "SessionStage",
      sessionId: "s1",
      stage: "login",
      dialog: null,
    } as const;
    expect(Schema.decodeUnknownSync(AgentReport)(withNullDialog)).toEqual(
      withNullDialog,
    );

    const withStringDialog = {
      _tag: "SessionStage",
      sessionId: "s1",
      stage: "login",
      dialog: "Error - Steam",
    } as const;
    expect(Schema.decodeUnknownSync(AgentReport)(withStringDialog)).toEqual(
      withStringDialog,
    );
  });

  it("rejects unknown SessionStage/InstallStage literals", () => {
    expect(() => Schema.decodeUnknownSync(SessionStage)("unknown")).toThrow();
    expect(() => Schema.decodeUnknownSync(InstallStage)("unknown")).toThrow();
    expect(() =>
      Schema.decodeUnknownSync(AgentReport)({
        _tag: "SessionStage",
        sessionId: "s1",
        stage: "unknown",
      }),
    ).toThrow();
  });

  it("rejects AgentConnect with unknown role", () => {
    const base = {
      token: "cgw_test",
      workerId: "w1",
      publicIp: "203.0.113.7",
      slots: 1,
      udpPortBase: 59000,
      running: [],
      installs: [],
    };
    expect(() =>
      Schema.decodeUnknownSync(AgentConnect)({ ...base, roles: ["worker"] }),
    ).not.toThrow();
    expect(() =>
      Schema.decodeUnknownSync(AgentConnect)({ ...base, roles: ["boss"] }),
    ).toThrow();
  });

  it("InstallGame carries a redacted Steam login", () => {
    const json = {
      _tag: "InstallGame",
      jobId: "job-1",
      appId: 570,
      userId: "u1",
      profile: null,
      steamLogin: {
        accountName: "acc",
        steamId: "76561197960287930",
        refreshToken: "tok",
      },
      steamLoginTimeoutSeconds: 90,
    } as const;
    const decoded = Schema.decodeUnknownSync(AgentCommand)(json);
    if (decoded._tag !== "InstallGame" || decoded.steamLogin === null)
      throw new Error("expected InstallGame with steamLogin");
    // Redacted: ни String(), ни JSON.stringify не печатают сам токен.
    expect(Redacted.isRedacted(decoded.steamLogin.refreshToken)).toBe(true);
    expect(String(decoded.steamLogin.refreshToken)).not.toContain("tok");
    expect(JSON.stringify(decoded)).not.toContain("tok");
    // Кодирование обратно отдаёт исходный JSON — токен всё же уходит агенту
    // по WebSocket, Redacted только защищает от случайного лога/печати.
    expect(Schema.encodeSync(AgentCommand)(decoded)).toEqual(json);
  });

  it("AgentConnect без hardware/versions декодируется (старый агент совместим)", () => {
    const base = {
      token: "cgw_test",
      workerId: "w1",
      publicIp: "203.0.113.7",
      slots: 1,
      udpPortBase: 59000,
      running: [],
      roles: ["worker"],
      installs: [],
    } as const;
    expect(
      Schema.encodeSync(AgentConnect)(
        Schema.decodeUnknownSync(AgentConnect)(base),
      ),
    ).toEqual(base);
  });

  it("AgentConnect требует токен сервера и прячет его в Redacted", () => {
    const { token: _, ...withoutToken } = {
      token: "cgw_s3cr3t",
      workerId: "w1",
      publicIp: "203.0.113.7",
      slots: 1,
      udpPortBase: 59000,
      running: [],
      roles: ["worker"],
      installs: [],
    } as const;
    expect(() =>
      Schema.decodeUnknownSync(AgentConnect)(withoutToken),
    ).toThrow();
    const decoded = Schema.decodeUnknownSync(AgentConnect)({
      ...withoutToken,
      token: "cgw_s3cr3t",
    });
    expect(Redacted.isRedacted(decoded.token)).toBe(true);
    expect(Redacted.value(decoded.token)).toBe("cgw_s3cr3t");
    expect(JSON.stringify(decoded)).not.toContain("cgw_s3cr3t");
    // По проводу токен уходит исходной строкой.
    expect(Schema.encodeSync(AgentConnect)(decoded).token).toBe("cgw_s3cr3t");
  });

  it("AgentConnect с hardware/versions декодируется", () => {
    const withExtras = {
      token: "cgw_test",
      workerId: "w1",
      publicIp: "203.0.113.7",
      slots: 1,
      udpPortBase: 59000,
      running: [],
      roles: ["worker"],
      installs: [],
      hardware: {
        cpuModel: "AMD Ryzen 5 2600X Six-Core Processor",
        cpuCores: 6,
        cpuThreads: 12,
        memoryBytes: 32795732 * 1024,
        gpus: [
          {
            name: "NVIDIA GeForce GTX 1650 SUPER",
            memoryBytes: 4096 * 2 ** 20,
          },
        ],
        disks: [
          {
            name: "nvme0n1",
            kind: "nvme",
            sizeBytes: 488397168 * 512,
            raidLevel: null,
            members: [],
          },
        ],
      },
      versions: {
        agentCommit: "abc1234",
        sessionImage: "cg-session:latest",
        driver: "550.163.01",
        steamClientBuiltAt: "2026-10-28T00:00:00.000Z",
      },
    } as const;
    expect(
      Schema.encodeSync(AgentConnect)(
        Schema.decodeUnknownSync(AgentConnect)(withExtras),
      ),
    ).toEqual(withExtras);
  });

  it("AgentReport WorkerStats декодируется", () => {
    const stats: WorkerStats = {
      cpuPercent: 42,
      memory: { totalBytes: 100, usedBytes: 50, cacheBytes: 10 },
      gpus: [
        {
          utilPercent: 10,
          encoderPercent: 0,
          temperatureC: 40,
          memoryUsedBytes: 1,
          memoryTotalBytes: 2,
        },
      ],
      filesystems: [
        {
          purposes: ["scratch", "steamClient"],
          totalBytes: 100,
          usedBytes: 50,
          freeBytes: 50,
        },
      ],
      uptimeSeconds: 12345,
    };
    const report = { _tag: "WorkerStats", stats } as const;
    expect(Schema.decodeUnknownSync(AgentReport)(report)).toEqual(report);
    // Список библиотеки (роль gamestore) — необязательный.
    const withLibrary = {
      _tag: "WorkerStats",
      stats: {
        ...stats,
        library: [{ appId: 2379780, name: "Balatro", sizeBytes: 67108864 }],
      },
    } as const;
    expect(Schema.decodeUnknownSync(AgentReport)(withLibrary)).toEqual(
      withLibrary,
    );
    expect(() =>
      Schema.decodeUnknownSync(WorkerStats)({
        ...stats,
        library: [{ appId: 1, name: "x", sizeBytes: -1 }],
      }),
    ).toThrow();
  });

  it("DeleteGame, GameDeleted и GameDeleteFailed декодируются", () => {
    const command = { _tag: "DeleteGame", appId: 2379780 } as const;
    expect(Schema.decodeUnknownSync(AgentCommand)(command)).toEqual(command);
    const deleted = { _tag: "GameDeleted", appId: 2379780 } as const;
    expect(Schema.decodeUnknownSync(AgentReport)(deleted)).toEqual(deleted);
    const failed = {
      _tag: "GameDeleteFailed",
      appId: 2379780,
      reason: "Игра сейчас устанавливается",
    } as const;
    expect(Schema.decodeUnknownSync(AgentReport)(failed)).toEqual(failed);
    expect(() =>
      Schema.decodeUnknownSync(AgentCommand)({
        _tag: "DeleteGame",
        appId: 1.5,
      }),
    ).toThrow();
  });

  it("AgentConnect без capabilities декодируется (старый агент)", () => {
    const base = {
      token: "cgw_test",
      workerId: "w1",
      publicIp: "203.0.113.7",
      slots: 1,
      udpPortBase: 59000,
      running: [],
      roles: ["worker"],
      installs: [],
    } as const;
    const decoded = Schema.decodeUnknownSync(AgentConnect)(base);
    expect(decoded.capabilities).toBeUndefined();
    expect(Schema.encodeSync(AgentConnect)(decoded)).toEqual(base);
  });

  it('AgentConnect с capabilities ["logs"] декодируется', () => {
    const withCaps = {
      token: "cgw_test",
      workerId: "w1",
      publicIp: "203.0.113.7",
      slots: 1,
      udpPortBase: 59000,
      running: [],
      roles: ["worker"],
      installs: [],
      capabilities: ["logs"],
    } as const;
    const decoded = Schema.decodeUnknownSync(AgentConnect)(withCaps);
    expect(decoded.capabilities).toEqual(["logs"]);
    expect(Schema.encodeSync(AgentConnect)(decoded)).toEqual(withCaps);
  });

  it("WorkerVersions: egs необязателен — старый агент без поля и новый с egs: true", () => {
    const old = {
      agentCommit: "abc1234",
      sessionImage: "cg-session:latest",
      driver: null,
      steamClientBuiltAt: null,
    } as const;
    const oldDecoded = Schema.decodeUnknownSync(WorkerVersions)(old);
    expect(oldDecoded.egs).toBeUndefined();
    expect(Schema.encodeSync(WorkerVersions)(oldDecoded)).toEqual(old);
    const withEgs = { ...old, egs: true } as const;
    expect(
      Schema.encodeSync(WorkerVersions)(
        Schema.decodeUnknownSync(WorkerVersions)(withEgs),
      ),
    ).toEqual(withEgs);
  });

  it("AgentCommand FlushLogs round-trips", () => {
    const command = { _tag: "FlushLogs", flushId: "flush-1" } as const;
    expect(Schema.decodeUnknownSync(AgentCommand)(command)).toEqual(command);
  });

  it("ProfileCommit requires steamLoginSeeded", () => {
    const payload = {
      userId: "u1",
      baseVersion: null,
      objectKey: "profiles/u1/a.cgp",
      sizeBytes: 1,
      steamLoginSeeded: true,
    };
    expect(Schema.decodeUnknownSync(ProfileCommit)(payload)).toEqual(payload);
    expect(() =>
      Schema.decodeUnknownSync(ProfileCommit)({
        userId: "u1",
        baseVersion: null,
        objectKey: "profiles/u1/a.cgp",
        sizeBytes: 1,
      }),
    ).toThrow();
  });

  it("ProfileCommit carries Steam libraries, each field optional", () => {
    const payload = {
      userId: "u1",
      baseVersion: 1,
      objectKey: "profiles/u1/a.cgp",
      sizeBytes: 1,
      steamLoginSeeded: false,
      steamLibraries: [
        {
          steamId: "76561198000000001",
          collections: [{ id: "uc-1", name: "Хорроры", appIds: [10] }],
          lastPlayed: { "10": 1700000000 },
        },
        { steamId: "76561198000000002" },
      ],
    };
    expect(Schema.decodeUnknownSync(ProfileCommit)(payload)).toEqual(payload);
  });

  it("StartSession без streamToken декодируется (старый оркестратор)", () => {
    const decoded = Schema.decodeUnknownSync(AgentCommand)(startSessionBase);
    if (decoded._tag !== "StartSession")
      throw new Error("expected StartSession");
    expect(decoded.streamToken).toBeUndefined();
    expect(Schema.encodeSync(AgentCommand)(decoded)).toEqual(startSessionBase);
  });

  it("streamToken декодируется в Redacted, кодируется обратно в строку", () => {
    const json = { ...startSessionBase, streamToken: "strm_s3cr3t" } as const;
    const decoded = Schema.decodeUnknownSync(AgentCommand)(json);
    if (decoded._tag !== "StartSession")
      throw new Error("expected StartSession");
    expect(decoded.streamToken).toBeDefined();
    expect(Redacted.isRedacted(decoded.streamToken)).toBe(true);
    expect(String(decoded.streamToken)).not.toContain("strm_s3cr3t");
    expect(JSON.stringify(decoded)).not.toContain("strm_s3cr3t");
    expect(Schema.encodeSync(AgentCommand)(decoded)).toEqual(json);
  });

  it("StreamReady без protected декодируется", () => {
    const report = {
      _tag: "StreamReady",
      sessionId: "s1",
      streamUrl: "http://cg-session-s1:8080",
    } as const;
    const decoded = Schema.decodeUnknownSync(AgentReport)(report);
    if (decoded._tag !== "StreamReady") throw new Error("expected StreamReady");
    expect(decoded.protected).toBeUndefined();
    expect(Schema.encodeSync(AgentReport)(decoded)).toEqual(report);

    const protectedReport = { ...report, protected: true } as const;
    expect(Schema.decodeUnknownSync(AgentReport)(protectedReport)).toEqual(
      protectedReport,
    );
  });

  it("SetStreamAccess со slot 0 или 5 — ошибка декодирования", () => {
    const base = {
      _tag: "SetStreamAccess",
      sessionId: "s1",
      version: 1,
      tokens: [
        { token: "t1", role: "controller", slot: null, mkControl: false },
      ],
    } as const;
    const decoded = Schema.decodeUnknownSync(AgentCommand)(base);
    expect(Schema.encodeSync(AgentCommand)(decoded)).toEqual(base);
    for (const slot of [0, 5]) {
      expect(() =>
        Schema.decodeUnknownSync(AgentCommand)({
          ...base,
          tokens: [{ ...base.tokens[0], slot }],
        }),
      ).toThrow();
    }
  });

  it("StreamAccessApplied/Failed в AgentReport", () => {
    const applied = {
      _tag: "StreamAccessApplied",
      sessionId: "s1",
      version: 1,
    } as const;
    expect(Schema.decodeUnknownSync(AgentReport)(applied)).toEqual(applied);
    const failed = {
      _tag: "StreamAccessFailed",
      sessionId: "s1",
      version: 1,
      reason: "Selkies не ответил",
    } as const;
    expect(Schema.decodeUnknownSync(AgentReport)(failed)).toEqual(failed);
  });

  it("Steam login putAt goes out in the command and back in ProfileCommit", () => {
    const putAt = "2026-10-29T10:00:00.123Z";
    const json = {
      _tag: "InstallGame",
      jobId: "job-1",
      appId: 570,
      userId: "u1",
      profile: null,
      steamLogin: {
        accountName: "acc",
        steamId: "76561197960287930",
        refreshToken: "tok",
        putAt,
      },
      steamLoginTimeoutSeconds: 90,
    } as const;
    const decoded = Schema.decodeUnknownSync(AgentCommand)(json);
    if (decoded._tag !== "InstallGame" || decoded.steamLogin === null)
      throw new Error("expected InstallGame with steamLogin");
    expect(decoded.steamLogin.putAt).toBe(putAt);
    expect(Schema.encodeSync(AgentCommand)(decoded)).toEqual(json);
    for (const steamLoginPutAt of [putAt, null]) {
      const commit = {
        userId: "u1",
        baseVersion: null,
        objectKey: "profiles/u1/a.cgp",
        sizeBytes: 1,
        steamLoginSeeded: true,
        steamLoginPutAt,
      };
      expect(Schema.decodeUnknownSync(ProfileCommit)(commit)).toEqual(commit);
    }
  });

  it("decodes StartSession with shared mount", () => {
    const json = {
      ...startSessionBase,
      shared: {
        version: "games/570/123/steamapps",
        prefix: {
          path: "games/570/123/prefix/compatdata/570",
          protonBuild: "9.0-4",
        },
        runtimes: ["runtimes/1628350/77/steamapps"],
      },
    } as const;
    const decoded = Schema.decodeUnknownSync(AgentCommand)(json);
    if (decoded._tag !== "StartSession" || decoded.shared === undefined)
      throw new Error("expected StartSession with shared");
    expect(decoded.shared.runtimes).toEqual(["runtimes/1628350/77/steamapps"]);
    expect(Schema.encodeSync(AgentCommand)(decoded)).toEqual(json);
  });

  it("decodes AgentConnect without sharedLibrary", () => {
    const base = {
      token: "cgw_test",
      workerId: "w1",
      publicIp: "203.0.113.7",
      slots: 1,
      udpPortBase: 59000,
      running: [],
      roles: ["worker"],
      installs: [],
    } as const;
    expect(
      Schema.decodeUnknownSync(AgentConnect)(base).sharedLibrary,
    ).toBeUndefined();
    expect(
      Schema.decodeUnknownSync(AgentConnect)({
        ...base,
        sharedLibrary: "ready",
      }).sharedLibrary,
    ).toBe("ready");
  });

  it("PlaceOwnGame в общую библиотеку декодируется", () => {
    const place = {
      _tag: "PlaceOwnGame",
      copyId: "c1",
      slug: "soh",
      version: "2",
      url: "https://s3.example/cg-own-games/packages/1900000001/v.tar.zst?X-Amz-Signature=x",
      sizeBytes: 123456,
      sha256: "a".repeat(64),
      format: "tar.zst",
      command: "bin/game --fullscreen",
      target: "shared",
    } as const;
    const decoded = Schema.decodeUnknownSync(AgentCommand)(place);
    if (decoded._tag !== "PlaceOwnGame") throw new Error(decoded._tag);
    expect(decoded.target).toBe("shared");
    expect(decoded.format).toBe("tar.zst");
    // Подписанная ссылка даёт доступ к пакету: в логах она скрыта.
    expect(Redacted.isRedacted(decoded.url)).toBe(true);
    expect(Redacted.value(decoded.url)).toBe(place.url);
    expect(Schema.encodeSync(AgentCommand)(decoded)).toEqual(place);
  });

  it("PlaceOwnGame отвергает абсолютную команду и неизвестное место", () => {
    const place = {
      _tag: "PlaceOwnGame",
      copyId: "c1",
      slug: "soh",
      version: "2",
      url: "https://s3.example/x",
      sizeBytes: 1,
      sha256: "a".repeat(64),
      format: "zip",
      command: "",
      target: "local",
    } as const;
    expect(() => Schema.decodeUnknownSync(AgentCommand)(place)).not.toThrow();
    expect(() =>
      Schema.decodeUnknownSync(AgentCommand)({ ...place, command: "/bin/sh" }),
    ).toThrow();
    expect(() =>
      Schema.decodeUnknownSync(AgentCommand)({ ...place, target: "nfs" }),
    ).toThrow();
    expect(() =>
      Schema.decodeUnknownSync(AgentCommand)({ ...place, sha256: "abc" }),
    ).toThrow();
  });

  it("GrantOwnGameSpace и RemoveOwnGame декодируются", () => {
    const grant = { _tag: "GrantOwnGameSpace", copyId: "c1" } as const;
    expect(Schema.decodeUnknownSync(AgentCommand)(grant)).toEqual(grant);
    const remove = {
      _tag: "RemoveOwnGame",
      copyId: "c1",
      slug: "soh",
      version: "1",
      target: "local",
    } as const;
    expect(Schema.decodeUnknownSync(AgentCommand)(remove)).toEqual(remove);
  });

  it("отчёты раскладки пакетов декодируются", () => {
    for (const report of [
      { _tag: "OwnGameNeedsSpace", copyId: "c1", sizeBytes: 5_000_000_000 },
      { _tag: "OwnGamePlaced", copyId: "c1" },
      { _tag: "OwnGamePlaceFailed", copyId: "c1", reason: "Мало места" },
      { _tag: "OwnGameRemoved", copyId: "c1" },
      { _tag: "OwnGameRemoveFailed", copyId: "c1", reason: "EBUSY" },
    ] as const)
      expect(Schema.decodeUnknownSync(AgentReport)(report)).toEqual(report);
  });

  it("OWN_GAMES_CAPABILITY проходит в AgentConnect.capabilities", () => {
    const decoded = Schema.decodeUnknownSync(AgentConnect)({
      token: "cgw_test",
      workerId: "w1",
      publicIp: "203.0.113.7",
      slots: 1,
      udpPortBase: 59000,
      running: [],
      roles: ["worker"],
      installs: [],
      capabilities: ["logs", OWN_GAMES_CAPABILITY],
    });
    expect(decoded.capabilities).toContain("own-games-place");
  });
});
