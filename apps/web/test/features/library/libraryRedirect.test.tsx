// `/library` — только редирект на `/app` с `?error=`: Better Auth возвращает ошибку
// привязки Steam как `/library?error=...`, и старые закладки не должны ломаться.
//
// `AppLayout` читает атомы RPC, которые без подмены открывают настоящий WebSocket;
// заглушек `mockRpc` в initial достаточно, чтобы он отрисовал `null` и не упал.
import { describe, expect, it } from "bun:test";
import type { CurrentUserShape, SessionView } from "@cg/rpc";
import { render, waitFor } from "@testing-library/react";
import {
  createMemoryHistory,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { RegistryProvider } from "@effect/atom-react";
import { mockRpc } from "../../moduleStubs";

const meAtom = Atom.make(
  AsyncResult.initial<CurrentUserShape, { readonly _tag: string }>(),
);
const activeSessionAtom = Atom.make(
  AsyncResult.initial<SessionView | null, { readonly _tag: string }>(),
);

mockRpc(() => ({
  meAtom,
  activeSessionAtom,
}));

const { libraryRoute } = await import("../../../src/routes/library");
const { appRoute } = await import("../../../src/routes/app");
const { rootRoute } = await import("../../../src/routes/__root");

const routeTree = rootRoute.addChildren([libraryRoute, appRoute]);

const renderAt = (path: string) => {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  render(
    <RegistryProvider>
      <RouterProvider router={router} />
    </RegistryProvider>,
  );
  return router;
};

describe("library redirect", () => {
  it("redirects /library?error=X to /app?error=X", async () => {
    const router = renderAt("/library?error=X");
    await waitFor(() => expect(router.state.location.pathname).toBe("/app"));
    expect(router.state.location.search).toEqual({ error: "X" });
  });

  it("redirects bare /library to bare /app", async () => {
    const router = renderAt("/library");
    await waitFor(() => expect(router.state.location.pathname).toBe("/app"));
    expect(router.state.location.search).toEqual({});
  });
});
