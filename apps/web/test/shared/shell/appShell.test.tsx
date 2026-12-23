// Проверяется только каркас вёрстки (`Rail`, `BottomTabs`, `AppShell`), не страницы.
// `RouterProvider` резолвит первый матч асинхронно, поэтому первый запрос в каждом тесте —
// через `findBy*`, остальные синхронно.
import { describe, expect, it } from "bun:test";
import { fireEvent, render, screen } from "@testing-library/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { CurrentUserShape } from "@cg/rpc";
import { AppShell, HeaderSlot } from "../../../src/shared/shell/AppShell";
import { BottomTabs } from "../../../src/shared/shell/BottomTabs";
import { Rail } from "../../../src/shared/shell/Rail";
import { testRouter } from "../../router";

const gamer: CurrentUserShape = {
  id: "u1",
  name: "Gamer",
  image: "https://cdn.example/avatar.jpg",
  role: "player",
  steamId: "7656",
  email: null,
  emailVerified: false,
};

describe("Rail", () => {
  it("renders the sections with their hrefs", async () => {
    render(<RouterProvider router={testRouter(<Rail user={gamer} />)} />);
    expect(
      (await screen.findByRole("link", { name: "Мои игры" })).getAttribute(
        "href",
      ),
    ).toBe("/app");
    expect(
      screen.getByRole("link", { name: "В тренде" }).getAttribute("href"),
    ).toBe("/app/trending");
    expect(screen.queryByRole("link", { name: "Из ящика" })).toBeNull();
    expect(
      screen.getByRole("link", { name: "Время" }).getAttribute("href"),
    ).toBe("/app/time");
    expect(
      screen.getByRole("link", { name: "Ачивки" }).getAttribute("href"),
    ).toBe("/app/achievements");
  });

  it("новые ачивки — точка, о которой знает и скринридер", async () => {
    render(
      <RouterProvider
        router={testRouter(
          <>
            <Rail user={gamer} newAchievements />
            <BottomTabs user={gamer} newAchievements />
          </>,
        )}
      />,
    );
    expect(
      await screen.findAllByRole("link", { name: "Ачивки, есть новые" }),
    ).toHaveLength(2);
  });

  it("marks the active section with aria-current", async () => {
    const root = createRootRoute({
      component: () => <Rail user={gamer} />,
    });
    const router = createRouter({
      routeTree: root,
      history: createMemoryHistory({ initialEntries: ["/app/trending"] }),
    });
    render(<RouterProvider router={router} />);
    const trending = await screen.findByRole("link", { name: "В тренде" });
    expect(trending.getAttribute("aria-current")).toBe("page");
    const myGames = screen.getByRole("link", { name: "Мои игры" });
    expect(myGames.getAttribute("aria-current")).toBeNull();
  });

  it("наверху — логотип GameCrate (GC-куб) ссылкой на /app", async () => {
    render(<RouterProvider router={testRouter(<Rail user={gamer} />)} />);
    const home = await screen.findByRole("link", { name: "GameCrate" });
    expect(home.getAttribute("href")).toBe("/app");
    expect(home.querySelector('svg[role="img"]')).not.toBeNull();
  });

  it("о нажатии на логотип узнаёт страница", async () => {
    let clicks = 0;
    render(
      <RouterProvider
        router={testRouter(
          <AppShell user={gamer} onLogoClick={() => clicks++}>
            страница
          </AppShell>,
        )}
      />,
    );
    fireEvent.click(await screen.findByRole("link", { name: "GameCrate" }));
    expect(clicks).toBe(1);
  });

  it("внизу — фото пользователя ссылкой на /app/profile", async () => {
    render(<RouterProvider router={testRouter(<Rail user={gamer} />)} />);
    const profile = await screen.findByRole("link", { name: "Профиль" });
    expect(profile.getAttribute("href")).toBe("/app/profile");
    expect(profile.querySelector("img")?.getAttribute("src")).toBe(
      "https://cdn.example/avatar.jpg",
    );
  });

  it("без фото — первая буква имени в кружке", async () => {
    render(
      <RouterProvider
        router={testRouter(<Rail user={{ ...gamer, image: null }} />)}
      />,
    );
    const profile = await screen.findByRole("link", { name: "Профиль" });
    expect(profile.querySelector("img")).toBeNull();
    expect(profile.textContent).toBe("G");
  });

  it("has no «Установки» link", async () => {
    render(<RouterProvider router={testRouter(<Rail user={gamer} />)} />);
    await screen.findByRole("link", { name: "Поиск" });
    expect(screen.queryByRole("link", { name: "Установки" })).toBeNull();
  });

  it("is full-height; AppShell pins its grid cell", async () => {
    render(<RouterProvider router={testRouter(<Rail user={gamer} />)} />);
    const nav = await screen.findByRole("navigation", { name: "Разделы" });
    expect(nav.className).toContain("h-[calc(100dvh-3rem)]");
  });

  it("links the profile avatar to /app/profile", async () => {
    render(<RouterProvider router={testRouter(<Rail user={gamer} />)} />);
    expect(
      (await screen.findByRole("link", { name: "Профиль" })).getAttribute(
        "href",
      ),
    ).toBe("/app/profile");
  });
});

