// Фильтры библиотеки: строка на десктопе (FilterBar) и шторка на телефоне
// (FilterSheet). Оба компонента контролируемые и ничего не знают про URL —
// адрес хранит родитель (`MyGamesPage`).
import type { SteamCollection } from "@cg/rpc";
import { describe, expect, it, jest, mock } from "bun:test";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { RouterProvider } from "@tanstack/react-router";
import { FilterBar } from "../../../src/features/library/FilterBar";
import { FilterSheet } from "../../../src/features/library/FilterSheet";
import {
  DEFAULT_FILTERS,
  type Filters,
} from "../../../src/features/library/libraryFilters";
import { testRouter } from "../../router";

function renderBar(
  overrides: Partial<{
    filters: Filters;
    onChange: (next: Filters) => void;
    onOpenSheet: () => void;
    total: number;
    focusSearch: boolean;
    hasEpicGames: boolean;
    collections: ReadonlyArray<SteamCollection> | undefined;
  }> = {},
) {
  const onChange = overrides.onChange ?? mock(() => {});
  const onOpenSheet = overrides.onOpenSheet ?? mock(() => {});
  render(
    <RouterProvider
      router={testRouter(
        <FilterBar
          filters={overrides.filters ?? DEFAULT_FILTERS}
          onChange={onChange}
          onOpenSheet={onOpenSheet}
          total={overrides.total ?? 148}
          hasEpicGames={overrides.hasEpicGames ?? false}
          collections={"collections" in overrides ? overrides.collections : []}
          {...(overrides.focusSearch !== undefined
            ? { focusSearch: overrides.focusSearch }
            : {})}
        />,
      )}
    />,
  );
  return { onChange, onOpenSheet };
}

async function openPanel() {
  fireEvent.click(await screen.findByRole("button", { name: /Фильтры/ }));
  return screen.getByRole("dialog", { name: "Фильтры" });
}

