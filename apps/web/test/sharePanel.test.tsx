// Раздел «Поделиться» владельца (спека «Ссылка на сессию» §7): ссылка и копирование, гости с
// правами (смотреть / геймпад / клавиатура и мышь), выгнать, отозвать, спиннер до применения,
// тост о новом госте и плашка «Вернуть себе» поверх стрима.
//
// `../src/rpc` открывает реальный WebSocket, поэтому подменяется целиком через `mock.module`
// (приём `queueWatcher.test.tsx`): `rpcStub()` — все имена модуля, поверх — атомы `share.*`.
// Компоненты подключаются через настоящий `useShare` — проверяется и проводка до RPC.
import { beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import {
  MAX_GUESTS_ONLINE,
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
    return Effect.succeed(undefined);
  });

mock.module("../src/rpc", () => ({
  ...rpcStub(),
  shareWatchAtom,
  shareCreateAtom: mutation("share.create"),
  shareRevokeAtom: mutation("share.revoke"),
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
  mkControl: false,
  ...patch,
});

const shareView = (patch: Partial<ShareOwnerView> = {}): ShareOwnerView => ({
  canShare: true,
  unavailable: null,
  code: "k3F9xQ2aB7cD",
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
  it("ссылки нет — «Создать ссылку» и «Друзья смогут смотреть или играть вместе с вами», клик → share.create", async () => {
    renderShare(shareView({ code: null }));
    expect(
      screen.getByText("Друзья смогут смотреть или играть вместе с вами"),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Отозвать ссылку" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Создать ссылку" }));
    await waitFor(() =>
      expect(calls).toEqual([{ rpc: "share.create", payload: { sessionId } }]),
    );
  });

  it("заголовок «Гости · 3 из 8» (MAX_GUESTS_ONLINE); выгнанные не показываются", () => {
    expect(MAX_GUESTS_ONLINE).toBe(8);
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
    expect(screen.getByText("Гости · 3 из 8")).toBeTruthy();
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
    expect(screen.getByText("Гости · 2 из 8")).toBeTruthy();
  });

  it("гостей нет — без списка гостей", () => {
    renderShare(shareView());
    expect(screen.queryByText(/Гости ·/)).toBeNull();
    expect(screen.queryAllByRole("listitem")).toHaveLength(0);
  });

  it("после отзыва — кнопка «Новая ссылка» → share.create", async () => {
    const { push } = renderShare(shareView());
    fireEvent.click(screen.getByRole("button", { name: "Отозвать ссылку" }));
    await waitFor(() =>
      expect(calls).toEqual([{ rpc: "share.revoke", payload: { sessionId } }]),
    );
    push(shareView({ code: null }));
    expect(screen.queryByRole("button", { name: "Создать ссылку" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Новая ссылка" }));
    await waitFor(() =>
      expect(calls.at(-1)).toEqual({
        rpc: "share.create",
        payload: { sessionId },
      }),
    );
  });

  it("ссылка — location.origin + /w/<код>; «Копировать» → navigator.clipboard.writeText; отказ — выделенное поле", async () => {
    const link = `${window.location.origin}/w/k3F9xQ2aB7cD`;
    const writeText = mock((_text: string) => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    const shown = renderShare(shareView());
    expect(screen.getByText(link)).toBeTruthy();
    expect(
      screen.getByText("Гость откроет ссылку без регистрации."),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Копировать" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(link));
    expect(screen.queryByRole("textbox")).toBeNull();
    shown.unmount();

    // Буфер обмена отказал — адрес в поле, выделен: скопировать руками.
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: () => Promise.reject(new Error("denied")) },
      configurable: true,
    });
    renderShare(shareView());
    fireEvent.click(screen.getByRole("button", { name: "Копировать" }));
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
    fireEvent.click(screen.getByRole("button", { name: "Копировать" }));
    expect(
      ((await screen.findByRole("textbox")) as HTMLInputElement).value,
    ).toBe(link);
  });

  it("строка гостя: ● онлайн / ○ нет, номер места на геймпаде; клик геймпада → setGuest {gamepad: true, mkControl: false}; повторный клик снимает", async () => {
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
          payload: { guestId: "g1", gamepad: true, mkControl: false },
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
        payload: { guestId: "g1", gamepad: false, mkControl: false },
      }),
    );

    // Клавиатура и мышь — вместе с геймпадом; «Только смотреть» снимает оба.
    fireEvent.click(rowButton("Петя", "Клавиатура и мышь"));
    await waitFor(() =>
      expect(calls.at(-1)).toEqual({
        rpc: "share.setGuest",
        payload: { guestId: "g2", gamepad: true, mkControl: true },
      }),
    );
    fireEvent.click(rowButton("Петя", "Только смотреть"));
    await waitFor(() =>
      expect(calls.at(-1)).toEqual({
        rpc: "share.setGuest",
        payload: { guestId: "g2", gamepad: false, mkControl: false },
      }),
    );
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

  it("✕ → share.kick; «Отозвать ссылку» → share.revoke", async () => {
    renderShare(shareView({ guests: [guest({ id: "g1", name: "Вася" })] }));
    fireEvent.click(rowButton("Вася", "Отключить Вася"));
    await waitFor(() =>
      expect(calls).toEqual([
        { rpc: "share.kick", payload: { guestId: "g1" } },
      ]),
    );
    fireEvent.click(screen.getByRole("button", { name: "Отозвать ссылку" }));
    await waitFor(() =>
      expect(calls.at(-1)).toEqual({
        rpc: "share.revoke",
        payload: { sessionId },
      }),
    );
  });

  it("unavailable old_session — «Для этой сессии недоступно: запустите игру заново»; old_server — «Сервер ещё не обновлён»", () => {
    const { push } = renderShare(
      shareView({ canShare: false, unavailable: "old_session", code: null }),
    );
    expect(
      screen.getByText("Для этой сессии недоступно: запустите игру заново"),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Создать ссылку" })).toBeNull();
    push(shareView({ canShare: false, unavailable: "old_server", code: null }));
    expect(screen.getByText("Сервер ещё не обновлён")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Создать ссылку" })).toBeNull();
  });

  it("pending — спиннер на нажатой иконке", async () => {
    const guests = [
      guest({ id: "g1", name: "Вася" }),
      guest({ id: "g2", name: "Петя" }),
    ];
    const { push } = renderShare(shareView({ guests }));
    expect(screen.queryByLabelText("Применяется")).toBeNull();
    fireEvent.click(rowButton("Вася", "Клавиатура и мышь"));
    await waitFor(() => expect(calls).toHaveLength(1));
    push(
      shareView({
        guests: [
          guest({ id: "g1", name: "Вася", mkControl: true }),
          guests[1]!,
        ],
        pending: true,
      }),
    );
    expect(
      within(rowButton("Вася", "Клавиатура и мышь")).getByLabelText(
        "Применяется",
      ),
    ).toBeTruthy();
    expect(screen.getAllByLabelText("Применяется")).toHaveLength(1);
    // Агент подтвердил — спиннера нет.
    push(
      shareView({
        guests: [
          guest({ id: "g1", name: "Вася", mkControl: true }),
          guests[1]!,
        ],
      }),
    );
    expect(screen.queryByLabelText("Применяется")).toBeNull();
  });

  it("спиннер не переезжает: после применения правки выгон и «Вернуть себе» его не показывают", async () => {
    const guests = [
      guest({ id: "g1", name: "Вася" }),
      guest({ id: "g2", name: "Петя", mkControl: true }),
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

  it("клавиатура у гостя — плашка поверх стрима с «Вернуть себе» → share.takeBackInput, фокус — в стрим", async () => {
    const { push } = renderShare(
      shareView({ guests: [guest({ id: "g1", name: "Маша" })] }),
    );
    expect(screen.queryByTestId("input-taken-bar")).toBeNull();
    push(
      shareView({
        guests: [guest({ id: "g1", name: "Маша", mkControl: true })],
      }),
    );
    const bar = screen.getByTestId("input-taken-bar");
    expect(bar.textContent).toContain("Клавиатура и мышь у гостя Маша");
    fireEvent.click(within(bar).getByRole("button", { name: "Вернуть себе" }));
    await waitFor(() =>
      expect(calls).toEqual([
        { rpc: "share.takeBackInput", payload: { sessionId } },
      ]),
    );
    // Клавиши владельца — снова в игру, а не в кнопку.
    expect(focused).toEqual({ frame: 1, window: 1 });
  });
});
