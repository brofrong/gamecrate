import { afterEach, describe, expect, it } from "bun:test";
import type { AchievementList, OpenedAchievement } from "@cg/rpc";
import { RegistryContext } from "@effect/atom-react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { Cause, Effect } from "effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { BrandProvider, WEB_BRANDS } from "../../../src/brands";
import { mockRpc } from "../../moduleStubs";
import { hidden, list, locked, opened, sealed } from "./fixtures";

type Failure = { readonly _tag: string };

const achievementsAtom = Atom.keepAlive(
  Atom.make<AsyncResult.AsyncResult<AchievementList, Failure>>(
    AsyncResult.initial(),
  ),
);
const unopenedAtom = Atom.keepAlive(
  Atom.make<AsyncResult.AsyncResult<number, Failure>>(AsyncResult.initial()),
);
const calls: string[] = [];
let answer: (id: string) => Effect.Effect<OpenedAchievement, Failure> = () =>
  Effect.die("не ждали");

mockRpc(() => ({
  achievementsAtom,
  unopenedAtom,
  openAchievementAtom: Atom.fn((arg: { payload: { id: string } }) => {
    calls.push(arg.payload.id);
    return answer(arg.payload.id);
  }),
}));

const { AchievementsPage } = await import("../../../src/features/achievements");

afterEach(() => {
  cleanup();
  calls.length = 0;
});

const show = (
  value: AchievementList | "initial" | "failure",
  brand: "gamecrate" | "beeline" = "gamecrate",
) => {
  const registry = AtomRegistry.make();
  const result =
    value === "initial"
      ? AsyncResult.initial<AchievementList, Failure>()
      : value === "failure"
        ? AsyncResult.failure<AchievementList, Failure>(
            Cause.fail({ _tag: "RpcClientError" }),
          )
        : AsyncResult.success<AchievementList, Failure>(value);
  registry.set(achievementsAtom, result);
  const view = render(
    <RegistryContext.Provider value={registry}>
      <BrandProvider brand={WEB_BRANDS[brand]}>
        <AchievementsPage />
      </BrandProvider>
    </RegistryContext.Provider>,
  );
  return { ...view, registry };
};

const section = (name: string) => screen.getByRole("region", { name });

