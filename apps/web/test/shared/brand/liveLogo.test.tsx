import { describe, expect, it } from "bun:test";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { LiveLogo } from "../../../src/shared/brand/LiveLogo";

const never = () => 1e9;
const layer = (name: string) =>
  screen.getByRole("img").querySelector(`[data-layer="${name}"]`)!;
const glow = () => Number(layer("glow").getAttribute("opacity"));

const reduceMotion = () => {
  window.matchMedia = (() => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  })) as never;
};

describe("LiveLogo", () => {
  it("под курсором крышка открывается, без курсора закрывается", async () => {
    render(<LiveLogo pause={never} />);
    const svg = screen.getByRole("img", { name: "GameCrate" });
    fireEvent.pointerEnter(svg, { pointerType: "mouse" });
    await waitFor(() => expect(glow()).toBeGreaterThan(0.5));
    fireEvent.pointerLeave(svg, { pointerType: "mouse" });
    await waitFor(
      () => {
        expect(glow()).toBe(0);
        expect(layer("roof").getAttribute("transform")).toStartWith(
          "translate(0.00 0.00)",
        );
      },
      { timeout: 3000 },
    );
  });

  it("сам проигрывает анимацию после паузы", async () => {
    render(
      <LiveLogo pause={(first) => (first ? 0 : 1e9)} pick={() => "neon"} />,
    );
    await waitFor(() =>
      expect(Number(layer("roof").getAttribute("opacity"))).toBeLessThan(0.5),
    );
  });

  it("при prefers-reduced-motion стоит на месте", async () => {
    reduceMotion();
    render(<LiveLogo pause={() => 0} pick={() => "neon"} />);
    fireEvent.pointerEnter(screen.getByRole("img"), { pointerType: "mouse" });
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(glow()).toBe(0);
    expect(layer("roof").getAttribute("opacity")).toBeNull();
  });
});
