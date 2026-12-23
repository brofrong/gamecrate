import { describe, expect, it } from "bun:test";
import type { PendingSurvey } from "@cg/rpc";
import { RegistryProvider } from "@effect/atom-react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Effect } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { mockRpc } from "../../moduleStubs";

const pending: PendingSurvey = {
  sessionId: "0b5c1a52-7f4e-4f1e-9a43-3c1d2e5f6a7b",
  appId: 620,
  gameName: "Portal 2",
  store: "steam",
};

const meAtom = Atom.make(AsyncResult.success({ id: "u1" }));
const feedbackPendingAtom = Atom.make(AsyncResult.success(pending));
let dismissed: Array<string> = [];
const dismissFeedbackAtom = Atom.fn(
  (arg: { readonly payload: { readonly sessionId: string } }) => {
    dismissed.push(arg.payload.sessionId);
    return Effect.succeed(undefined);
  },
);

mockRpc(() => ({ meAtom, feedbackPendingAtom, dismissFeedbackAtom }));

const { FeedbackPopup } =
  await import("../../../src/features/feedback/FeedbackPopup");
const { feedbackPopupHiddenOn } =
  await import("../../../src/features/feedback/popupPages");

const renderAt = (path: string) => {
  const router = createRouter({
    routeTree: createRootRoute({
      component: FeedbackPopup,
      notFoundComponent: () => null,
    }),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  return render(
    <RegistryProvider>
      <RouterProvider router={router} />
    </RegistryProvider>,
  );
};

describe("карточка отзыва", () => {
  it("висит поверх страницы, а не в её потоке", async () => {
    renderAt("/");
    const popup = await screen.findByRole("region", { name: "Отзыв об игре" });
    expect(popup.textContent).toContain("Portal 2");
    expect(popup.classList.contains("fixed")).toBe(true);
    expect(popup.classList.contains("relative")).toBe(false);
  });

  it("открывает опрос", async () => {
    renderAt("/");
    fireEvent.click(
      await screen.findByRole("button", { name: "Оставить отзыв" }),
    );
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });

  it("крестик прячет карточку и запоминает отказ на сервере", async () => {
    dismissed = [];
    renderAt("/");
    fireEvent.click(await screen.findByRole("button", { name: "Скрыть" }));
    expect(screen.queryByRole("region", { name: "Отзыв об игре" })).toBeNull();
    await waitFor(() => expect(dismissed).toEqual([pending.sessionId]));
  });

  it("не показывается в плеере, на загрузке игры, у гостя, в админке и на входе", () => {
    for (const path of [
      "/session/abc",
      "/launch/620",
      "/w/x1y2z3",
      "/admin",
      "/login",
    ]) {
      expect(feedbackPopupHiddenOn(path)).toBe(true);
    }
    for (const path of ["/", "/app", "/app/game/10", "/app/profile"]) {
      expect(feedbackPopupHiddenOn(path)).toBe(false);
    }
  });
});
