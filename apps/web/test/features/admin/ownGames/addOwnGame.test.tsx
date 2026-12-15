import { afterAll, afterEach, describe, expect, it, spyOn } from "bun:test";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Effect } from "effect";
import { Atom } from "effect/reactivity";
import { toast } from "sonner";
import { mockRpc } from "../../../moduleStubs";

/** Имена вызванных RPC по порядку и их аргументы. */
const calls: Array<{ name: string; arg: unknown }> = [];
/** Ответы, которые тест придержал: очередной вызов RPC ждёт первый из очереди. */
const held: Record<string, Array<Promise<unknown>>> = {};
const recorder = <A,>(name: string, result: () => A) =>
  Atom.fn((arg: unknown) => {
    calls.push({ name, arg });
    const pending = held[name]?.shift();
    return pending === undefined
      ? Effect.sync<unknown>(result)
      : Effect.promise(() => pending);
  });

/** Придержать ответ следующего вызова `name`; вернёт, чем его отпустить. */
const hold = (name: string) => {
  const { promise, resolve } = Promise.withResolvers<unknown>();
  (held[name] ??= []).push(promise);
  return resolve;
};

let createResult: { appId: number } | "slugTaken" = { appId: 1900000007 };
let completeResult: "ok" | "missingParts" | "notFound" = "ok";
/** Ответ `completeUpload` теряется: RPC падает, хотя api загрузку уже собрал. */
let completeLost = false;
let statusResult: "parts" | "notFound" = "parts";

mockRpc(() => ({
  adminCreateOwnGameAtom: recorder("create", () => createResult),
  adminCreateOwnGameArgs: (name: string, slug: string) => ({
    payload: { name, slug },
    reactivityKeys: ["admin"],
  }),
  adminSaveOwnGameCardAtom: recorder("saveCard", () => "ok" as const),
  adminSaveOwnGameCardArgs: (card: unknown) => ({
    payload: card,
    reactivityKeys: ["admin"],
  }),
  adminSetGameRequirementsAtom: recorder("setRequirements", () => true),
  adminSetGameRequirementsArgs: (appId: number, requirements: unknown) => ({
    payload: { appId, requirements },
    reactivityKeys: ["admin"],
  }),
  adminStartOwnUploadAtom: recorder("startUpload", () => ({
    versionId: "11111111-1111-1111-1111-111111111111",
    partBytes: 10,
  })),
  adminStartOwnUploadArgs: (payload: unknown) => ({
    payload,
    reactivityKeys: ["admin"],
  }),
  adminCompleteOwnUploadAtom: recorder("completeUpload", () => {
    if (completeLost) throw new Error("соединение оборвалось");
    return completeResult;
  }),
  adminCompleteOwnUploadArgs: (versionId: string) => ({
    payload: { versionId },
    reactivityKeys: ["admin"],
  }),
  adminOwnUploadStatusAtom: recorder("uploadStatus", () =>
    statusResult === "notFound"
      ? "notFound"
      : {
          parts: [1, 3],
          partBytes: 10,
          sizeBytes: 25,
          fileName: "game.tar.gz",
        },
  ),
}));

const { AddOwnGameDialog } =
  await import("../../../../src/features/admin/ownGames/AddOwnGameDialog");

// Шпион, а не `mock.module("sonner")`: подмена модуля живёт весь прогон `bun test`.
const toastSuccess = spyOn(toast, "success").mockImplementation(() => "");
afterAll(() => toastSuccess.mockRestore());

const realFetch = globalThis.fetch;
const fetched: Array<{ url: string; method: string | undefined }> = [];

afterEach(() => {
  globalThis.fetch = realFetch;
  calls.length = 0;
  fetched.length = 0;
  for (const name of Object.keys(held)) delete held[name];
  toastSuccess.mockClear();
  createResult = { appId: 1900000007 };
  completeResult = "ok";
  completeLost = false;
  statusResult = "parts";
});

const stubFetch = () => {
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      fetched.push({ url: String(input), method: init?.method });
      return new Response(null, { status: 204 });
    },
    { preconnect: realFetch.preconnect },
  );
};

const archive = () =>
  new File([new Uint8Array(25)], "game.tar.gz", {
    type: "application/gzip",
  });

function openDialog() {
  render(<AddOwnGameDialog />);
  fireEvent.click(screen.getByRole("button", { name: "Добавить игру" }));
}

const submit = () => screen.getByRole("button", { name: "Создать игру" });

const reopen = () =>
  fireEvent.click(screen.getByRole("button", { name: "Добавить игру" }));

const close = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Закрыть" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
};

