import { describe, expect, it, mock } from "bun:test";
import type { CurrentUserShape } from "@cg/rpc";
import { Unauthorized } from "@cg/rpc";
import { fireEvent, render, screen, within } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { authStub } from "../../moduleStubs";
import { testRouter } from "../../router";

// Все имена `src/features/auth/client` (подмена — на весь прогон, см. `moduleStubs.ts`).
mock.module("../../../src/features/auth/client", authStub);

const { LandingPage } =
  await import("../../../src/features/landing/LandingPage");
const { IndexPage, landingSignedIn } =
  await import("../../../src/routes/index");

const user: CurrentUserShape = {
  id: "u1",
  name: "Gamer",
  image: null,
  role: "player",
  steamId: "7656",
  email: null,
  emailVerified: false,
};

describe("landing", () => {
  it("landing renders headline, nav anchors and footer", async () => {
    render(<RouterProvider router={testRouter(<LandingPage />)} />);
    const heading = await screen.findByRole("heading", { level: 1 });
    expect(heading.textContent).toBe("Любая игра. Где угодно. Прямо сейчас.");
    for (const [href, name] of [
      ["#how", "Как работает"],
      ["#tech", "Технология"],
      ["#phone", "С телефона"],
      ["#friends", "С друзьями"],
      ["#play", "Где играть"],
      ["#plans", "Тарифы"],
      ["#faq", "FAQ"],
    ] as const) {
      expect(screen.getByRole("link", { name }).getAttribute("href")).toBe(
        href,
      );
    }
    expect(screen.getByText(/торговой маркой Valve/)).toBeTruthy();
  });

  it("play buttons link to /login", async () => {
    render(<RouterProvider router={testRouter(<LandingPage />)} />);
    const links = await screen.findAllByRole("link", {
      name: /Играть|Войти/,
    });
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
      expect(link.getAttribute("href")).toBe("/login");
    }
  });

  it("после первого экрана «Войти» в шапке сменяется на «Играть»", async () => {
    render(<RouterProvider router={testRouter(<LandingPage />)} />);
    await screen.findByRole("link", { name: "Войти" });
    try {
      window.scrollTo(0, window.innerHeight);
      fireEvent.scroll(window);
      expect(screen.queryByRole("link", { name: "Войти" })).toBeNull();
      const nav = screen.getByRole("navigation");
      expect(
        within(nav).getByRole("link", { name: "Играть" }).getAttribute("href"),
      ).toBe("/login");
    } finally {
      window.scrollTo(0, 0);
    }
  });

  it("меню телефона: открывается, пункт ведёт к блоку и закрывает его", async () => {
    render(<RouterProvider router={testRouter(<LandingPage />)} />);
    const button = await screen.findByRole("button", { name: "Открыть меню" });
    expect(screen.getAllByRole("link", { name: "Тарифы" })).toHaveLength(1);
    fireEvent.click(button);
    const [, item] = screen.getAllByRole("link", { name: "Тарифы" });
    expect(item?.getAttribute("href")).toBe("#plans");
    fireEvent.click(item as HTMLElement);
    expect(screen.getAllByRole("link", { name: "Тарифы" })).toHaveLength(1);
  });

  it("landing never calls steam a login method", async () => {
    render(<RouterProvider router={testRouter(<LandingPage />)} />);
    await screen.findByRole("heading", { level: 1 });
    expect(document.body.textContent).not.toContain("Войти через Steam");
  });

  it("для вошедшего кнопки ведут в /app, а в шапке — «В библиотеку»", async () => {
    render(<RouterProvider router={testRouter(<LandingPage signedIn />)} />);
    const links = await screen.findAllByRole("link", {
      name: /Играть|В библиотеку/,
    });
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
      expect(link.getAttribute("href")).toBe("/app");
    }
    expect(screen.queryByRole("link", { name: "Войти" })).toBeNull();
  });

  it("/ показывает лендинг всем: вошедший — с кнопками в /app, остальные — на /login", () => {
    // `IndexPage` — это `<LandingPage signedIn={landingSignedIn(me)} />`, без редиректа.
    expect(landingSignedIn(AsyncResult.success(user))).toBe(true);
    expect(landingSignedIn(AsyncResult.fail(new Unauthorized()))).toBe(false);
    expect(landingSignedIn(AsyncResult.fail({ _tag: "RpcClientError" }))).toBe(
      false,
    );
    // Пока `auth.me` не ответил — лендинг сразу, с кнопками на /login.
    expect(landingSignedIn(AsyncResult.initial())).toBe(false);
  });

  it("в десктоп-приложении `/` без лендинга уводит на /app", async () => {
    Object.assign(window, { __TAURI_INTERNALS__: { invoke: async () => {} } });
    try {
      const root = createRootRoute();
      const index = createRoute({
        getParentRoute: () => root,
        path: "/",
        component: IndexPage,
      });
      const app = createRoute({
        getParentRoute: () => root,
        path: "/app",
        component: () => <p>library</p>,
      });
      const router = createRouter({
        routeTree: root.addChildren([index, app]),
        history: createMemoryHistory({ initialEntries: ["/"] }),
      });
      render(<RouterProvider router={router} />);
      await screen.findByText("library");
      expect(router.state.location.pathname).toBe("/app");
      expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
    } finally {
      Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
    }
  });

  it("landing has every section anchor", async () => {
    render(<RouterProvider router={testRouter(<LandingPage />)} />);
    await screen.findByRole("heading", { level: 1 });
    for (const id of [
      "tech",
      "how",
      "phone",
      "friends",
      "play",
      "plans",
      "ach",
      "faq",
    ]) {
      expect(document.getElementById(id)).toBeTruthy();
    }
  });

  it("«Как это работает» идёт сразу после первого экрана, «Технология» — за ней", async () => {
    render(<RouterProvider router={testRouter(<LandingPage />)} />);
    await screen.findByRole("heading", { level: 1 });
    const ids = [...document.querySelectorAll("main > section[id]")].map(
      (s) => s.id,
    );
    expect(ids.slice(0, 2)).toEqual(["how", "tech"]);
    const navHrefs = [...document.querySelectorAll("nav a[href^='#']")]
      .map((a) => a.getAttribute("href"))
      .filter((href) => href !== "#top");
    expect(navHrefs.slice(0, 2)).toEqual(["#how", "#tech"]);
  });

  it("не обещаем того, чего нет: 4K, AV1, старт за секунды, задержку в миллисекундах", async () => {
    render(<RouterProvider router={testRouter(<LandingPage />)} />);
    await screen.findByRole("heading", { level: 1 });
    expect(document.body.textContent).not.toMatch(/4K|AV1|за секунды|\d+ ?ms/);
  });

  it("landing says «облако», never «контейнер»", async () => {
    render(<RouterProvider router={testRouter(<LandingPage />)} />);
    await screen.findByRole("heading", { level: 1 });
    expect(document.body.textContent).not.toMatch(/контейнер/i);
    expect(document.body.textContent).toMatch(/облак/i);
  });
});
