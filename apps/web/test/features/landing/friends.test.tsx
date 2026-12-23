import { describe, expect, it } from "bun:test";
import { fireEvent, render, screen } from "@testing-library/react";
import { Friends } from "../../../src/features/landing/Friends";

describe("блок «С друзьями»", () => {
  it("друг с управлением стоит на сцене, без управления только смотрит", () => {
    render(<Friends />);
    const stage = () => screen.getByRole("img", { name: /На одном экране/ });
    expect(stage().getAttribute("aria-label")).toBe(
      "На одном экране играют: Ты, Кирилл, Маша",
    );
    expect(screen.getByRole("heading", { name: "Смотрят (1)" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Дэн: смотрит" }));
    expect(stage().getAttribute("aria-label")).toContain("Дэн");
    expect(screen.getByRole("heading", { name: "В игре (3)" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Кирилл: играет" }));
    expect(stage().getAttribute("aria-label")).not.toContain("Кирилл");
  });

  it("объясняем, какие игры подходят", () => {
    render(<Friends />);
    expect(screen.getByText("«Общий/разделённый экран»")).toBeTruthy();
  });

  it("обложка наклоняется к курсору и возвращается, когда он ушёл", () => {
    const { container } = render(<Friends />);
    const card = container.querySelector<HTMLElement>(".game-card");
    if (!card) throw new Error("нет карточки");
    card.getBoundingClientRect = () => new DOMRect(100, 100, 200, 300);

    fireEvent.pointerMove(card, { clientX: 150, clientY: 400 });
    expect(card.dataset.lit).toBe("");
    expect(card.style.getPropertyValue("--x")).toBe("0.250");
    expect(card.style.getPropertyValue("--y")).toBe("1.000");

    fireEvent.pointerLeave(card);
    expect(card.dataset.lit).toBeUndefined();
    expect(card.style.getPropertyValue("--x")).toBe("");
  });
});
