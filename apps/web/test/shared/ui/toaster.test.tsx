// Тосты видны и в полном экране: `Toaster` порталом в `document.fullscreenElement`
// (полный экран показывает только поддерево `<main>` плеера), иначе в `body`.
import { afterEach, describe, expect, it } from "bun:test";
import { act, render, screen } from "@testing-library/react";
import { toast } from "sonner";
import { Toaster } from "../../../src/shared/ui/sonner";

/** Подменить `document.fullscreenElement` и разослать `fullscreenchange`. */
const setFullscreen = (element: Element | null) =>
  act(() => {
    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      get: () => element,
    });
    document.dispatchEvent(new Event("fullscreenchange"));
  });

const toaster = () => document.querySelector("section[aria-label]");

afterEach(() => {
  // Вернуть свойство прототипа (happy-dom) — подмена не утекает в другие файлы.
  delete (document as unknown as Record<string, unknown>)["fullscreenElement"];
  act(() => toast.dismiss());
});

describe("Toaster", () => {
  it("рендерится в body, а в полном экране — внутри элемента полного экрана", async () => {
    const main = document.createElement("main");
    document.body.append(main);
    render(<Toaster />);
    expect(toaster()?.parentElement).toBe(document.body);

    await setFullscreen(main);
    expect(main.contains(toaster())).toBe(true);
    act(() => {
      toast("Вася подключился");
    });
    const shown = await screen.findByText("Вася подключился");
    expect(main.contains(shown)).toBe(true);
    // Один тостер на странице — без дублей.
    expect(document.querySelectorAll("section[aria-label]").length).toBe(1);

    await setFullscreen(null);
    expect(toaster()?.parentElement).toBe(document.body);
    expect(main.contains(toaster())).toBe(false);
    main.remove();
  });

  it("iframe в полном экране детей не показывает — тосты остаются в body", async () => {
    // Не в документе: happy-dom не грузит страницы iframe (ошибка в логе).
    const frame = document.createElement("iframe");
    render(<Toaster />);
    await setFullscreen(frame);
    expect(toaster()?.parentElement).toBe(document.body);
  });
});
