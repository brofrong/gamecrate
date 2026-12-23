import { describe, expect, it } from "bun:test";
import { RouterProvider } from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import { BrandProvider, WEB_BRANDS } from "../../../src/brands";
import { apps, readyApps } from "../../../src/features/landing/data";
import { WaysToPlay } from "../../../src/features/landing/WaysToPlay";
import { testRouter } from "../../router";

const show = (brand: keyof typeof WEB_BRANDS) =>
  render(
    <RouterProvider
      router={testRouter(
        <BrandProvider brand={WEB_BRANDS[brand]}>
          <WaysToPlay />
        </BrandProvider>,
      )}
    />,
  );

describe("блок «Где играть»", () => {
  it("показывает приложения, неготовые помечает «скоро»", async () => {
    show("gamecrate");
    const link = await screen.findByRole("link", {
      name: "Скачать приложение",
    });
    expect(link.getAttribute("href")).toBe("/download");
    expect(screen.getByText("Не знаешь, во что поиграть?")).toBeTruthy();
    for (const app of apps) {
      const row = screen.getByText(app.name).closest("li");
      expect(row?.textContent?.includes("скоро")).toBe(!app.ready);
      expect(readyApps.includes(app.name)).toBe(app.ready);
    }
  });

  it("у партнёра приложений нет, остальные плитки на месте", async () => {
    show("beeline");
    expect(await screen.findByText("Открыл сайт и играешь")).toBeTruthy();
    expect(screen.queryByText("Или поставь приложение")).toBeNull();
    expect(screen.queryByText("Не знаешь, во что поиграть?")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("Дневник игр")).toBeTruthy();
    expect(screen.getByText("Связь пропала, игра ждёт")).toBeTruthy();
  });
});
