// Таблица доступа к стриму Selkies (спека «Ссылка на сессию»): чистая функция
// accessTable строит ряды для SetStreamAccess из владельца сессии и гостей
// (задача 2 — sessionGuests), не трогая базу. Остальное (syncAccess,
// StreamAccessListener) — в runner.test.ts поверх SessionRepo/AgentHub.
import { describe, expect, it } from "bun:test";
import { Redacted } from "effect";
import { accessTable } from "../src/StreamAccess";

describe("accessTable", () => {
  it("только владелец — controller, slot 1, mkControl true", () => {
    const table = accessTable({ streamToken: "owner-token" }, [], true);

    expect(table).toHaveLength(1);
    expect(Redacted.value(table[0]!.token)).toBe("owner-token");
    expect(table[0]!.role).toBe("controller");
    expect(table[0]!.slot).toBe(1);
    expect(table[0]!.mkControl).toBe(true);
  });

  it("гость с mk — у владельца mkControl false, гость viewer с mkControl", () => {
    const table = accessTable(
      { streamToken: "owner-token" },
      [{ streamToken: "guest-token", slot: 2, mkControl: true }],
      true,
    );

    expect(table).toHaveLength(2);

    const owner = table.find((e) => Redacted.value(e.token) === "owner-token");
    expect(owner?.role).toBe("controller");
    expect(owner?.mkControl).toBe(false);

    const guest = table.find((e) => Redacted.value(e.token) === "guest-token");
    expect(guest?.role).toBe("viewer");
    expect(guest?.slot).toBe(2);
    expect(guest?.mkControl).toBe(true);
  });

  it("гость с местом 3 — viewer slot 3", () => {
    const table = accessTable(
      { streamToken: "owner-token" },
      [{ streamToken: "guest-token", slot: 3, mkControl: false }],
      true,
    );

    const guest = table.find((e) => Redacted.value(e.token) === "guest-token");
    expect(guest?.role).toBe("viewer");
    expect(guest?.slot).toBe(3);
    expect(guest?.mkControl).toBe(false);
  });

  it("ссылка отозвана — только владелец", () => {
    const table = accessTable(
      { streamToken: "owner-token" },
      [{ streamToken: "guest-token", slot: 2, mkControl: false }],
      false,
    );

    expect(table).toHaveLength(1);
    expect(Redacted.value(table[0]!.token)).toBe("owner-token");
    expect(table[0]!.role).toBe("controller");
    expect(table[0]!.mkControl).toBe(true);
  });
});
