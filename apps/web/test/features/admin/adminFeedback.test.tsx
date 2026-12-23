// Подтверждение ошибки: кнопка только у баг-репорта, повторное нажатие снимает отметку.
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import type { AdminFeedback } from "@cg/rpc";
import { RegistryProvider } from "@effect/atom-react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Effect } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { toast } from "sonner";
import { mockRpc } from "../../moduleStubs";

const calls: Array<unknown> = [];
let answer: Effect.Effect<boolean, string> = Effect.succeed(true);

const bug: AdminFeedback = {
  id: "b1",
  kind: "bug",
  createdAt: "2026-12-26T12:00:00.000Z",
  userId: "u1",
  userName: "Игрок",
  userEmail: null,
  sessionId: null,
  appId: null,
  gameName: null,
  answers: null,
  text: "кнопка не жмётся",
  page: "/app",
  userAgent: null,
  images: [],
  confirmed: false,
};

let items: ReadonlyArray<AdminFeedback> = [];

mockRpc(() => ({
  adminFeedbackAtom: Atom.family(() =>
    Atom.make(() => AsyncResult.success(items)),
  ),
  adminConfirmBugAtom: Atom.fn((arg: { payload: unknown }) => {
    calls.push(arg.payload);
    return answer;
  }),
}));

const { FeedbackTab } = await import("../../../src/features/admin");

const show = (...list: ReadonlyArray<AdminFeedback>) => {
  items = list;
  calls.length = 0;
  answer = Effect.succeed(true);
  render(
    <RegistryProvider>
      <FeedbackTab />
    </RegistryProvider>,
  );
};

afterEach(cleanup);

describe("«Отзывы»: подтвердить ошибку", () => {
  it("подтверждает неподтверждённую", async () => {
    show(bug);
    const button = screen.getByRole("button", { name: "Подтвердить ошибку" });
    expect(button.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(button);
    await waitFor(() => expect(calls).toEqual([{ id: "b1", confirmed: true }]));
  });

  it("повторное нажатие снимает отметку", async () => {
    show({ ...bug, confirmed: true });
    const button = screen.getByRole("button", { name: "Ошибка подтверждена" });
    expect(button.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(button);
    await waitFor(() =>
      expect(calls).toEqual([{ id: "b1", confirmed: false }]),
    );
  });

  it("у опроса кнопки нет", () => {
    show({ ...bug, kind: "survey", text: null });
    expect(screen.queryByRole("button", { name: /ошибк/i })).toBeNull();
  });

  it("сбой — тост", async () => {
    const error = spyOn(toast, "error");
    show(bug);
    answer = Effect.fail("нет сети");
    fireEvent.click(screen.getByRole("button", { name: "Подтвердить ошибку" }));
    await waitFor(() =>
      expect(error).toHaveBeenCalledWith("Не удалось изменить отметку"),
    );
    error.mockRestore();
  });
});