describe("раздел «Ачивки»", () => {
  it("счёт: открытые из всех, секретные тоже в счёте", () => {
    show(
      list(opened("first-launch"), locked("h50"), sealed("toaster"), hidden),
    );
    expect(screen.getByText("1 из 4")).toBeDefined();
  });

  it("четыре состояния и их подписи", () => {
    show(
      list(opened("first-launch"), locked("h50"), sealed("toaster"), hidden),
    );
    expect(
      within(section("Первые шаги")).getByText("Первый запуск"),
    ).toBeDefined();
    expect(within(section("Первые шаги")).getByText("сегодня")).toBeDefined();
    expect(
      within(section("Часы в игре")).getByText("Наиграй 50 часов"),
    ).toBeDefined();
    expect(within(section("Связь и техника")).getByText("Новая")).toBeDefined();
    expect(within(section("Секреты")).getByText("Секретная")).toBeDefined();
    expect(
      within(section("Секреты")).getByText("Узнаешь, когда получишь"),
    ).toBeDefined();
  });

  it("прогресс: счёт, часы и минуты до первого часа", () => {
    show(
      list(
        locked("taster", {
          section: "games",
          name: "Дегустатор",
          progress: { value: 3, target: 5, unit: "count" },
        }),
        locked("h50", {
          progress: { value: 43 * 60 + 20, target: 3000, unit: "minutes" },
        }),
        locked("h10", {
          name: "Разогрев",
          progress: { value: 38, target: 600, unit: "minutes" },
        }),
      ),
    );
    expect(screen.getAllByText("3 из 5").length).toBeGreaterThan(0);
    expect(screen.getAllByText("43 из 50 ч").length).toBeGreaterThan(0);
    expect(screen.getAllByText("38 мин из 10 ч").length).toBeGreaterThan(0);
  });

  it("«Почти готово»: три ближайшие от одного процента, нет таких — нет блока", () => {
    const at = (id: string, name: string, value: number) =>
      locked(id, { name, progress: { value, target: 1000, unit: "count" } });
    show(
      list(
        at("h10", "А", 9),
        at("h50", "Б", 500),
        at("h100", "В", 900),
        at("h250", "Г", 10),
        at("h500", "Д", 20),
      ),
    );
    const near = section("Почти готово");
    expect(
      within(near)
        .getAllByRole("button")
        .map((button) => button.textContent?.[0]),
    ).toEqual(["В", "Б", "Д"]);
    cleanup();
    show(list(at("h10", "А", 9), locked("h50")));
    expect(screen.queryByRole("region", { name: "Почти готово" })).toBeNull();
  });

  it("фильтр: открытые и закрытые; пустые разделы пропадают", () => {
    show(list(opened("first-launch"), locked("h50"), hidden));
    fireEvent.click(screen.getByRole("button", { name: "Открытые" }));
    expect(screen.queryByRole("region", { name: "Часы в игре" })).toBeNull();
    expect(section("Первые шаги")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Закрытые" }));
    expect(screen.queryByRole("region", { name: "Первые шаги" })).toBeNull();
    expect(section("Секреты")).toBeDefined();
  });

  it("открытых нет — фильтр «Открытые» говорит, что делать", () => {
    show(list(locked("h50")));
    fireEvent.click(screen.getByRole("button", { name: "Открытые" }));
    expect(screen.getByText(/Пока ни одной/)).toBeDefined();
  });

  it("нет новых — нет блока «Новые»", () => {
    show(list(opened("first-launch")));
    expect(screen.queryByRole("region", { name: /Нов/ })).toBeNull();
  });

  it("неизвестный id не роняет страницу", () => {
    show(list(opened("из-будущего", { name: "Из будущего" })));
    expect(screen.getByText("Из будущего")).toBeDefined();
  });

  it("сервер не ответил — «Повторить»", () => {
    show("failure");
    expect(screen.getByRole("button", { name: "Повторить" })).toBeDefined();
  });

  it("пришла новая — список перечитывается", () => {
    const { registry } = show(list(locked("h50")));
    let reads = 0;
    const stop = registry.subscribe(achievementsAtom, () => reads++);
    act(() => registry.set(unopenedAtom, AsyncResult.success(0)));
    act(() => registry.set(unopenedAtom, AsyncResult.success(1)));
    stop();
    expect(reads).toBeGreaterThan(0);
  });
});

describe("карточка", () => {
  it("закрытая: условие, прогресс, редкость, доля", async () => {
    show(
      list(
        locked("h50", {
          share: 5.5,
          progress: { value: 600, target: 3000, unit: "minutes" },
        }),
      ),
    );
    fireEvent.click(
      within(section("Часы в игре")).getByRole("button", { name: /Полтинник/ }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Полтинник")).toBeDefined();
    expect(within(dialog).getByText("10 из 50 ч")).toBeDefined();
    expect(dialog.textContent).toContain("Редкая");
    expect(dialog.textContent).toContain("5,5");
    fireEvent.click(within(dialog).getByRole("button", { name: "Закрыть" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("секретная: условие не раскрыто", async () => {
    show(list(hidden));
    fireEvent.click(within(section("Секреты")).getByRole("button"));
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByText("Условие узнаешь, когда получишь."),
    ).toBeDefined();
  });

  it("доля неизвестна — о ней ни слова", async () => {
    show(list(locked("h50")));
    fireEvent.click(within(section("Часы в игре")).getByRole("button"));
    expect((await screen.findByRole("dialog")).textContent).not.toContain(
      "игрок",
    );
  });
});

describe("открытие", () => {
  const surprise = (id: string) =>
    opened(id, {
      section: "tech",
      rarity: "epic",
      name: `Имя ${id}`,
      how: "Условие",
    });

  it("нажал на значок — название; «Следующая» ведёт к следующей, у последней «Забрать»", async () => {
    answer = (id) => Effect.succeed(surprise(id));
    const { registry } = show(list(sealed("toaster"), sealed("mover")));
    fireEvent.click(
      within(section("Новые ачивки: 2")).getByRole("button", {
        name: "Открыть",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).not.toContain("Имя");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Распечатать" }),
    );
    expect(await within(dialog).findByText("Имя toaster")).toBeDefined();
    act(() =>
      registry.set(
        achievementsAtom,
        AsyncResult.success(list(surprise("toaster"), sealed("mover"))),
      ),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Следующая" }));
    expect(within(dialog).queryByText("Имя toaster")).toBeNull();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Распечатать" }),
    );
    expect(await within(dialog).findByText("Имя mover")).toBeDefined();
    fireEvent.click(within(dialog).getByRole("button", { name: "Забрать" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(calls).toEqual(["toaster", "mover"]);
  });

  it("фокус: сначала на значке, после открытия — на кнопке", async () => {
    answer = (id) => Effect.succeed(surprise(id));
    show(list(sealed("toaster")));
    fireEvent.click(within(section("Связь и техника")).getByRole("button"));
    const dialog = await screen.findByRole("dialog");
    const badge = within(dialog).getByRole("button", { name: "Распечатать" });
    expect(document.activeElement).toBe(badge);
    fireEvent.click(badge);
    const take = await within(dialog).findByRole("button", { name: "Забрать" });
    expect(document.activeElement).toBe(take);
  });

  it("сервер не открыл — ачивка остаётся запечатанной, можно ещё раз", async () => {
    answer = () => Effect.fail({ _tag: "RpcClientError" });
    show(list(sealed("toaster")));
    fireEvent.click(within(section("Связь и техника")).getByRole("button"));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Распечатать" }),
    );
    expect(
      await within(dialog).findByText(/Не получилось открыть/),
    ).toBeDefined();
    answer = (id) => Effect.succeed(surprise(id));
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Распечатать" }),
    );
    expect(await within(dialog).findByText("Имя toaster")).toBeDefined();
  });

  it("двойное нажатие — один запрос", async () => {
    answer = (id) =>
      Effect.succeed(surprise(id)).pipe(Effect.delay("20 millis"));
    show(list(sealed("toaster")));
    fireEvent.click(within(section("Связь и техника")).getByRole("button"));
    const dialog = await screen.findByRole("dialog");
    const badge = within(dialog).getByRole("button", { name: "Распечатать" });
    fireEvent.click(badge);
    fireEvent.click(badge);
    await within(dialog).findByText("Имя toaster");
    expect(calls).toEqual(["toaster"]);
  });

  it("меньше движения — без конфетти", async () => {
    window.matchMedia = ((query: string) => ({
      matches: query.includes("reduced-motion"),
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
    answer = (id) => Effect.succeed(surprise(id));
    show(list(sealed("toaster")));
    fireEvent.click(within(section("Связь и техника")).getByRole("button"));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Распечатать" }),
    );
    await within(dialog).findByText("Имя toaster");
    expect(dialog.querySelectorAll("[data-confetti]").length).toBe(0);
  });

  it("у Билайна на створках его знак", () => {
    const { container } = show(list(sealed("toaster")), "beeline");
    expect(container.querySelector('[id*="beeline-ball"]')).not.toBeNull();
  });
});