describe("BottomTabs", () => {
  it("вкладка «Профиль» — фото пользователя", async () => {
    render(<RouterProvider router={testRouter(<BottomTabs user={gamer} />)} />);
    const profile = await screen.findByRole("link", { name: "Профиль" });
    expect(profile.querySelector("img")?.getAttribute("src")).toBe(
      "https://cdn.example/avatar.jpg",
    );
  });

  it("renders four tabs by label", async () => {
    render(<RouterProvider router={testRouter(<BottomTabs user={gamer} />)} />);
    expect(await screen.findByRole("link", { name: "Мои игры" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "В тренде" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Из ящика" })).toBeNull();
    expect(screen.getByRole("link", { name: "Время" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Профиль" })).toBeTruthy();
  });
});

describe("AppShell", () => {
  it("pins the rail cell with sticky so it survives scrolling", async () => {
    render(
      <RouterProvider
        router={testRouter(
          <AppShell
            user={{
              id: "u",
              name: "n",
              image: null,
              role: "player",
              steamId: null,
              email: null,
              emailVerified: false,
            }}
          >
            <div>content</div>
          </AppShell>,
        )}
      />,
    );
    // Два `nav` «Разделы»: полоска и нижняя панель — берём полоску по высоте.
    const nav = (
      await screen.findAllByRole("navigation", { name: "Разделы" })
    ).find((el) => el.className.includes("h-[calc(100dvh-3rem)]"))!;
    expect(nav.parentElement!.className).toContain("md:sticky");
    expect(nav.parentElement!.className).toContain("md:top-6");
  });

  it("шапка раздела стоит над сценой, сцена — над страницей", async () => {
    render(
      <RouterProvider
        router={testRouter(
          <AppShell user={gamer} stage={<div data-testid="stage" />}>
            <HeaderSlot>
              <h1>Мои игры</h1>
            </HeaderSlot>
            <div data-testid="main">main</div>
          </AppShell>,
        )}
      />,
    );
    const heading = await screen.findByRole("heading", { name: "Мои игры" });
    const stage = screen.getByTestId("stage");
    const main = screen.getByTestId("main");
    const follows = (a: Element, b: Element) =>
      (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect(follows(heading, stage)).toBe(true);
    expect(follows(stage, main)).toBe(true);
  });

  it("средняя колонка сетки — minmax(0,1fr) без правой колонки, иначе 1fr не сжимается ниже min-content контента и сетка вылезает за экран (1280 px)", async () => {
    const { container } = render(
      <RouterProvider
        router={testRouter(
          <AppShell
            user={{
              id: "u1",
              name: "Gamer",
              image: null,
              role: "player",
              steamId: "7656",
              email: null,
              emailVerified: false,
            }}
          >
            <div data-testid="main">main</div>
          </AppShell>,
        )}
      />,
    );
    await screen.findByTestId("main");
    const grid = container.querySelector(".min-h-dvh");
    expect(grid).not.toBeNull();
    const classList = Array.from(grid?.classList ?? []);
    expect(classList).toContain("md:grid-cols-[84px_minmax(0,1fr)]");
    expect(classList.some((name) => name.startsWith("xl:grid-cols"))).toBe(
      false,
    );
  });
});
