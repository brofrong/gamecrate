// Раздел «Поделиться» владельца (спека «Ссылка на сессию» §7): «Скопировать ссылку» (сам адрес
// не показан), гости с правами (смотреть / геймпад / клавиатура и мышь), выгнать, спиннер до применения,
// тост о новом госте и плашка «Вернуть себе» поверх стрима.
//
// `../src/rpc` открывает реальный WebSocket, поэтому подменяется целиком через `mock.module`
// (приём `queueWatcher.test.tsx`): `rpcStub()` — все имена модуля, поверх — атомы `share.*`.
// Компоненты подключаются через настоящий `useShare` — проверяется и проводка до RPC.
import { beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import {
  NoFreeGamepad,
  type ShareGuestRow,
  type ShareOwnerView,
} from "@cg/rpc";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { RegistryProvider, useAtomSet } from "@effect/atom-react";
import { Effect } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { toast } from "sonner";
import { rpcStub } from "./moduleStubs";

const sessionId = "0b5c1a52-7f4e-4f1e-9a43-3c1d2e5f6a7b";

type Watch = AsyncResult.AsyncResult<ShareOwnerView, { readonly _tag: string }>;
const shareWatchAtom = Atom.family((_id: string) =>
  Atom.make<Watch>(AsyncResult.initial()),
);

let calls: Array<{ rpc: string; payload: unknown }> = [];
/** Мутация `share.*`: записывает вызов; `fail` — следующий вызов этой мутации падает этой ошибкой. */
const fails = new Map<string, unknown>();
const mutation = (rpc: string) =>
  Atom.fn((arg: { readonly payload: unknown }) => {
    calls.push({ rpc, payload: arg.payload });
    const error = fails.get(rpc);
    if (error !== undefined) {
      fails.delete(rpc);
      return Effect.fail(error);
    }
    return Effect.succeed(
      rpc === "share.create" ? { code: createdCode } : undefined,
    );
  });

/** Код, который «заводит» `share.create` в тестах. */
const createdCode = "m4n8pz";

mock.module("../src/rpc", () => ({
  ...rpcStub(),
  shareWatchAtom,
  shareCreateAtom: mutation("share.create"),
  shareSetGuestAtom: mutation("share.setGuest"),
  shareKickAtom: mutation("share.kick"),
  shareTakeBackAtom: mutation("share.takeBackInput"),
}));

const { useShare } = await import("../src/components/session/useShare");
const { SharePanel } = await import("../src/components/session/SharePanel");
const { InputTakenBar } =
  await import("../src/components/session/InputTakenBar");

const guest = (
  patch: Partial<ShareGuestRow> & { id: string; name: string },
) => ({
  online: true,
  slot: null,
  keyboard: false,
  mouse: false,
  ...patch,
});

const shareView = (patch: Partial<ShareOwnerView> = {}): ShareOwnerView => ({
  canShare: true,
  unavailable: null,
  keyboardShare: "ok",
  code: "k3f9qa",
  guests: [],
  pending: false,
  ...patch,
});

/**
 * iframe стрима для «Вернуть себе»: только то, что трогает `focusStream` (happy-dom не грузит
 * страницы настоящих iframe). `focused` — сколько раз фокус уходил в iframe и в его окно.
 */
const focused = { frame: 0, window: 0 };
const frameRef = {
  current: {
    focus: () => {
      focused.frame += 1;
    },
    contentWindow: {
      focus: () => {
        focused.window += 1;
      },
    },
  } as unknown as HTMLIFrameElement,
};

/** Раздел и плашка над настоящим `useShare`; `api.push` — следующее значение `share.watch`. */
function Harness({ api }: { api: { push?: (v: ShareOwnerView) => void } }) {
  const set = useAtomSet(shareWatchAtom(sessionId));
  api.push = (v) => set(AsyncResult.success(v));
  const share = useShare(sessionId);
  return (
    <>
      <SharePanel share={share} />
      <InputTakenBar share={share} frameRef={frameRef} />
    </>
  );
}

const renderShare = (first: ShareOwnerView | null = shareView()) => {
  const api: { push?: (v: ShareOwnerView) => void } = {};
  const result = render(
    <RegistryProvider>
      <Harness api={api} />
    </RegistryProvider>,
  );
  const push = (v: ShareOwnerView) => act(() => api.push?.(v));
  if (first !== null) push(first);
  return { ...result, push };
};

const row = (name: string) => screen.getByRole("listitem", { name });
const rowButton = (name: string, label: string) =>
  within(row(name)).getByRole("button", { name: label });

beforeEach(() => {
  calls = [];
  fails.clear();
  focused.frame = 0;
  focused.window = 0;
});

describe("раздел «Поделиться»", () => {
  it("ссылка есть — адрес не показан, одна кнопка «Скопировать ссылку» и подсказка; клик → writeText(location.origin + /w/<код>), «Скопировано»", async () => {
    const link = `${window.location.origin}/w/k3f9qa`;
    const writeText = mock((_text: string) => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    renderShare(shareView());
    expect(screen.queryByText(link)).toBeNull();
    expect(
      screen.getByText(
        "Отправьте ссылку другу: он сможет смотреть или играть вместе с вами, регистрация не нужна.",
      ),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Отозвать ссылку" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Скопировать ссылку" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(link));
    expect(
      await screen.findByRole("button", { name: "Скопировано" }),
    ).toBeTruthy();
    expect(calls).toEqual([]);
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("ссылки нет — первый клик заводит её (share.create) и кладёт адрес в буфер через ClipboardItem в том же жесте", async () => {
    const link = `${window.location.origin}/w/${createdCode}`;
    const written: Array<Promise<Blob>> = [];
    class FakeClipboardItem {
      constructor(items: Record<string, Promise<Blob>>) {
        written.push(items["text/plain"] as Promise<Blob>);
      }
    }
    const saved = (globalThis as { ClipboardItem?: unknown }).ClipboardItem;
    (globalThis as { ClipboardItem?: unknown }).ClipboardItem =
      FakeClipboardItem;
    const writeText = mock((_text: string) => Promise.resolve());
    const write = mock(async (_items: unknown[]) => {
      await written.at(-1);
    });
    Object.defineProperty(navigator, "clipboard", {
      value: { write, writeText },
      configurable: true,
    });
    try {
      renderShare(shareView({ code: null }));
      fireEvent.click(
        screen.getByRole("button", { name: "Скопировать ссылку" }),
      );
      // `write` вызван сразу, ещё до ответа сервера: жест пользователя не потерян.
      expect(write).toHaveBeenCalledTimes(1);
      expect(
        await screen.findByRole("button", { name: "Скопировано" }),
      ).toBeTruthy();
      expect(calls).toEqual([{ rpc: "share.create", payload: { sessionId } }]);
      expect(await (await (written[0] as Promise<Blob>)).text()).toBe(link);
      expect(writeText).not.toHaveBeenCalled();
    } finally {
      (globalThis as { ClipboardItem?: unknown }).ClipboardItem = saved;
    }
  });

  it("ссылки нет, браузер без ClipboardItem — share.create, затем writeText с новым адресом; отказ create — тост, без поля", async () => {
    const saved = (globalThis as { ClipboardItem?: unknown }).ClipboardItem;
    (globalThis as { ClipboardItem?: unknown }).ClipboardItem = undefined;
    const writeText = mock((_text: string) => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    const toastError = spyOn(toast, "error").mockImplementation(() => 0);
    try {
      const shown = renderShare(shareView({ code: null }));
      fireEvent.click(
        screen.getByRole("button", { name: "Скопировать ссылку" }),
      );
      await waitFor(() =>
        expect(writeText).toHaveBeenCalledWith(
          `${window.location.origin}/w/${createdCode}`,
        ),
      );
      expect(
        await screen.findByRole("button", { name: "Скопировано" }),
      ).toBeTruthy();
      shown.unmount();

      fails.set("share.create", { _tag: "ShareUnavailable" });
      renderShare(shareView({ code: null }));
      fireEvent.click(
        screen.getByRole("button", { name: "Скопировать ссылку" }),
      );
      await waitFor(() =>
        expect(toastError).toHaveBeenCalledWith(
          "Не получилось. Попробуйте ещё раз.",
        ),
      );
      expect(writeText).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(screen.queryByRole("button", { name: "Скопировано" })).toBeNull();
    } finally {
      toastError.mockRestore();
      (globalThis as { ClipboardItem?: unknown }).ClipboardItem = saved;
    }
  });

  it("заголовок «Гости · 3» (без лимита); выгнанные не показываются", () => {
    const { push } = renderShare(
      shareView({
        guests: [
          guest({ id: "g1", name: "Вася" }),
          guest({ id: "g2", name: "Петя" }),
          guest({ id: "g3", name: "Коля" }),
          guest({ id: "g4", name: "Маша", online: false }),
        ],
      }),
    );
    expect(screen.getByText("Гости · 3")).toBeTruthy();
    expect(screen.getAllByRole("listitem")).toHaveLength(4);

    // Петю выгнали — сервер больше не присылает его строку.
    push(
      shareView({
        guests: [
          guest({ id: "g1", name: "Вася" }),
          guest({ id: "g3", name: "Коля" }),
          guest({ id: "g4", name: "Маша", online: false }),
        ],
      }),
    );
    expect(screen.queryByRole("listitem", { name: "Петя" })).toBeNull();
    expect(screen.getByText("Гости · 2")).toBeTruthy();
  });

  it("гостей нет — без списка гостей", () => {
    renderShare(shareView());
    expect(screen.queryByText(/Гости ·/)).toBeNull();
    expect(screen.queryAllByRole("listitem")).toHaveLength(0);
  });

  it("буфер обмена отказал или его нет — адрес в выделенном поле", async () => {
    const link = `${window.location.origin}/w/k3f9qa`;

    // Буфер обмена отказал — адрес в поле, выделен: скопировать руками.
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: () => Promise.reject(new Error("denied")) },
      configurable: true,
    });
    renderShare(shareView());
    fireEvent.click(screen.getByRole("button", { name: "Скопировать ссылку" }));
    const field = (await screen.findByRole("textbox")) as HTMLInputElement;
    expect(field.value).toBe(link);
    await waitFor(() => {
      expect(field.selectionStart).toBe(0);
      expect(field.selectionEnd).toBe(link.length);
    });

    // Буфера нет вовсе (небезопасный контекст) — то же поле.
    Object.defineProperty(navigator, "clipboard", {
      value: undefined,
      configurable: true,
    });
    fireEvent.click(screen.getByRole("button", { name: "Скопировать ссылку" }));
    expect(
      ((await screen.findByRole("textbox")) as HTMLInputElement).value,
    ).toBe(link);
  });

  it("строка гостя: ● онлайн / ○ нет, номер места на геймпаде; клик геймпада → setGuest {gamepad: true, keyboard: false, mouse: false}; повторный клик снимает", async () => {
    const { push } = renderShare(
      shareView({
        guests: [
          guest({ id: "g1", name: "Вася" }),
          guest({ id: "g2", name: "Петя", slot: 2 }),
          guest({ id: "g3", name: "Маша", online: false }),
        ],
      }),
    );
    expect(within(row("Вася")).getByLabelText("онлайн").textContent).toBe("●");
    expect(within(row("Маша")).getByLabelText("не на связи").textContent).toBe(
      "○",
    );
    expect(rowButton("Петя", "Геймпад").textContent).toContain("2");
    expect(rowButton("Петя", "Геймпад").getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(
      rowButton("Вася", "Только смотреть").getAttribute("aria-pressed"),
    ).toBe("true");

    fireEvent.click(rowButton("Вася", "Геймпад"));
    await waitFor(() =>
      expect(calls).toEqual([
        {
          rpc: "share.setGuest",
          payload: {
            guestId: "g1",
            gamepad: true,
            keyboard: false,
            mouse: false,
          },
        },
      ]),
    );

    push(
      shareView({
        guests: [
          guest({ id: "g1", name: "Вася", slot: 3 }),
          guest({ id: "g2", name: "Петя", slot: 2 }),
          guest({ id: "g3", name: "Маша", online: false }),
        ],
      }),
    );
    expect(rowButton("Вася", "Геймпад").textContent).toContain("3");
    fireEvent.click(rowButton("Вася", "Геймпад"));
    await waitFor(() =>
      expect(calls.at(-1)).toEqual({
        rpc: "share.setGuest",
        payload: {
          guestId: "g1",
          gamepad: false,
          keyboard: false,
          mouse: false,
        },
      }),
    );

    // Клавиатура — вместе с геймпадом, мышь не трогает; «Только смотреть» снимает всё.
    fireEvent.click(rowButton("Петя", "Клавиатура"));
    await waitFor(() =>
      expect(calls.at(-1)).toEqual({
        rpc: "share.setGuest",
        payload: { guestId: "g2", gamepad: true, keyboard: true, mouse: false },
      }),
    );
    fireEvent.click(rowButton("Петя", "Только смотреть"));
    await waitFor(() =>
      expect(calls.at(-1)).toEqual({
        rpc: "share.setGuest",
        payload: {
          guestId: "g2",
          gamepad: false,
          keyboard: false,
          mouse: false,
        },
      }),
    );
  });

  it("клик «Клавиатура» ставит keyboard (не трогая мышь), клик «Мышь» — mouse (не трогая клавиатуру); геймпад не меняется", async () => {
    renderShare(
      shareView({ guests: [guest({ id: "g1", name: "Вася", slot: 2 })] }),
    );
    fireEvent.click(rowButton("Вася", "Клавиатура"));
    await waitFor(() =>
      expect(calls.at(-1)).toEqual({
        rpc: "share.setGuest",
        payload: { guestId: "g1", gamepad: true, keyboard: true, mouse: false },
      }),
    );
    // Представление не обновилось (мутация в тесте не меняет поток) — клавиатура у гостя
    // на экране всё ещё выключена, клик «Мышь» её не включает, только ставит мышь.
    fireEvent.click(rowButton("Вася", "Мышь"));
    await waitFor(() =>
      expect(calls.at(-1)).toEqual({
        rpc: "share.setGuest",
        payload: { guestId: "g1", gamepad: true, keyboard: false, mouse: true },
      }),
    );
  });

  it("мышь всегда даёт клавиатуру: у гостя mouse без keyboard «Клавиатура» нажата и отключена с подсказкой", () => {
    renderShare(
      shareView({ guests: [guest({ id: "g1", name: "Вася", mouse: true })] }),
    );
    const kb = rowButton("Вася", "Клавиатура");
    expect(kb.getAttribute("aria-pressed")).toBe("true");
    expect(kb.getAttribute("aria-disabled")).toBe("true");
    expect(kb.getAttribute("title")).toBe("С мышью клавиатура включена всегда");
  });

  it("keyboardShare «old_server» — «Клавиатура» отключена с подсказкой «Сервер ещё не обновлён», кнопка мыши подписана «Клавиатура и мышь»; «not_ready» — отключена без этой подсказки", () => {
    const { push } = renderShare(
      shareView({
        keyboardShare: "old_server",
        guests: [guest({ id: "g1", name: "Вася" })],
      }),
    );
    const kb = rowButton("Вася", "Клавиатура");
    expect(kb.getAttribute("aria-disabled")).toBe("true");
    expect(kb.getAttribute("title")).toBe("Сервер ещё не обновлён");
    expect(rowButton("Вася", "Клавиатура и мышь")).toBeTruthy();

    push(
      shareView({
        keyboardShare: "not_ready",
        guests: [guest({ id: "g1", name: "Вася" })],
      }),
    );
    const kb2 = rowButton("Вася", "Клавиатура");
    expect(kb2.getAttribute("aria-disabled")).toBe("true");
    expect(kb2.getAttribute("title")).toBe("Клавиатура");
    expect(rowButton("Вася", "Мышь")).toBeTruthy();
  });

  it("подсказка «Клавиатура общая» видна, когда у кого-то keyboard или mouse при ok, и не иначе", () => {
    const hint =
      "Клавиатура общая: договоритесь, кто на каких клавишах — например, WASD и стрелки.";
    const { push } = renderShare(
      shareView({ guests: [guest({ id: "g1", name: "Вася" })] }),
    );
    expect(screen.queryByText(hint)).toBeNull();

    push(
      shareView({
        guests: [guest({ id: "g1", name: "Вася", keyboard: true })],
      }),
    );
    expect(screen.getByText(hint)).toBeTruthy();

    // Старый сервер — подсказка про общую клавиатуру не к месту, даже если мышь у кого-то есть.
    push(
      shareView({
        keyboardShare: "old_server",
        guests: [guest({ id: "g1", name: "Вася", mouse: true })],
      }),
    );
    expect(screen.queryByText(hint)).toBeNull();
  });

  it("три места заняты — геймпад неактивен с подсказкой «Все геймпады заняты»", async () => {
    renderShare(
      shareView({
        guests: [
          guest({ id: "g1", name: "Вася", slot: 2 }),
          guest({ id: "g2", name: "Петя", slot: 3 }),
          guest({ id: "g3", name: "Маша", slot: 4, online: false }),
          guest({ id: "g4", name: "Коля" }),
        ],
      }),
    );
    const pad = rowButton("Коля", "Геймпад");
    expect(pad.getAttribute("aria-disabled")).toBe("true");
    expect(pad.getAttribute("title")).toBe("Все геймпады заняты");
    fireEvent.click(pad);
    await act(async () => {});
    expect(calls).toEqual([]);
    // У занявших место кнопка активна — снять можно.
    expect(
      rowButton("Вася", "Геймпад").getAttribute("aria-disabled"),
    ).toBeNull();
  });

  it("сервер ответил «нет мест» — тост «Все геймпады заняты»", async () => {
    const toastError = spyOn(toast, "error").mockImplementation(() => "");
    try {
      renderShare(shareView({ guests: [guest({ id: "g1", name: "Вася" })] }));
      fails.set("share.setGuest", new NoFreeGamepad());
      fireEvent.click(rowButton("Вася", "Геймпад"));
      await waitFor(() =>
        expect(toastError).toHaveBeenCalledWith("Все геймпады заняты"),
      );
    } finally {
      toastError.mockRestore();
    }
  });

  it("✕ → share.kick", async () => {
    renderShare(shareView({ guests: [guest({ id: "g1", name: "Вася" })] }));
    fireEvent.click(rowButton("Вася", "Отключить Вася"));
    await waitFor(() =>
      expect(calls).toEqual([
        { rpc: "share.kick", payload: { guestId: "g1" } },
      ]),
    );
  });

  it("unavailable old_session — «Для этой сессии недоступно: запустите игру заново»; old_server — «Сервер ещё не обновлён»", () => {
    const { push } = renderShare(
      shareView({ canShare: false, unavailable: "old_session", code: null }),
    );
    expect(
      screen.getByText("Для этой сессии недоступно: запустите игру заново"),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Скопировать ссылку" }),
    ).toBeNull();
    push(shareView({ canShare: false, unavailable: "old_server", code: null }));
    expect(screen.getByText("Сервер ещё не обновлён")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Скопировать ссылку" }),
    ).toBeNull();
  });

  it("pending — спиннер на нажатой иконке", async () => {
    const guests = [
      guest({ id: "g1", name: "Вася" }),
      guest({ id: "g2", name: "Петя" }),
    ];
    const { push } = renderShare(shareView({ guests }));
    expect(screen.queryByLabelText("Применяется")).toBeNull();
    fireEvent.click(rowButton("Вася", "Клавиатура"));
    await waitFor(() => expect(calls).toHaveLength(1));
    push(
      shareView({
        guests: [guest({ id: "g1", name: "Вася", keyboard: true }), guests[1]!],
        pending: true,
      }),
    );
    expect(
      within(rowButton("Вася", "Клавиатура")).getByLabelText("Применяется"),
    ).toBeTruthy();
    expect(screen.getAllByLabelText("Применяется")).toHaveLength(1);
    // Агент подтвердил — спиннера нет.
    push(
      shareView({
        guests: [guest({ id: "g1", name: "Вася", keyboard: true }), guests[1]!],
      }),
    );
    expect(screen.queryByLabelText("Применяется")).toBeNull();
  });

  it("спиннер не переезжает: после применения правки выгон и «Вернуть себе» его не показывают", async () => {
    const guests = [
      guest({ id: "g1", name: "Вася" }),
      guest({ id: "g2", name: "Петя", mouse: true }),
    ];
    const { push } = renderShare(shareView({ guests }));
    fireEvent.click(rowButton("Вася", "Геймпад"));
    await waitFor(() => expect(calls).toHaveLength(1));
    const withPad = [guest({ id: "g1", name: "Вася", slot: 2 }), guests[1]!];
    push(shareView({ guests: withPad, pending: true }));
    expect(screen.getAllByLabelText("Применяется")).toHaveLength(1);
    push(shareView({ guests: withPad }));
    expect(screen.queryByLabelText("Применяется")).toBeNull();

    // «Вернуть себе» → снова pending: спиннера на геймпаде Васи нет.
    const panelTakeBack = screen
      .getAllByRole("button", { name: "Вернуть себе" })
      .find(
        (button) => button.closest("[data-testid='input-taken-bar']") === null,
      );
    fireEvent.click(panelTakeBack!);
    push(shareView({ guests: withPad, pending: true }));
    expect(screen.queryByLabelText("Применяется")).toBeNull();
    push(shareView({ guests: withPad }));

    // Нажали иконку, но pending так и не пришёл (ошибка) — выгон другого гостя
    // спиннер на ней не показывает.
    fireEvent.click(rowButton("Вася", "Только смотреть"));
    fireEvent.click(rowButton("Петя", "Отключить Петя"));
    push(shareView({ guests: withPad, pending: true }));
    expect(screen.queryByLabelText("Применяется")).toBeNull();
  });

  it("новый гость в потоке — toast «Вася подключился»; первое значение — без тоста", () => {
    const toastSuccess = spyOn(toast, "success").mockImplementation(() => "");
    try {
      const { push } = renderShare(
        shareView({ guests: [guest({ id: "g0", name: "Петя" })] }),
      );
      expect(toastSuccess).not.toHaveBeenCalled();
      // То же самое ещё раз (опрос раз в 5 с) — тоже без тоста.
      push(
        shareView({
          guests: [guest({ id: "g0", name: "Петя", online: false })],
        }),
      );
      expect(toastSuccess).not.toHaveBeenCalled();
      push(
        shareView({
          guests: [
            guest({ id: "g0", name: "Петя" }),
            guest({ id: "g1", name: "Вася" }),
          ],
        }),
      );
      expect(toastSuccess).toHaveBeenCalledTimes(1);
      expect(toastSuccess).toHaveBeenCalledWith("Вася подключился");
    } finally {
      toastSuccess.mockRestore();
    }
  });

  it("мышь у гостя — плашка и блок панели «Мышь у гостя Маша» (ok); «Вернуть себе» → share.takeBackInput, фокус — в стрим", async () => {
    const { push } = renderShare(
      shareView({ guests: [guest({ id: "g1", name: "Маша" })] }),
    );
    expect(screen.queryByTestId("input-taken-bar")).toBeNull();
    expect(screen.queryByText(/Мышь у гостя/)).toBeNull();
    push(
      shareView({
        guests: [guest({ id: "g1", name: "Маша", mouse: true })],
      }),
    );
    expect(screen.getAllByText("Мышь у гостя Маша")).toHaveLength(2);
    const bar = screen.getByTestId("input-taken-bar");
    // F4: на новом сервере мышь не тащит клавиатуру — значка клавиатуры здесь быть не должно.
    expect(bar.querySelector(".lucide-keyboard")).toBeNull();
    expect(bar.querySelector(".lucide-mouse")).not.toBeNull();
    fireEvent.click(within(bar).getByRole("button", { name: "Вернуть себе" }));
    await waitFor(() =>
      expect(calls).toEqual([
        { rpc: "share.takeBackInput", payload: { sessionId } },
      ]),
    );
    // Клавиши владельца — снова в игру, а не в кнопку.
    expect(focused).toEqual({ frame: 1, window: 1 });
  });

  it("keyboardShare «old_server» — плашка и блок панели «Клавиатура и мышь у гостя Маша»", () => {
    renderShare(
      shareView({
        keyboardShare: "old_server",
        guests: [guest({ id: "g1", name: "Маша", mouse: true })],
      }),
    );
    expect(screen.getAllByText("Клавиатура и мышь у гостя Маша")).toHaveLength(
      2,
    );
    // F4: на старом сервере мышь выдаёт и клавиатуру — оба значка на месте.
    const bar = screen.getByTestId("input-taken-bar");
    expect(bar.querySelector(".lucide-keyboard")).not.toBeNull();
    expect(bar.querySelector(".lucide-mouse")).not.toBeNull();
  });

  it("гость только с keyboard — ни плашки, ни блока «Вернуть себе»", () => {
    renderShare(
      shareView({
        guests: [guest({ id: "g1", name: "Маша", keyboard: true })],
      }),
    );
    expect(screen.queryByTestId("input-taken-bar")).toBeNull();
    expect(screen.queryByRole("button", { name: "Вернуть себе" })).toBeNull();
  });
});
