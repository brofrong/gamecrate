// Плашка обновления не должна появляться в игре и в очереди: установка закроет приложение.
import { describe, expect, it } from "bun:test";
import { RegistryProvider } from "@effect/atom-react";
import { render } from "@testing-library/react";
import { Cause } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { mockRpc } from "../../moduleStubs";

type Result<A> = AsyncResult.AsyncResult<A, { readonly _tag: string }>;
const meAtom = Atom.make<Result<{ readonly id: string }>>(
  AsyncResult.initial(),
);
const activeSessionAtom = Atom.make<Result<{ readonly id: string } | null>>(
  AsyncResult.initial(),
);
mockRpc(() => ({ meAtom, activeSessionAtom }));

const { WithoutSession } =
  await import("../../../src/features/session/WithoutSession");

const me = AsyncResult.success({ id: "u1" });
const guest: Result<{ readonly id: string }> = AsyncResult.failure(
  Cause.fail({ _tag: "Unauthorized" }),
);

const shown = (
  account: Result<{ readonly id: string }>,
  active: Result<{ readonly id: string } | null>,
): boolean => {
  const { container, unmount } = render(
    <RegistryProvider
      initialValues={[
        [meAtom, account] as const,
        [activeSessionAtom, active] as const,
      ]}
    >
      <WithoutSession>ok</WithoutSession>
    </RegistryProvider>,
  );
  const visible = container.textContent === "ok";
  unmount();
  return visible;
};

describe("WithoutSession", () => {
  it("shows children to a guest and to a player without a session", () => {
    expect(shown(guest, AsyncResult.initial())).toBe(true);
    expect(shown(me, AsyncResult.success(null))).toBe(true);
  });

  it("hides them while a session exists or is not known yet", () => {
    expect(shown(me, AsyncResult.success({ id: "s1" }))).toBe(false);
    expect(shown(me, AsyncResult.initial())).toBe(false);
    expect(shown(AsyncResult.initial(), AsyncResult.success(null))).toBe(false);
  });
});
