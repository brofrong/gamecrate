import { afterAll, afterEach, describe, expect, it, spyOn } from "bun:test";
import type { AdminOwnGameDetail, AdminOwnGameVersion } from "@cg/rpc";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Effect } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { toast } from "sonner";
import { mockRpc } from "../../../moduleStubs";

/** Имена вызванных RPC по порядку и их аргументы. */
const calls: Array<{ name: string; arg: unknown }> = [];
const recorder = <A,>(name: string, result: () => A) =>
  Atom.fn((arg: unknown) => {
    calls.push({ name, arg });
    return Effect.succeed<unknown>(result());
  });

/** Игра на тест: `Atom.family` кеширует атом по appId, поэтому у каждого теста свой appId. */
const details: Record<number, AdminOwnGameDetail> = {};

let uploadStatusResult: unknown = "notFound";

const NEW_VERSION_ID = "33333333-3333-3333-3333-333333333333";

mockRpc(() => ({
  adminOwnGameAtom: Atom.family((appId: number) =>
    Atom.make(AsyncResult.success(details[appId] ?? ("notFound" as const))),
  ),
  adminRetryOwnCopyAtom: recorder("retryCopy", () => "ok" as const),
  adminRetryOwnCopyArgs: (copyId: string) => ({
    payload: { copyId },
    reactivityKeys: ["admin"],
  }),
  adminDeleteOwnGameAtom: recorder("delete", () => "ok" as const),
  adminDeleteOwnGameArgs: (appId: number) => ({
    payload: { appId },
    reactivityKeys: ["admin"],
  }),
  adminOwnUploadStatusAtom: recorder("uploadStatus", () => uploadStatusResult),
  adminCompleteOwnUploadAtom: recorder("completeUpload", () => "ok" as const),
  adminCompleteOwnUploadArgs: (versionId: string) => ({
    payload: { versionId },
    reactivityKeys: ["admin"],
  }),
  adminCancelOwnUploadAtom: recorder("cancelUpload", () => "ok" as const),
  adminCancelOwnUploadArgs: (versionId: string) => ({
    payload: { versionId },
    reactivityKeys: ["admin"],
  }),
  adminStartOwnUploadAtom: recorder("startUpload", () => ({
    versionId: NEW_VERSION_ID,
    partBytes: 10,
  })),
  adminStartOwnUploadArgs: (payload: unknown) => ({
    payload,
    reactivityKeys: ["admin"],
  }),
}));

const { OwnGamePage } =
  await import("../../../../src/features/admin/ownGames/OwnGamePage");

const toastSuccess = spyOn(toast, "success").mockImplementation(() => "");
const toastInfo = spyOn(toast, "info").mockImplementation(() => "");
afterAll(() => {
  toastSuccess.mockRestore();
  toastInfo.mockRestore();
});

const realFetch = globalThis.fetch;
const fetched: Array<{ url: string; method: string | undefined }> = [];

afterEach(() => {
  globalThis.fetch = realFetch;
  calls.length = 0;
  fetched.length = 0;
  uploadStatusResult = "notFound";
  toastSuccess.mockClear();
});

/** `status(url)` — код ответа на PUT части; по умолчанию все части принимаются. */
const stubFetch = (status: (url: string) => number = () => 204) => {
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      fetched.push({ url: String(input), method: init?.method });
      return new Response(null, { status: status(String(input)) });
    },
    { preconnect: realFetch.preconnect },
  );
};

const VERSION_ID = "22222222-2222-2222-2222-222222222222";

const readyVersion: AdminOwnGameVersion = {
  id: "11111111-1111-1111-1111-111111111111",
  version: "1",
  state: "ready",
  sizeBytes: 1024,
  fileName: "game.tar.gz",
  uploadedParts: 0,
  uploadedAt: "2026-12-14T09:00:00.000Z",
  createdAt: "2026-12-14T08:00:00.000Z",
  error: null,
};

const uploadingVersion: AdminOwnGameVersion = {
  id: VERSION_ID,
  version: "2",
  state: "uploading",
  sizeBytes: 25,
  fileName: "game.tar.gz",
  uploadedParts: 1,
  uploadedAt: null,
  createdAt: "2026-12-14T10:00:00.000Z",
  error: null,
};

