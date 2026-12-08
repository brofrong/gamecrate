import { describe, expect, it } from "bun:test";
import { Redacted, Schema } from "effect";
import {
  AgentCommand,
  type EgsLaunch,
  type EgsInstall,
} from "../src/agent";
import {
  EGS_APP_ID_MAX,
  EGS_APP_ID_MIN,
  isEgsAppId,
  withEgsSettingsDefaults,
} from "../src/egs";

describe("isEgsAppId", () => {
  it("границы диапазона appId Epic Games Store", () => {
    expect(isEgsAppId(EGS_APP_ID_MIN - 1)).toBe(false);
    expect(isEgsAppId(1_799_999_999)).toBe(false);
    expect(isEgsAppId(EGS_APP_ID_MIN)).toBe(true);
    expect(isEgsAppId(1_800_000_000)).toBe(true);
    expect(isEgsAppId(EGS_APP_ID_MAX)).toBe(true);
    expect(isEgsAppId(1_899_999_999)).toBe(true);
    expect(isEgsAppId(1_900_000_000)).toBe(false); // своя игра, не Epic
    expect(isEgsAppId(620)).toBe(false); // Steam-приложение
  });
});

describe("withEgsSettingsDefaults", () => {
  it("по умолчанию магазин выключен", () => {
    expect(withEgsSettingsDefaults({})).toEqual({ enabled: false });
    expect(withEgsSettingsDefaults(null)).toEqual({ enabled: false });
  });

  it("сохраняет заданное значение", () => {
    expect(withEgsSettingsDefaults({ enabled: true })).toEqual({
      enabled: true,
    });
  });
});

describe("StartSession/InstallGame с Epic", () => {
  it("StartSession хранит exchangeCode в Redacted и не печатает его", () => {
    const json = {
      _tag: "StartSession",
      sessionId: "s1",
      userId: "u1",
      appId: 1_800_000_001,
      slot: 0,
      udpPort: 59000,
      profile: null,
      steamLogin: null,
      egs: {
        appName: "Fortnite",
        exchangeCode: "EXCH-SECRET",
        accountId: "epic-acc-1",
        displayName: "Игрок",
      },
    } as const;
    const decoded = Schema.decodeUnknownSync(AgentCommand)(json);
    if (decoded._tag !== "StartSession" || decoded.egs === undefined) {
      throw new Error("expected StartSession with egs");
    }
    const egs: EgsLaunch = decoded.egs;
    expect(Redacted.isRedacted(egs.exchangeCode)).toBe(true);
    expect(String(egs.exchangeCode)).not.toContain("EXCH-SECRET");
    expect(JSON.stringify(decoded)).not.toContain("EXCH-SECRET");
    expect(Redacted.value(egs.exchangeCode)).toBe("EXCH-SECRET");
    // Кодирование обратно отдаёт исходную строку — секрет всё же уходит агенту по WebSocket.
    expect(Schema.encodeSync(AgentCommand)(decoded)).toEqual(json);
  });

  it("старые StartSession и InstallGame без egs декодируются (совместимость)", () => {
    const start = {
      _tag: "StartSession",
      sessionId: "s1",
      userId: "u1",
      appId: 570,
      slot: 0,
      udpPort: 59000,
      profile: null,
      steamLogin: null,
    } as const;
    expect(Schema.decodeUnknownSync(AgentCommand)(start)).toEqual(start);

    const install = {
      _tag: "InstallGame",
      jobId: "job-1",
      appId: 570,
      userId: "u1",
      profile: null,
      steamLogin: null,
      steamLoginTimeoutSeconds: 90,
    } as const;
    expect(Schema.decodeUnknownSync(AgentCommand)(install)).toEqual(install);
  });

  it("InstallGame хранит exchangeCode в Redacted", () => {
    const json = {
      _tag: "InstallGame",
      jobId: "job-1",
      appId: 1_800_000_001,
      userId: "u1",
      profile: null,
      steamLogin: null,
      steamLoginTimeoutSeconds: 90,
      egs: {
        appName: "Fortnite",
        exchangeCode: "EXCH-SECRET-2",
        update: false,
      },
    } as const;
    const decoded = Schema.decodeUnknownSync(AgentCommand)(json);
    if (decoded._tag !== "InstallGame" || decoded.egs === undefined) {
      throw new Error("expected InstallGame with egs");
    }
    const egs: EgsInstall = decoded.egs;
    expect(Redacted.isRedacted(egs.exchangeCode)).toBe(true);
    expect(JSON.stringify(decoded)).not.toContain("EXCH-SECRET-2");
    expect(Schema.encodeSync(AgentCommand)(decoded)).toEqual(json);
  });
});