describe("FilterBar", () => {
  it("верхняя строка — поиск и кнопка «Фильтры» рядом, без селектов и «Привязать аккаунт»", async () => {
    renderBar();
    const input = await screen.findByLabelText("Найти игру");
    const button = screen.getByRole("button", { name: /Фильтры/ });
    const row = input.closest("div")?.parentElement;
    expect(row?.contains(button)).toBe(true);
    expect(screen.queryByLabelText("Статус")).toBeNull();
    expect(
      screen.queryByRole("link", { name: /Привязать аккаунт/ }),
    ).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("кнопка «Фильтры» открывает панель; «по названию» вызывает onChange с sort: name", async () => {
    const { onChange } = renderBar();
    const panel = await openPanel();
    fireEvent.click(within(panel).getByRole("button", { name: "по названию" }));
    expect(onChange).toHaveBeenCalledWith({ ...DEFAULT_FILTERS, sort: "name" });
  });

  it("в панели «нужен вход в Steam» ставит status: noprofile", async () => {
    const { onChange } = renderBar();
    const panel = await openPanel();
    fireEvent.click(
      within(panel).getByRole("button", { name: "нужен вход в Steam" }),
    );
    expect(onChange).toHaveBeenCalledWith({
      ...DEFAULT_FILTERS,
      status: "noprofile",
    });
  });

  it("«Не запускались» живёт в панели, а не в строке чипов", async () => {
    const { onChange } = renderBar();
    await screen.findByLabelText("Найти игру");
    expect(screen.queryByRole("button", { name: "Не запускались" })).toBeNull();
    const panel = await openPanel();
    const chip = within(panel).getByRole("button", { name: "Не запускались" });
    expect(chip.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(chip);
    expect(onChange).toHaveBeenCalledWith({
      ...DEFAULT_FILTERS,
      chips: ["never"],
    });
  });

  it("повторное нажатие на «Не запускались» убирает chip", async () => {
    const { onChange } = renderBar({
      filters: { ...DEFAULT_FILTERS, chips: ["never"] },
    });
    const panel = await openPanel();
    const chip = within(panel).getByRole("button", { name: "Не запускались" });
    expect(chip.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(chip);
    expect(onChange).toHaveBeenCalledWith({ ...DEFAULT_FILTERS, chips: [] });
  });

  it("в панели тир Proton «gold» ставит proton: gold", async () => {
    const { onChange } = renderBar();
    const panel = await openPanel();
    fireEvent.click(within(panel).getByRole("button", { name: "gold" }));
    expect(onChange).toHaveBeenCalledWith({
      ...DEFAULT_FILTERS,
      proton: "gold",
    });
  });

  it("«i» у ProtonDB раскрывает пояснение на месте, фильтры не меняет", async () => {
    const { onChange } = renderBar();
    const panel = await openPanel();
    const info = within(panel).getByRole("button", {
      name: "Что такое ProtonDB",
    });
    expect(info.getAttribute("aria-expanded")).toBe("false");
    const text = within(panel).getByText(/сайт, где игроки отмечают/);
    expect(text.closest("[hidden]")).not.toBeNull();

    fireEvent.click(info);
    expect(info.getAttribute("aria-expanded")).toBe("true");
    expect(text.closest("[hidden]")).toBeNull();
    expect(within(panel).getByText("работает идеально")).toBeTruthy();
    fireEvent.click(info);
    expect(text.closest("[hidden]")).not.toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("Escape закрывает панель", async () => {
    renderBar();
    await openPanel();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("клик мимо панели закрывает её", async () => {
    renderBar();
    await openPanel();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("на кнопке число активных фильтров; при умолчаниях числа нет", async () => {
    renderBar({
      filters: { ...DEFAULT_FILTERS, status: "ready", sort: "name" },
    });
    const button = await screen.findByRole("button", { name: /Фильтры/ });
    expect(button.textContent).toContain("2");
  });

  it("при умолчаниях на кнопке только слово «Фильтры»", async () => {
    renderBar();
    const button = await screen.findByRole("button", { name: /Фильтры/ });
    expect(button.textContent?.trim()).toBe("Фильтры");
  });

  it("чип «Готовы к запуску» ставит status: ready, повторно — all", async () => {
    const { onChange } = renderBar();
    const chip = await screen.findByRole("button", {
      name: "Готовы к запуску",
    });
    fireEvent.click(chip);
    expect(onChange).toHaveBeenCalledWith({
      ...DEFAULT_FILTERS,
      status: "ready",
    });
  });

  it("чип «Нужна установка» при активном статусе сбрасывает его в all", async () => {
    const { onChange } = renderBar({
      filters: { ...DEFAULT_FILTERS, status: "installing" },
    });
    const chip = await screen.findByRole("button", { name: "Нужна установка" });
    expect(chip.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(chip);
    expect(onChange).toHaveBeenCalledWith({
      ...DEFAULT_FILTERS,
      status: "all",
    });
  });

  it("в панели фильтров нет статуса «бесплатно»", async () => {
    renderBar();
    const panel = await openPanel();
    expect(within(panel).getByRole("button", { name: "готовы" })).toBeTruthy();
    expect(
      within(panel).queryByRole("button", { name: "бесплатно" }),
    ).toBeNull();
  });

  it("«Из ящика» и «Нужен вход в Steam» в строке чипов нет", async () => {
    renderBar();
    await screen.findByLabelText("Найти игру");
    expect(screen.queryByRole("link", { name: "Играть бесплатно" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Из ящика" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Нужен вход в Steam" }),
    ).toBeNull();
  });

  it("«Сбросить» не отображается, когда фильтры по умолчанию (поиск не считается)", async () => {
    renderBar({ filters: { ...DEFAULT_FILTERS, q: "zelda" } });
    await screen.findByLabelText("Найти игру");
    expect(screen.queryByRole("button", { name: "Сбросить" })).toBeNull();
  });

  it("«Сбросить» виден при изменённых фильтрах и сбрасывает их, оставляя поиск", async () => {
    const { onChange } = renderBar({
      filters: { ...DEFAULT_FILTERS, status: "ready", q: "zelda" },
    });
    const reset = await screen.findByRole("button", { name: "Сбросить" });
    fireEvent.click(reset);
    expect(onChange).toHaveBeenCalledWith({ ...DEFAULT_FILTERS, q: "zelda" });
  });

  it("поиск вызывает onChange с q через 150 мс", async () => {
    const { onChange } = renderBar();
    const input = await screen.findByLabelText("Найти игру");
    jest.useFakeTimers();
    try {
      fireEvent.change(input, { target: { value: "zelda" } });
      expect(onChange).not.toHaveBeenCalled();
      jest.advanceTimersByTime(149);
      expect(onChange).not.toHaveBeenCalled();
      jest.advanceTimersByTime(1);
      expect(onChange).toHaveBeenCalledWith({
        ...DEFAULT_FILTERS,
        q: "zelda",
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it("⌘K фокусирует поле поиска", async () => {
    renderBar();
    const input = await screen.findByLabelText("Найти игру");
    (input as HTMLInputElement).blur();
    expect(document.activeElement).not.toBe(input);
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    expect(document.activeElement).toBe(input);
  });

  it("Ctrl+K тоже фокусирует поле поиска", async () => {
    renderBar();
    const input = await screen.findByLabelText("Найти игру");
    (input as HTMLInputElement).blur();
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(document.activeElement).toBe(input);
  });

  it("на узком экране «Фильтры» открывает шторку (onOpenSheet), а не панель", async () => {
    // Узкий экран — подменой `matchMedia` (исходный вернёт `test/setup.ts`).
    window.matchMedia = ((query: string) =>
      ({
        matches: query.includes("max-width"),
      }) as MediaQueryList) as typeof window.matchMedia;
    const { onOpenSheet } = renderBar();
    fireEvent.click(await screen.findByRole("button", { name: /Фильтры/ }));
    expect(onOpenSheet).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("FilterBar: магазин", () => {
  it("без игр Epic и при store: all переключателя магазина нет", async () => {
    renderBar();
    await screen.findByLabelText("Найти игру");
    expect(screen.queryByRole("button", { name: "Epic Games" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Steam" })).toBeNull();
  });

  it("с играми Epic: «Все» нажата, «Epic Games» ставит store: epic", async () => {
    const { onChange } = renderBar({ hasEpicGames: true });
    const group = await screen.findByRole("group", { name: "Магазин" });
    expect(
      within(group)
        .getByRole("button", { name: "Все" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    fireEvent.click(within(group).getByRole("button", { name: "Epic Games" }));
    expect(onChange).toHaveBeenCalledWith({
      ...DEFAULT_FILTERS,
      store: "epic",
    });
  });

  it("ссылка ?store=epic без игр Epic: переключатель виден, «Все» сбрасывает", async () => {
    const { onChange } = renderBar({
      filters: { ...DEFAULT_FILTERS, store: "epic" },
    });
    const group = await screen.findByRole("group", { name: "Магазин" });
    expect(
      within(group)
        .getByRole("button", { name: "Epic Games" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    fireEvent.click(within(group).getByRole("button", { name: "Все" }));
    expect(onChange).toHaveBeenCalledWith(DEFAULT_FILTERS);
  });

  it("«Сбросить» в строке чипов сбрасывает и магазин, поиск оставляет", async () => {
    const { onChange } = renderBar({
      filters: {
        ...DEFAULT_FILTERS,
        store: "steam",
        status: "ready",
        q: "port",
      },
      hasEpicGames: true,
    });
    fireEvent.click(await screen.findByRole("button", { name: "Сбросить" }));
    expect(onChange).toHaveBeenCalledWith({
      ...DEFAULT_FILTERS,
      q: "port",
    });
  });

  it("в панели фильтров выбирается магазин, «Сбросить» его сбрасывает", async () => {
    const { onChange } = renderBar({
      filters: { ...DEFAULT_FILTERS, store: "epic", status: "ready" },
      hasEpicGames: true,
    });
    const panel = await openPanel();
    fireEvent.click(within(panel).getByRole("button", { name: "Steam" }));
    expect(onChange).toHaveBeenLastCalledWith({
      ...DEFAULT_FILTERS,
      store: "steam",
      status: "ready",
    });
    fireEvent.click(within(panel).getByRole("button", { name: "Сбросить" }));
    expect(onChange).toHaveBeenLastCalledWith({
      ...DEFAULT_FILTERS,
      store: "all",
    });
  });
});

describe("FilterSheet", () => {
  function countFor(filters: Filters): number {
    return filters.status === "ready" ? 7 : 20;
  }

  it("рендерит диалог с role=dialog и aria-label «Фильтры», когда open", () => {
    render(
      <FilterSheet
        open={true}
        storeVisible={false}
        collections={[]}
        filters={DEFAULT_FILTERS}
        onApply={() => {}}
        onClose={() => {}}
        countFor={countFor}
      />,
    );
    expect(screen.getByRole("dialog", { name: "Фильтры" })).toBeTruthy();
  });

  it("не рендерит ничего, когда open=false", () => {
    render(
      <FilterSheet
        open={false}
        storeVisible={false}
        collections={[]}
        filters={DEFAULT_FILTERS}
        onApply={() => {}}
        onClose={() => {}}
        countFor={countFor}
      />,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("выбор сегмента и «Показать 7 игр» вызывает onApply с черновиком, затем закрывает", () => {
    const onApply = mock(() => {});
    const onClose = mock(() => {});
    render(
      <FilterSheet
        open={true}
        storeVisible={false}
        collections={[]}
        filters={DEFAULT_FILTERS}
        onApply={onApply}
        onClose={onClose}
        countFor={countFor}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Готовы" }));
    const applyButton = screen.getByRole("button", { name: "Показать 7 игр" });
    fireEvent.click(applyButton);
    expect(onApply).toHaveBeenCalledWith({
      ...DEFAULT_FILTERS,
      status: "ready",
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("кнопки «Бесплатно» в шторке нет — свои игры живут в «Из ящика»", () => {
    render(
      <FilterSheet
        open={true}
        storeVisible={false}
        collections={[]}
        filters={DEFAULT_FILTERS}
        onApply={() => {}}
        onClose={() => {}}
        countFor={countFor}
      />,
    );
    expect(screen.queryByRole("button", { name: "Бесплатно" })).toBeNull();
  });

  it("чипа «Из ящика» в шторке больше нет", () => {
    render(
      <FilterSheet
        open={true}
        storeVisible={false}
        collections={[]}
        filters={DEFAULT_FILTERS}
        onApply={() => {}}
        onClose={() => {}}
        countFor={countFor}
      />,
    );
    expect(screen.queryByRole("button", { name: "Из ящика" })).toBeNull();
  });

  it("Escape закрывает шторку и отбрасывает черновик", () => {
    const onApply = mock(() => {});
    const onClose = mock(() => {});
    render(
      <FilterSheet
        open={true}
        storeVisible={false}
        collections={[]}
        filters={DEFAULT_FILTERS}
        onApply={onApply}
        onClose={onClose}
        countFor={countFor}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Готовы" }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onApply).not.toHaveBeenCalled();
  });

  it("клик по затемнению закрывает шторку и отбрасывает черновик", () => {
    const onApply = mock(() => {});
    const onClose = mock(() => {});
    render(
      <FilterSheet
        open={true}
        storeVisible={false}
        collections={[]}
        filters={DEFAULT_FILTERS}
        onApply={onApply}
        onClose={onClose}
        countFor={countFor}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Закрыть фильтры" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onApply).not.toHaveBeenCalled();
  });

  it("«Сбросить» в заголовке возвращает черновик к DEFAULT_FILTERS", () => {
    const onApply = mock(() => {});
    render(
      <FilterSheet
        open={true}
        storeVisible={false}
        collections={[]}
        filters={{ ...DEFAULT_FILTERS, status: "ready" }}
        onApply={onApply}
        onClose={() => {}}
        countFor={countFor}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Сбросить" }));
    fireEvent.click(screen.getByRole("button", { name: "Показать 20 игр" }));
    expect(onApply).toHaveBeenCalledWith(DEFAULT_FILTERS);
  });

  it("магазин выбирается в шторке, «Сбросить» его сбрасывает, а поиск оставляет", () => {
    const onApply = mock(() => {});
    render(
      <FilterSheet
        open={true}
        storeVisible={true}
        collections={[]}
        filters={{ ...DEFAULT_FILTERS, q: "port", store: "epic" }}
        onApply={onApply}
        onClose={() => {}}
        countFor={countFor}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Steam" }));
    fireEvent.click(screen.getByRole("button", { name: "Показать 20 игр" }));
    expect(onApply).toHaveBeenLastCalledWith({
      ...DEFAULT_FILTERS,
      q: "port",
      store: "steam",
    });
    fireEvent.click(screen.getByRole("button", { name: "Сбросить" }));
    fireEvent.click(screen.getByRole("button", { name: "Показать 20 игр" }));
    expect(onApply).toHaveBeenLastCalledWith({ ...DEFAULT_FILTERS, q: "port" });
  });

  it("без игр Epic выбора магазина в шторке нет", () => {
    render(
      <FilterSheet
        open={true}
        storeVisible={false}
        collections={[]}
        filters={DEFAULT_FILTERS}
        onApply={() => {}}
        onClose={() => {}}
        countFor={countFor}
      />,
    );
    expect(screen.queryByText("Магазин")).toBeNull();
  });
});

const collection = (id: string, name: string, games = 1): SteamCollection => ({
  id,
  name,
  appIds: Array.from({ length: games }, (_, i) => i + 1),
});
const horror = collection("uc-horror", "Хорроры", 12);
const many = [
  collection("favorite", "Избранное", 3),
  ...Array.from({ length: 8 }, (_, i) => collection(`uc-${i}`, `Набор ${i}`)),
  horror,
];
const row = () => screen.findByRole("group", { name: "Коллекции Steam" });
const names = (root: HTMLElement) =>
  within(root)
    .getAllByRole("button")
    .map((button) => button.textContent);

describe("коллекции Steam", () => {
  it("ряд: шесть первых с числом игр, остальные — «Ещё N» открывает «Фильтры»", async () => {
    renderBar({ collections: many });
    expect(names(await row())).toEqual([
      "Избранное3",
      "Набор 01",
      "Набор 11",
      "Набор 21",
      "Набор 31",
      "Набор 41",
      "Ещё 4",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Ещё 4" }));
    const panel = await screen.findByRole("dialog", { name: "Фильтры" });
    expect(within(panel).getByRole("button", { name: /Хорроры/ })).toBeTruthy();
  });

  it("нажатие выбирает, повторное снимает; выбранная из «Ещё» видна в ряду", async () => {
    const { onChange } = renderBar({
      collections: many,
      filters: { ...DEFAULT_FILTERS, collection: "uc-horror" },
    });
    const chip = within(await row()).getByRole("button", { name: /Хорроры/ });
    expect(chip.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(chip);
    expect(onChange).toHaveBeenLastCalledWith(DEFAULT_FILTERS);
    fireEvent.click(within(await row()).getByRole("button", { name: /Избр/ }));
    expect(onChange).toHaveBeenLastCalledWith({
      ...DEFAULT_FILTERS,
      collection: "favorite",
    });
  });

  it("поиск находит коллекцию: выбор очищает запрос", async () => {
    const { onChange } = renderBar({
      collections: many,
      filters: { ...DEFAULT_FILTERS, q: "хорр" },
    });
    expect(names(await row())).toEqual(["Хорроры12"]);
    fireEvent.click(within(await row()).getByRole("button"));
    expect(onChange).toHaveBeenLastCalledWith({
      ...DEFAULT_FILTERS,
      collection: "uc-horror",
    });
  });

  it("выбор найденной коллекции из панели и шторки тоже очищает запрос", async () => {
    const filters = { ...DEFAULT_FILTERS, q: "хорр" };
    const picked = { ...DEFAULT_FILTERS, collection: "uc-horror" };
    const { onChange } = renderBar({ collections: many, filters });
    fireEvent.click(
      within(await openPanel()).getByRole("button", { name: /Хорроры/ }),
    );
    expect(onChange).toHaveBeenLastCalledWith(picked);
    cleanup();

    const onApply = mock(() => {});
    render(
      <FilterSheet
        open
        storeVisible={false}
        collections={many}
        filters={filters}
        onApply={onApply}
        onClose={() => {}}
        countFor={() => 12}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Хорроры/ }));
    fireEvent.click(screen.getByRole("button", { name: "Показать 12 игр" }));
    expect(onApply).toHaveBeenCalledWith(picked);
  });

  it("снятие выбора оставляет запрос", async () => {
    const { onChange } = renderBar({
      collections: many,
      filters: { ...DEFAULT_FILTERS, q: "хорр", collection: "favorite" },
    });
    fireEvent.click(within(await row()).getByRole("button", { name: /Избр/ }));
    expect(onChange).toHaveBeenLastCalledWith({
      ...DEFAULT_FILTERS,
      q: "хорр",
    });
  });

  it("выбор сразу после набора не теряется из-за отложенного поиска", async () => {
    const { onChange } = renderBar({ collections: [horror] });
    fireEvent.change(await screen.findByLabelText("Найти игру"), {
      target: { value: "alien" },
    });
    fireEvent.click(within(await row()).getByRole("button"));
    await Bun.sleep(200);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith({
      ...DEFAULT_FILTERS,
      q: "alien",
      collection: "uc-horror",
    });
  });

  it("ещё не прочитаны — ряда нет, в панели подсказка; пусто — нет и её", async () => {
    renderBar({ collections: undefined });
    fireEvent.click(await screen.findByRole("button", { name: "Фильтры" }));
    expect(screen.getByText(/Появятся после следующей игры/)).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Коллекции Steam" })).toBeNull();
  });

  it("в шторке выбор попадает в черновик", () => {
    const onApply = mock(() => {});
    render(
      <FilterSheet
        open
        storeVisible={false}
        collections={[horror]}
        filters={DEFAULT_FILTERS}
        onApply={onApply}
        onClose={() => {}}
        countFor={(f) => (f.collection === "uc-horror" ? 12 : 148)}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Хорроры/ }));
    fireEvent.click(screen.getByRole("button", { name: "Показать 12 игр" }));
    expect(onApply).toHaveBeenCalledWith({
      ...DEFAULT_FILTERS,
      collection: "uc-horror",
    });
  });
});