const seed = (
  appId: number,
  patch: Partial<AdminOwnGameDetail> = {},
): number => {
  details[appId] = {
    appId,
    slug: "kub",
    name: "Сборка куба",
    version: "1",
    published: false,
    description: "",
    controls: [],
    source: null,
    images: { cover: null, header: null, hero: null, screenshots: [] },
    requirements: null,
    versions: [readyVersion],
    copies: [],
    ...patch,
  };
  return appId;
};

const callsOf = (name: string) => calls.filter((c) => c.name === name);

const archive = (size: number) =>
  new File([new Uint8Array(size)], "game.tar.gz", {
    type: "application/gzip",
  });

describe("страница игры «Из ящика»", () => {
  it("копия с ошибкой показывает текст, «Повторить» вызывает retryCopy", async () => {
    const appId = seed(1900000101, {
      copies: [
        {
          id: "c-ok",
          version: "1",
          place: "brofrong",
          placeName: "brofrong",
          state: "ready",
          error: null,
        },
        {
          id: "c-failed",
          version: "1",
          place: "shared",
          placeName: "Общая библиотека",
          state: "failed",
          error: "Нет файла запуска",
        },
      ],
    });
    render(<OwnGamePage appId={appId} onDeleted={() => {}} />);

    const failedRow = (await screen.findByText("Нет файла запуска")).closest(
      "tr",
    );
    if (failedRow === null) throw new Error("row not found");
    expect(within(failedRow).getByText("Общая библиотека")).toBeTruthy();
    const okRow = screen.getByText("brofrong").closest("tr");
    if (okRow === null) throw new Error("row not found");
    expect(
      within(okRow).queryByRole("button", { name: "Повторить" }),
    ).toBeNull();

    fireEvent.click(
      within(failedRow).getByRole("button", { name: "Повторить" }),
    );
    await waitFor(() => expect(callsOf("retryCopy")).toHaveLength(1));
    expect(callsOf("retryCopy")[0]?.arg).toEqual({
      payload: { copyId: "c-failed" },
      reactivityKeys: ["admin"],
    });
  });

  it("версия в загрузке показывает «Продолжить» и «Отменить загрузку»", async () => {
    const appId = seed(1900000102, {
      versions: [readyVersion, uploadingVersion],
    });
    render(<OwnGamePage appId={appId} onDeleted={() => {}} />);

    expect(
      await screen.findByRole("button", { name: "Продолжить" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Отменить загрузку" }),
    ).toBeTruthy();
  });

  it("собранная версия ждёт проверки: без «Продолжить»", async () => {
    const appId = seed(1900000103, {
      versions: [
        readyVersion,
        { ...uploadingVersion, uploadedAt: "2026-12-14T10:05:00.000Z" },
      ],
    });
    render(<OwnGamePage appId={appId} onDeleted={() => {}} />);

    expect(await screen.findByText("Проверяется")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Продолжить" })).toBeNull();
  });

  it("файл другого размера — «Это другой файл», части не шлются", async () => {
    stubFetch();
    const appId = seed(1900000104, {
      versions: [readyVersion, uploadingVersion],
    });
    render(<OwnGamePage appId={appId} onDeleted={() => {}} />);

    fireEvent.change(await screen.findByLabelText("Файл для версии 2"), {
      target: { files: [archive(26)] },
    });
    expect(await screen.findByText("Это другой файл")).toBeTruthy();
    expect(callsOf("uploadStatus")).toHaveLength(0);
    expect(fetched).toHaveLength(0);
  });

  it("«Продолжить» досылает только недостающие части и закрывает загрузку", async () => {
    stubFetch();
    uploadStatusResult = {
      parts: [1],
      partBytes: 10,
      sizeBytes: 25,
      fileName: "game.tar.gz",
    };
    const appId = seed(1900000105, {
      versions: [readyVersion, uploadingVersion],
    });
    render(<OwnGamePage appId={appId} onDeleted={() => {}} />);

    fireEvent.change(await screen.findByLabelText("Файл для версии 2"), {
      target: { files: [archive(25)] },
    });
    await waitFor(() => expect(callsOf("completeUpload")).toHaveLength(1));
    expect(callsOf("uploadStatus")[0]?.arg).toEqual({
      payload: { versionId: VERSION_ID },
    });
    expect(fetched.map((f) => [f.method, f.url])).toEqual(
      [2, 3].map((n) => [
        "PUT",
        `/api/admin/own-games/uploads/${VERSION_ID}/parts/${n}`,
      ]),
    );
    expect(callsOf("completeUpload")[0]?.arg).toEqual({
      payload: { versionId: VERSION_ID },
      reactivityKeys: ["admin"],
    });
  });

  it("повтор «Новой версии» после сбоя части досылает в ту же версию, без второго startUpload", async () => {
    const partUrl = (n: number) =>
      `/api/admin/own-games/uploads/${NEW_VERSION_ID}/parts/${n}`;
    stubFetch((url) => (url === partUrl(2) ? 403 : 204));
    const appId = seed(1900000110);
    render(<OwnGamePage appId={appId} onDeleted={() => {}} />);

    fireEvent.click(
      await screen.findByRole("button", { name: "Новая версия" }),
    );
    fireEvent.change(screen.getByLabelText("Архив игры"), {
      target: { files: [archive(25)] },
    });
    fireEvent.click(screen.getByRole("button", { name: "Загрузить" }));
    expect(await screen.findByText("Нет доступа: войдите заново")).toBeTruthy();
    expect(callsOf("startUpload")).toHaveLength(1);

    fetched.length = 0;
    stubFetch();
    uploadStatusResult = {
      parts: [1],
      partBytes: 10,
      sizeBytes: 25,
      fileName: "game.tar.gz",
    };
    fireEvent.click(screen.getByRole("button", { name: "Загрузить" }));

    await waitFor(() => expect(callsOf("completeUpload")).toHaveLength(1));
    expect(callsOf("startUpload")).toHaveLength(1);
    expect(callsOf("uploadStatus")[0]?.arg).toEqual({
      payload: { versionId: NEW_VERSION_ID },
    });
    expect(fetched.map((f) => f.url)).toEqual([partUrl(2), partUrl(3)]);
    expect(callsOf("completeUpload")[0]?.arg).toEqual({
      payload: { versionId: NEW_VERSION_ID },
      reactivityKeys: ["admin"],
    });
  });

  it("уход со страницы обрывает загрузку частей", async () => {
    const signals: AbortSignal[] = [];
    globalThis.fetch = Object.assign(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          if (signal == null) return;
          signals.push(signal);
          signal.addEventListener("abort", () => reject(signal.reason));
        }),
      { preconnect: realFetch.preconnect },
    );
    uploadStatusResult = {
      parts: [],
      partBytes: 10,
      sizeBytes: 25,
      fileName: "game.tar.gz",
    };
    const appId = seed(1900000109, {
      versions: [readyVersion, uploadingVersion],
    });
    const view = render(<OwnGamePage appId={appId} onDeleted={() => {}} />);

    fireEvent.change(await screen.findByLabelText("Файл для версии 2"), {
      target: { files: [archive(25)] },
    });
    await waitFor(() => expect(signals).toHaveLength(1));
    view.unmount();

    expect(signals[0]?.aborted).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(signals).toHaveLength(1);
    expect(callsOf("completeUpload")).toHaveLength(0);
  });

  it("«Удалить игру» спрашивает подтверждение, затем delete и назад к списку", async () => {
    const appId = seed(1900000106);
    let deleted = 0;
    render(<OwnGamePage appId={appId} onDeleted={() => deleted++} />);

    fireEvent.click(
      await screen.findByRole("button", { name: "Удалить игру" }),
    );
    const dialog = await screen.findByRole("alertdialog");
    expect(callsOf("delete")).toHaveLength(0);

    fireEvent.click(within(dialog).getByRole("button", { name: "Удалить" }));
    await waitFor(() => expect(deleted).toBe(1));
    expect(callsOf("delete")[0]?.arg).toEqual({
      payload: { appId },
      reactivityKeys: ["admin"],
    });
  });

  it("переключатель публикации подписан по состоянию", async () => {
    const appId = seed(1900000107, { published: true });
    render(<OwnGamePage appId={appId} onDeleted={() => {}} />);
    expect(await screen.findByText("Открыта игрокам")).toBeTruthy();

    const hidden = seed(1900000108, { published: false });
    render(<OwnGamePage appId={hidden} onDeleted={() => {}} />);
    expect(await screen.findByText("Скрыта от игроков")).toBeTruthy();
  });
});