const fillName = (name: string) =>
  fireEvent.change(screen.getByLabelText("Название"), {
    target: { value: name },
  });

const callsOf = (name: string) => calls.filter((c) => c.name === name);

/** Дать отпущенному ответу RPC дойти до компонента. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

const pickArchive = (file: File) =>
  fireEvent.change(screen.getByLabelText("Архив игры"), {
    target: { files: [file] },
  });

describe("«Добавить игру»", () => {
  it("пустое название — кнопка неактивна", () => {
    openDialog();
    pickArchive(archive());
    expect((submit() as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(screen.getByLabelText("Название"), {
      target: { value: "Сборка куба" },
    });
    expect((submit() as HTMLButtonElement).disabled).toBe(false);
  });

  it("slug предлагается из названия и правится", () => {
    openDialog();
    fireEvent.change(screen.getByLabelText("Название"), {
      target: { value: "Сборка куба" },
    });
    const slug = screen.getByLabelText("Slug") as HTMLInputElement;
    expect(slug.value).toBe("sborka-kuba");

    fireEvent.change(slug, { target: { value: "kub" } });
    fireEvent.change(screen.getByLabelText("Название"), {
      target: { value: "Сборка куба 2" },
    });
    expect(slug.value).toBe("kub");
  });

  it("отправка вызывает create, saveCard, startUpload по порядку и шлёт части", async () => {
    stubFetch();
    openDialog();
    fireEvent.change(screen.getByLabelText("Название"), {
      target: { value: "Сборка куба" },
    });
    fireEvent.change(screen.getByLabelText("Команда запуска"), {
      target: { value: "bin/game --fullscreen" },
    });
    pickArchive(archive());
    fireEvent.click(submit());

    await waitFor(() => {
      expect(calls.map((c) => c.name)).toContain("completeUpload");
    });
    const names = calls.map((c) => c.name);
    expect(names.indexOf("create")).toBeLessThan(names.indexOf("saveCard"));
    expect(names.indexOf("saveCard")).toBeLessThan(
      names.indexOf("startUpload"),
    );
    expect(calls[0]?.arg).toEqual({
      payload: { name: "Сборка куба", slug: "sborka-kuba" },
      reactivityKeys: ["admin"],
    });
    expect(calls.find((c) => c.name === "startUpload")?.arg).toEqual({
      payload: {
        appId: 1900000007,
        fileName: "game.tar.gz",
        sizeBytes: 25,
        command: "bin/game --fullscreen",
      },
      reactivityKeys: ["admin"],
    });
    expect(fetched.map((f) => [f.method, f.url])).toEqual(
      [1, 2, 3].map((n) => [
        "PUT",
        `/api/admin/own-games/uploads/11111111-1111-1111-1111-111111111111/parts/${n}`,
      ]),
    );
  });

  it("занятый slug — ошибка у поля, дальше create не идёт", async () => {
    createResult = "slugTaken";
    openDialog();
    fireEvent.change(screen.getByLabelText("Название"), {
      target: { value: "Сборка куба" },
    });
    pickArchive(archive());
    fireEvent.click(submit());

    expect(await screen.findByText("Такой slug уже занят")).toBeTruthy();
    expect(calls.map((c) => c.name)).toEqual(["create"]);
  });

  it("архив не того формата — текст ошибки и кнопка неактивна", () => {
    openDialog();
    fireEvent.change(screen.getByLabelText("Название"), {
      target: { value: "Сборка куба" },
    });
    pickArchive(new File([new Uint8Array(5)], "game.rar"));
    expect(
      screen.getByText(/Нужен архив \.tar\.gz, \.tar\.zst или \.zip/),
    ).toBeTruthy();
    expect((submit() as HTMLButtonElement).disabled).toBe(true);
  });

  it("часть отклонена с 409 — понятный текст вместо кода ответа", async () => {
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        fetched.push({ url: String(input), method: init?.method });
        return new Response(null, { status: 409 });
      },
      { preconnect: realFetch.preconnect },
    );
    openDialog();
    fillName("Сборка куба");
    pickArchive(archive());
    fireEvent.click(submit());

    expect(
      await screen.findByText("Загрузка уже закрыта или отменена"),
    ).toBeTruthy();
    expect(screen.queryByText(/api ответил/)).toBeNull();
    expect(callsOf("completeUpload")).toHaveLength(0);
  });

  it("повтор после missingParts перечитывает части у api и досылает только недостающие", async () => {
    stubFetch();
    completeResult = "missingParts";
    openDialog();
    fillName("Сборка куба");
    pickArchive(archive());
    fireEvent.click(submit());
    expect(
      await screen.findByText("Не все части архива дошли. Попробуйте ещё раз."),
    ).toBeTruthy();

    completeResult = "ok";
    fetched.length = 0;
    fireEvent.click(submit());
    await waitFor(() => expect(callsOf("completeUpload")).toHaveLength(2));
    expect(callsOf("startUpload")).toHaveLength(1);
    expect(callsOf("uploadStatus")[0]?.arg).toEqual({
      payload: { versionId: "11111111-1111-1111-1111-111111111111" },
    });
    expect(fetched.map((f) => f.url)).toEqual([
      "/api/admin/own-games/uploads/11111111-1111-1111-1111-111111111111/parts/2",
    ]);
  });

  it("потерянный ответ completeUpload: повтор закрывает ту же версию, без второй загрузки", async () => {
    stubFetch();
    completeLost = true;
    openDialog();
    fillName("Сборка куба");
    pickArchive(archive());
    fireEvent.click(submit());
    expect(
      await screen.findByText("Сервер не ответил. Попробуйте ещё раз."),
    ).toBeTruthy();

    completeLost = false;
    statusResult = "notFound";
    fetched.length = 0;
    fireEvent.click(submit());
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledTimes(1));
    expect(callsOf("startUpload")).toHaveLength(1);
    const versionArg = {
      payload: { versionId: "11111111-1111-1111-1111-111111111111" },
      reactivityKeys: ["admin"],
    };
    expect(callsOf("completeUpload").map((c) => c.arg)).toEqual([
      versionArg,
      versionArg,
    ]);
    expect(fetched).toEqual([]);
  });

  it("повтор после отмены загрузки: completeUpload отвечает notFound — «закрыта или отменена»", async () => {
    stubFetch();
    completeLost = true;
    openDialog();
    fillName("Сборка куба");
    pickArchive(archive());
    fireEvent.click(submit());
    await screen.findByText("Сервер не ответил. Попробуйте ещё раз.");

    completeLost = false;
    completeResult = "notFound";
    statusResult = "notFound";
    fireEvent.click(submit());
    expect(
      await screen.findByText("Загрузка уже закрыта или отменена"),
    ).toBeTruthy();
    expect(toastSuccess).not.toHaveBeenCalled();
    expect(callsOf("startUpload")).toHaveLength(1);
  });

  it("закрытие диалога во время create: поздний ответ не попадает в новую сессию", async () => {
    stubFetch();
    const oldAppId = 1900000001;
    const resolveCreate = hold("create");
    openDialog();
    fillName("Первая игра");
    pickArchive(archive());
    fireEvent.click(submit());
    await waitFor(() => expect(callsOf("create")).toHaveLength(1));

    await close();
    resolveCreate({ appId: oldAppId });
    await settle();

    reopen();
    fillName("Вторая игра");
    const slug = screen.getByLabelText("Slug") as HTMLInputElement;
    expect(slug.disabled).toBe(false);
    expect(slug.value).toBe("vtoraya-igra");
    pickArchive(archive());
    fireEvent.click(submit());

    await waitFor(() => expect(callsOf("completeUpload")).toHaveLength(1));
    expect(callsOf("create")).toHaveLength(2);
    const appIds = [...callsOf("saveCard"), ...callsOf("startUpload")].map(
      (c) => (c.arg as { payload: { appId: number } }).payload.appId,
    );
    expect(appIds).toEqual([1900000007, 1900000007]);
  });

  it("поздний completeUpload старой отправки не закрывает и не сбрасывает новую", async () => {
    stubFetch();
    const resolveOldComplete = hold("completeUpload");
    openDialog();
    fillName("Первая игра");
    pickArchive(archive());
    fireEvent.click(submit());
    await waitFor(() => expect(callsOf("completeUpload")).toHaveLength(1));

    await close();
    reopen();
    fillName("Вторая игра");
    pickArchive(archive());
    const resolveNewCreate = hold("create");
    fireEvent.click(submit());
    await waitFor(() => expect(callsOf("create")).toHaveLength(2));

    resolveOldComplete("ok");
    await settle();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect((screen.getByLabelText("Название") as HTMLInputElement).value).toBe(
      "Вторая игра",
    );
    expect(toastSuccess).not.toHaveBeenCalled();

    // Новая отправка не оборвана: после ответа create доходит до конца.
    resolveNewCreate({ appId: 1900000009 });
    await waitFor(() => expect(callsOf("completeUpload")).toHaveLength(2));
    await waitFor(() =>
      expect(toastSuccess).toHaveBeenCalledWith(
        "Вторая игра: архив загружен, идёт проверка",
      ),
    );
    expect(toastSuccess).toHaveBeenCalledTimes(1);
  });

  it("поздний slugTaken старой отправки не показывает ошибку в новой сессии", async () => {
    const resolveCreate = hold("create");
    openDialog();
    fillName("Сборка куба");
    pickArchive(archive());
    fireEvent.click(submit());
    await waitFor(() => expect(callsOf("create")).toHaveLength(1));

    await close();
    resolveCreate("slugTaken");
    await settle();

    reopen();
    fillName("Сборка куба");
    expect(screen.queryByText("Такой slug уже занят")).toBeNull();
  });

  it("обрыв загрузки архива при закрытии не показывает ошибку в новой сессии", async () => {
    // Часть архива висит, пока запрос не оборвут, как настоящий fetch.
    globalThis.fetch = Object.assign(
      (input: RequestInfo | URL, init?: RequestInit) => {
        fetched.push({ url: String(input), method: init?.method });
        return new Promise<Response>((_, reject) =>
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason),
          ),
        );
      },
      { preconnect: realFetch.preconnect },
    );
    openDialog();
    fillName("Сборка куба");
    pickArchive(archive());
    fireEvent.click(submit());
    await waitFor(() => expect(fetched).toHaveLength(1));

    await close();
    await settle();

    reopen();
    expect(screen.queryByText(/Не удалось/)).toBeNull();
    expect(screen.queryByText("Загружаем архив…")).toBeNull();
  });

  it("повтор со сменой команды после ошибки — cancelUpload отменит старую версию перед новым startUpload", async () => {
    stubFetch();
    let completeUploadFailure = false;

    mockRpc(() => ({
      adminCreateOwnGameAtom: recorder("create", () => ({ appId: 1900000008 })),
      adminCreateOwnGameArgs: (name: string, slug: string) => ({
        payload: { name, slug },
        reactivityKeys: ["admin"],
      }),
      adminSaveOwnGameCardAtom: recorder("saveCard", () => "ok" as const),
      adminSaveOwnGameCardArgs: (card: unknown) => ({
        payload: card,
        reactivityKeys: ["admin"],
      }),
      adminSetGameRequirementsAtom: recorder("setRequirements", () => true),
      adminSetGameRequirementsArgs: (appId: number, requirements: unknown) => ({
        payload: { appId, requirements },
        reactivityKeys: ["admin"],
      }),
      adminStartOwnUploadAtom: recorder("startUpload", () => ({
        versionId: "11111111-1111-1111-1111-111111111111",
        partBytes: 10,
      })),
      adminStartOwnUploadArgs: (payload: unknown) => ({
        payload,
        reactivityKeys: ["admin"],
      }),
      adminCompleteOwnUploadAtom: Atom.fn(() => {
        calls.push({ name: "completeUpload", arg: null });
        return completeUploadFailure
          ? Effect.fail({ _tag: "Exit" } as unknown as never)
          : Effect.succeed("ok" as const);
      }),
      adminCompleteOwnUploadArgs: (versionId: string) => ({
        payload: { versionId },
        reactivityKeys: ["admin"],
      }),
      adminCancelOwnUploadAtom: recorder("cancelUpload", () => "ok" as const),
      adminCancelOwnUploadArgs: (versionId: string) => ({
        payload: { versionId },
        reactivityKeys: ["admin"],
      }),
    }));

    openDialog();
    fireEvent.change(screen.getByLabelText("Название"), {
      target: { value: "Сборка куба" },
    });
    fireEvent.change(screen.getByLabelText("Команда запуска"), {
      target: { value: "./run.sh" },
    });
    pickArchive(archive());

    // Первый submit: completeUpload даст ошибку, upload.current останется в памяти
    completeUploadFailure = true;
    fireEvent.click(submit());
    await waitFor(() => {
      expect(screen.queryByText(/Сервер не ответил/)).toBeTruthy();
    });

    // Второй submit: изменяем команду, должен вызваться cancelUpload
    completeUploadFailure = false;
    fireEvent.change(screen.getByLabelText("Команда запуска"), {
      target: { value: "./new-run.sh" },
    });
    fireEvent.click(submit());

    await waitFor(() => {
      const cancelCalls = calls.filter((c) => c.name === "cancelUpload");
      expect(cancelCalls.length).toBe(1);
      expect(cancelCalls[0]?.arg).toEqual({
        payload: { versionId: "11111111-1111-1111-1111-111111111111" },
        reactivityKeys: ["admin"],
      });
    });
  });
});
