import { describe, expect, it } from "bun:test";
import type { SessionView } from "@cg/rpc";
import { serverOffset } from "../../../src/shared/lib/serverClock";
import { markReceived } from "../../../src/shared/lib/receivedAt";

describe("serverOffset", () => {
  it("поправка с загрузки действует и в игре, когда `timing` уже нет", () => {
    const at = Date.parse("2026-12-23T10:00:00.000Z");
    const loading = {
      timing: { serverNow: "2026-12-23T09:57:00.000Z" },
    } as SessionView;
    markReceived(loading, at);
    expect(serverOffset(loading)).toBe(-180_000);
    expect(serverOffset({ timing: null } as SessionView)).toBe(-180_000);

    // Модуль общий на весь прогон — возвращаем нулевую поправку.
    const same = {
      timing: { serverNow: "2026-12-23T10:00:00.000Z" },
    } as SessionView;
    markReceived(same, at);
    expect(serverOffset(same)).toBe(0);
  });
});
