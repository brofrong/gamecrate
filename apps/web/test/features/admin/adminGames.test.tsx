// RPC подменяется через `mockRpc` полным набором экспортов: `src/routes/admin.tsx`
// статически импортирует все вкладки, и при запуске файла одного неполная подмена
// роняет загрузку `UsersTab`/`InstallsTab` с «export not found». `errorTag`/`resultErrorTag`
// живут в `src/shared/rpc` и не подменяются — ветка `Unauthorized` → «landing» настоящая.
import { describe, expect, it, spyOn } from "bun:test";
import {
  egsNotRunnableReason,
  type AdminEgsGame,
  type AdminGame,
  type AdminGameRequirements,
  type AdminGames,
  type AdminOwnGame,
  type AdminSharedVersion,
  type CurrentUserShape,
} from "@cg/rpc";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  createMemoryHistory,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { Effect } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { RegistryProvider } from "@effect/atom-react";
import { toast } from "sonner";
import { mockRpc } from "../../moduleStubs";

/** Элемент `initialValues` у `RegistryProvider` — без своего `any` в этом файле. */
type InitialValue =
  NonNullable<
    Parameters<typeof RegistryProvider>[0]["initialValues"]
  > extends Iterable<infer T>
    ? T
    : never;

const meAtom = Atom.make(
  AsyncResult.initial<CurrentUserShape, { readonly _tag: string }>(),
);
const adminPingAtom = Atom.make(
  AsyncResult.success<"pong", { readonly _tag: string }>("pong"),
);
const adminGamesAtom = Atom.make(
  AsyncResult.initial<AdminGames, { readonly _tag: string }>(),
);

const deleteCalls: unknown[] = [];
const adminDeleteGameAtom = Atom.fn((arg: unknown) => {
  deleteCalls.push(arg);
  return Effect.succeed("started" as const);
});
const adminDeleteGameArgs = (workerId: string, appId: number) => ({
  payload: { workerId, appId },
  reactivityKeys: ["admin"],
});

const deleteSharedCalls: unknown[] = [];
let deleteSharedResult: "started" | "inUse" | "notFound" = "started";
const adminDeleteSharedVersionAtom = Atom.fn((arg: unknown) => {
  deleteSharedCalls.push(arg);
  return Effect.succeed(deleteSharedResult);
});
const adminDeleteSharedVersionArgs = (versionId: string) => ({
  payload: { versionId },
  reactivityKeys: ["admin"],
});

/**
 * Требования и замеры по игре: `Atom.family` создаёт атом для `appId` лениво, при первом
 * обращении, — поэтому каждый тест берёт свой `appId` и заполняет стор перед рендером.
 */
const requirementsStore: Record<number, AdminGameRequirements> = {};
const adminGameRequirementsAtom = Atom.family((appId: number) =>
  Atom.make(AsyncResult.success(requirementsStore[appId]!)),
);
const setRequirementsCalls: unknown[] = [];
const adminSetGameRequirementsAtom = Atom.fn((arg: unknown) => {
  setRequirementsCalls.push(arg);
  return Effect.succeed(true);
});
const adminSetGameRequirementsArgs = (
  appId: number,
  requirements: unknown,
) => ({ payload: { appId, requirements }, reactivityKeys: ["admin"] });

const setPublishedCalls: unknown[] = [];
const adminSetOwnGamePublishedAtom = Atom.fn((arg: unknown) => {
  setPublishedCalls.push(arg);
  return Effect.succeed("ok" as const);
});
const adminSetOwnGamePublishedArgs = (appId: number, published: boolean) => ({
  payload: { appId, published },
  reactivityKeys: ["admin"],
});

const setEgsBlockedCalls: unknown[] = [];
const adminSetEgsBlockedAtom = Atom.fn((arg: unknown) => {
  setEgsBlockedCalls.push(arg);
  return Effect.succeed(undefined);
});
const adminSetEgsBlockedArgs = (appId: number, reason: string | null) => ({
  payload: { appId, reason },
  reactivityKeys: ["admin"],
});

// `src/routes/admin.tsx` импортирует и другие вкладки — им здесь хватает заглушек,
// эта вкладка их не трогает.
const adminUsersAtom = Atom.make(AsyncResult.initial());
const adminSetRoleAtom = Atom.fn((_arg: unknown) =>
  Effect.succeed("ok" as const),
);
const adminSetBlockedAtom = Atom.fn((_arg: unknown) =>
  Effect.succeed("ok" as const),
);
const adminResetSteamLoginAtom = Atom.fn((_arg: unknown) =>
  Effect.succeed(true),
);
const adminInstallsAtom = Atom.make(AsyncResult.initial());
const adminCancelInstallAtom = Atom.fn((_arg: unknown) => Effect.succeed(true));
const adminSessionsAtom = Atom.family((_failedOnly: boolean) =>
  Atom.make(AsyncResult.initial()),
);
const adminWorkersAtom = Atom.make(AsyncResult.initial());
const sessionSettingsAtom = Atom.make(AsyncResult.initial());
const adminStopSessionAtom = Atom.fn((_arg: unknown) => Effect.succeed(true));
const adminSetDrainingAtom = Atom.fn((_arg: unknown) => Effect.succeed(true));
const updateSessionSettingsAtom = Atom.fn((_arg: unknown) =>
  Effect.succeed(undefined),
);

mockRpc(() => ({
  meAtom,
  adminPingAtom,
  adminGamesAtom,
  adminDeleteGameAtom,
  adminDeleteGameArgs,
  adminDeleteSharedVersionAtom,
  adminDeleteSharedVersionArgs,
  adminGameRequirementsAtom,
  adminSetGameRequirementsAtom,
  adminSetGameRequirementsArgs,
  adminSetOwnGamePublishedAtom,
  adminSetOwnGamePublishedArgs,
  adminSetEgsBlockedAtom,
  adminSetEgsBlockedArgs,
  adminUsersAtom,
  adminSetRoleAtom,
  adminSetRoleArgs: (userId: string, role: "player" | "admin") => ({
    payload: { userId, role },
    reactivityKeys: ["admin"],
  }),
  adminSetBlockedAtom,
  adminSetBlockedArgs: (userId: string, blocked: boolean) => ({
    payload: { userId, blocked },
    reactivityKeys: ["admin"],
  }),
  adminResetSteamLoginAtom,
  adminResetSteamLoginArgs: (userId: string) => ({
    payload: { userId },
    reactivityKeys: ["admin"],
  }),
  adminInstallsAtom,
  adminCancelInstallAtom,
  adminCancelInstallArgs: (jobId: string) => ({
    payload: { jobId },
    reactivityKeys: ["admin"],
  }),
  adminSessionsAtom,
  adminStopSessionAtom,
  adminStopSessionArgs: (sessionId: string) => ({
    payload: { sessionId },
    reactivityKeys: ["admin"],
  }),
  adminWorkersAtom,
  adminSetDrainingAtom,
  adminSetDrainingArgs: (workerId: string, draining: boolean) => ({
    payload: { workerId, draining },
    reactivityKeys: ["admin"],
  }),
  sessionSettingsAtom,
  updateSessionSettingsAtom,
  updateSessionSettingsArgs: (payload: unknown) => ({
    payload,
    reactivityKeys: ["settings"],
  }),
  // Атомы других вкладок и блоков `/admin`, которые статически тянет
  // `src/routes/admin.tsx`: этому тесту хватает заглушек.
  adminClassesAtom: Atom.make(AsyncResult.initial()),
  adminCreateClassAtom: Atom.fn((_arg: unknown) => Effect.succeed(true)),
  adminCreateClassArgs: (name: string) => ({
    payload: { name },
    reactivityKeys: ["admin"],
  }),
  adminRenameClassAtom: Atom.fn((_arg: unknown) => Effect.succeed(true)),
  adminRenameClassArgs: (id: string, name: string) => ({
    payload: { id, name },
    reactivityKeys: ["admin"],
  }),
  adminMoveClassAtom: Atom.fn((_arg: unknown) => Effect.succeed(true)),
  adminMoveClassArgs: (id: string, direction: "up" | "down") => ({
    payload: { id, direction },
    reactivityKeys: ["admin"],
  }),
  adminDeleteClassAtom: Atom.fn((_arg: unknown) => Effect.succeed(true)),
  adminDeleteClassArgs: (id: string) => ({
    payload: { id },
    reactivityKeys: ["admin"],
  }),
  adminSetWorkerClassAtom: Atom.fn((_arg: unknown) => Effect.succeed(true)),
  adminSetWorkerClassArgs: (workerId: string, classId: string | null) => ({
    payload: { workerId, classId },
    reactivityKeys: ["admin"],
  }),
}));

const { adminRoute } = await import("../../../src/routes/admin");
const { rootRoute } = await import("../../../src/routes/__root");

const admin: CurrentUserShape = {
  id: "u1",
  name: "Админ",
  image: null,
  role: "admin",
  steamId: null,
  email: "admin@example.com",
  emailVerified: true,
};

const game = (
  patch: Partial<AdminGame> & { appId: number; name: string },
): AdminGame => ({
  workerId: "w1",
  sizeBytes: 100 * 1024 * 1024,
  installedAt: new Date("2026-10-27T10:00:00Z").toISOString(),
  lastLaunchAt: new Date("2026-10-27T12:00:00Z").toISOString(),
  launches: 1,
  activeSessions: 0,
  installing: false,
  deleting: false,
  deleteError: null,
  ...patch,
});

/** Строка «Свои сборки». */
const ownGame = (
  patch: Partial<AdminOwnGame> & { appId: number; name: string; slug: string },
): AdminOwnGame => ({
  version: "1.0.0",
  published: false,
  workers: [],
  launches: 0,
  lastLaunchAt: null,
  activeSessions: 0,
  copiesReady: 0,
  copiesTotal: 0,
  copiesFailed: 0,
  uploading: false,
  ...patch,
});

/** Строка таблицы EGS: надстройка над `AdminGame`. */
const egsGame = (
  patch: Partial<AdminEgsGame> & { appId: number; name: string },
): AdminEgsGame => ({
  workerId: "w1",
  sizeBytes: 100 * 1024 * 1024,
  installedAt: new Date("2026-12-01T10:00:00Z").toISOString(),
  lastLaunchAt: null,
  launches: 0,
  activeSessions: 0,
  installing: false,
  deleting: false,
  deleteError: null,
  installedVersion: "1.0.0",
  latestVersion: null,
  appName: null,
  blockedReason: null,
  thirdParty: null,
  ...patch,
});

/** Версия общей библиотеки. */
const sharedVersion = (
  patch: Partial<AdminSharedVersion> & {
    id: string;
    appId: number;
    name: string;
  },
): AdminSharedVersion => ({
  buildId: "100",
  sizeBytes: 10 * 1024 ** 3,
  publishedAt: new Date("2026-12-10T10:00:00Z").toISOString(),
  lastLaunchAt: null,
  launches: 0,
  activeSessions: 0,
  stale: false,
  deleting: false,
  deleteError: null,
  ...patch,
});

const routeTree = rootRoute.addChildren([adminRoute]);

/** `own`/`egs` по умолчанию пусты — большинству тестов этой вкладки они не нужны. */
function renderGames(
  games: Omit<AdminGames, "own" | "egs" | "shared"> & {
    own?: AdminGames["own"];
    egs?: AdminGames["egs"];
    shared?: AdminGames["shared"];
  },
) {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/admin?tab=games"] }),
  });
  const initialValues: Array<InitialValue> = [
    [meAtom, AsyncResult.success(admin)],
    [
      adminGamesAtom,
      AsyncResult.success({ own: [], egs: [], shared: null, ...games }),
    ],
  ];
  return render(
    <RegistryProvider initialValues={initialValues}>
      <RouterProvider router={router} />
    </RegistryProvider>,
  );
}

describe("GamesTab", () => {
  const vampire = game({
    appId: 1794680,
    name: "Vampire Survivors",
    sizeBytes: 2000 * 1024 * 1024,
    activeSessions: 1,
  });
  const peglin = game({
    workerId: "msk-2",
    appId: 1296610,
    name: "Peglin",
    sizeBytes: 317 * 1024 * 1024,
  });
  const katana = game({
    appId: 1091500,
    name: "Katana ZERO",
    deleting: true,
  });
  const balatro = game({
    appId: 2379780,
    name: "Balatro",
    sizeBytes: 64 * 1024 * 1024,
  });

  it("shows games with sizes, play status and the deleting state; service row has no button", async () => {
    renderGames({
      games: [vampire, peglin, katana, balatro],
      service: {
        count: 1,
        sizeBytes: 500 * 1024 * 1024,
        names: ["Proton Experimental"],
      },
    });

    expect(await screen.findByText("Balatro")).toBeTruthy();
    expect(screen.getByText("317 МБ")).toBeTruthy();
    expect(screen.getByText("играют сейчас")).toBeTruthy();

    const vampireRow = screen.getByText("Vampire Survivors").closest("tr");
    if (vampireRow === null) throw new Error("row not found");
    const deleteButton = within(vampireRow).getByRole("button", {
      name: "Удалить",
    });
    expect((deleteButton as HTMLButtonElement).disabled).toBe(true);

    const katanaRow = screen.getByText("Katana ZERO").closest("tr");
    if (katanaRow === null) throw new Error("row not found");
    expect(within(katanaRow).getByText("Удаляется…")).toBeTruthy();
    expect(within(katanaRow).queryByRole("button")).toBeNull();

    expect(screen.getByText("Служебные: Proton Experimental")).toBeTruthy();
  });

  it("shows the delete error reason under the name, and nothing for games without one", async () => {
    const failed = game({
      appId: 1091501,
      name: "Celeste",
      deleteError: "Игра запущена",
    });
    renderGames({
      games: [failed, peglin],
      service: null,
    });

    const failedRow = (await screen.findByText("Celeste")).closest("tr");
    if (failedRow === null) throw new Error("row not found");
    expect(
      within(failedRow).getByText("Не удалось удалить: Игра запущена"),
    ).toBeTruthy();

    const peglinRow = screen.getByText("Peglin").closest("tr");
    if (peglinRow === null) throw new Error("row not found");
    expect(within(peglinRow).queryByText(/Не удалось удалить/)).toBeNull();
  });

  it("shows the server of each row", async () => {
    renderGames({ games: [vampire, peglin], service: null });

    const peglinRow = (await screen.findByText("Peglin")).closest("tr");
    if (peglinRow === null) throw new Error("row not found");
    expect(within(peglinRow).getByText("msk-2")).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Сервер" })).toBeTruthy();
  });

  it("expanding one server's row does not expand the same game's row on another server", async () => {
    // Та же игра на двух серверах — две строки с одним appId, но разным workerId:
    // ключ раскрытой строки должен различать их, иначе раскрытие одной строки
    // раскрывает требования под обеими.
    requirementsStore[1794681] = {
      requirements: null,
      rows: [],
      overall: { sessions: 0, vramP95: null, ramP95: null, cpuP95: null },
    };
    const onW1 = game({ appId: 1794681, name: "Dup Game", workerId: "w1" });
    const onW2 = game({ appId: 1794681, name: "Dup Game", workerId: "w2" });
    renderGames({ games: [onW1, onW2], service: null });

    const [row1, row2] = (await screen.findAllByText("Dup Game")).map((el) =>
      el.closest("tr"),
    );
    if (
      row1 === null ||
      row1 === undefined ||
      row2 === null ||
      row2 === undefined
    ) {
      throw new Error("row not found");
    }

    fireEvent.click(row1);

    expect(row1.getAttribute("aria-expanded")).toBe("true");
    expect(row2.getAttribute("aria-expanded")).toBe("false");
    // Панель требований открылась ровно один раз (под строкой w1), а не под обеими.
    expect(
      screen.getAllByText(
        "нет данных, запускается только на самом сильном классе",
      ),
    ).toHaveLength(1);
  });

  it("opens the confirm dialog on click and sends the server and appId on confirm", async () => {
    renderGames({
      games: [vampire, peglin, katana, balatro],
      service: null,
    });

    const peglinRow = await screen.findByText("Peglin");
    const row = peglinRow.closest("tr");
    if (row === null) throw new Error("row not found");
    const deleteButton = within(row).getByRole("button", { name: "Удалить" });
    fireEvent.click(deleteButton);

    expect(
      await screen.findByText("Удалить Peglin с сервера msk-2?"),
    ).toBeTruthy();
    const dialog = screen.getByRole("alertdialog");
    expect(within(dialog).getByText(/317 МБ/)).toBeTruthy();

    const confirm = within(dialog).getByRole("button", { name: "Удалить" });
    fireEvent.click(confirm);

    await waitFor(() => {
      expect(deleteCalls.at(-1)).toEqual({
        payload: { workerId: "msk-2", appId: 1296610 },
        reactivityKeys: ["admin"],
      });
    });
  });
});

// У своих сборок нет удаления и установки.
describe("GamesTab own games section", () => {
  const withWorkers = ownGame({
    appId: 1900000001,
    name: "Ship of Harkinian",
    slug: "soh",
    workers: ["w1", "w2"],
  });
  const withoutWorkers = ownGame({
    appId: 1900000002,
    name: "Other Port",
    slug: "other",
    published: true,
  });

  it("own game row has publish switch and no delete button", async () => {
    renderGames({ games: [], service: null, own: [withWorkers] });

    const row = (await screen.findByText("Ship of Harkinian")).closest("tr");
    if (row === null) throw new Error("row not found");
    expect(within(row).getByText("своя сборка")).toBeTruthy();
    expect(
      within(row).getByRole("switch", { name: "Открыта игрокам" }),
    ).toBeTruthy();
    expect(within(row).queryByRole("button", { name: "Удалить" })).toBeNull();
  });

  it("«N из M мест»: копии текущей версии, ошибки раскладки — красным", async () => {
    renderGames({
      games: [],
      service: null,
      own: [
        { ...withWorkers, copiesReady: 3, copiesTotal: 3 },
        { ...withoutWorkers, copiesReady: 1, copiesTotal: 2, copiesFailed: 1 },
      ],
    });

    const okRow = (await screen.findByText("Ship of Harkinian")).closest("tr");
    if (okRow === null) throw new Error("row not found");
    const ok = within(okRow).getByText("3 из 3 мест");
    expect(ok.className).not.toContain("text-destructive");

    const failedRow = screen.getByText("Other Port").closest("tr");
    if (failedRow === null) throw new Error("row not found");
    expect(within(failedRow).getByText("1 из 2 мест").className).toContain(
      "text-destructive",
    );
    expect(within(failedRow).getByText("ошибка: 1")).toBeTruthy();
  });

  it("строка своей сборки: обложка, запуски, активные сессии, ссылка на страницу игры", async () => {
    renderGames({
      games: [],
      service: null,
      own: [{ ...withWorkers, launches: 17, activeSessions: 2 }],
    });

    const link = await screen.findByRole("link", { name: "Ship of Harkinian" });
    expect(link.getAttribute("href")).toBe("/admin/own-games/1900000001");
    const row = link.closest("tr");
    if (row === null) throw new Error("row not found");
    expect(row.querySelector("img")?.getAttribute("src")).toBe(
      "/own-games/1900000001/cover.jpg",
    );
    expect(within(row).getByText("17")).toBeTruthy();
    expect(within(row).getByText("2")).toBeTruthy();
    expect(within(row).queryByText("Загружается")).toBeNull();
  });

  it("идёт загрузка архива — пометка «Загружается»", async () => {
    renderGames({
      games: [],
      service: null,
      own: [{ ...withWorkers, version: null, uploading: true }],
    });

    const row = (await screen.findByText("Ship of Harkinian")).closest("tr");
    if (row === null) throw new Error("row not found");
    expect(within(row).getByText("Загружается")).toBeTruthy();
  });

  it("кнопка «Добавить игру» есть и при пустом списке", async () => {
    renderGames({ games: [], service: null, own: [] });

    expect(await screen.findByText("Своих сборок нет")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Добавить игру" })).toBeTruthy();
  });

  it("a game without a ready version shows a dash instead of the version", async () => {
    renderGames({
      games: [],
      service: null,
      own: [{ ...withWorkers, version: null }],
    });

    const row = (await screen.findByText("Ship of Harkinian")).closest("tr");
    if (row === null) throw new Error("row not found");
    expect(within(row).getByText("—")).toBeTruthy();
  });

  it("toggling the switch sends appId and the new published value", async () => {
    renderGames({ games: [], service: null, own: [withWorkers] });

    const switchEl = await screen.findByRole("switch", {
      name: "Открыта игрокам",
    });
    expect((switchEl as HTMLButtonElement).getAttribute("aria-checked")).toBe(
      "false",
    );
    fireEvent.click(switchEl);

    await waitFor(() => {
      expect(setPublishedCalls.at(-1)).toEqual({
        payload: { appId: 1900000001, published: true },
        reactivityKeys: ["admin"],
      });
    });
  });

  it("the requirements button opens GameRequirementsPanel for the game's appId", async () => {
    requirementsStore[1900000003] = {
      requirements: null,
      rows: [],
      overall: { sessions: 0, vramP95: null, ramP95: null, cpuP95: null },
    };
    const game3 = ownGame({
      appId: 1900000003,
      name: "Third Port",
      slug: "third",
    });
    renderGames({ games: [], service: null, own: [game3] });

    const row = (await screen.findByText("Third Port")).closest("tr");
    if (row === null) throw new Error("row not found");
    fireEvent.click(within(row).getByRole("button", { name: "Требования" }));

    expect(
      await screen.findByText(
        "нет данных, запускается только на самом сильном классе",
      ),
    ).toBeTruthy();
  });
});

// Игры EGS — по образцу `GamesTable` (строка на пару сервер/игра); удаление — тот же
// `admin.games.delete`, что у игр Steam.
describe("GamesTab EGS games section", () => {
  it("shows appName and the blocked flag; saving the reason calls setEgsBlocked", async () => {
    const game = egsGame({
      appId: 1800000001,
      name: "Alan Wake 2",
      appName: "Alan Wake 2 (Epic)",
    });
    renderGames({ games: [], service: null, egs: [game] });

    const row = (await screen.findByText("Alan Wake 2")).closest("tr");
    if (row === null) throw new Error("row not found");
    expect(within(row).getByText("Alan Wake 2 (Epic)")).toBeTruthy();

    fireEvent.click(
      within(row).getByRole("switch", { name: "Не запускается в GameCrate" }),
    );
    const reasonInput = within(row).getByLabelText(
      "Причина блокировки",
    ) as HTMLInputElement;
    expect(reasonInput.value).toBe(egsNotRunnableReason);

    fireEvent.click(within(row).getByRole("button", { name: "Сохранить" }));

    await waitFor(() => {
      expect(setEgsBlockedCalls.at(-1)).toEqual({
        payload: { appId: 1800000001, reason: egsNotRunnableReason },
        reactivityKeys: ["admin"],
      });
    });
  });

  it("shows «—» for appName when the game has no catalog name", async () => {
    const game = egsGame({
      appId: 1800000002,
      name: "No Catalog Name",
      appName: null,
    });
    renderGames({ games: [], service: null, egs: [game] });

    const row = (await screen.findByText("No Catalog Name")).closest("tr");
    if (row === null) throw new Error("row not found");
    expect(within(row).getByText("—")).toBeTruthy();
  });

  it("shows installed and latest version, with an update hint when they differ", async () => {
    const upToDate = egsGame({
      appId: 1800000003,
      name: "Up To Date",
      installedVersion: "2.0",
      latestVersion: "2.0",
    });
    const outdated = egsGame({
      appId: 1800000004,
      name: "Outdated",
      installedVersion: "1.0",
      latestVersion: "1.1",
    });
    renderGames({ games: [], service: null, egs: [upToDate, outdated] });

    const upRow = (await screen.findByText("Up To Date")).closest("tr");
    if (upRow === null) throw new Error("row not found");
    expect(within(upRow).getByText("2.0")).toBeTruthy();

    const outRow = screen.getByText("Outdated").closest("tr");
    if (outRow === null) throw new Error("row not found");
    expect(within(outRow).getByText(/1\.0 → 1\.1/)).toBeTruthy();
    expect(within(outRow).getByText(/есть обновление/)).toBeTruthy();
  });

  it("shows only the installed version and no update hint when the catalog has no latest version", async () => {
    // Ветка `latestVersion === null` — отдельно от «версии совпадают» выше: это другая
    // причина не показывать подсказку об обновлении.
    const noLatest = egsGame({
      appId: 1800000006,
      name: "No Latest Version",
      installedVersion: "2.0",
      latestVersion: null,
    });
    renderGames({ games: [], service: null, egs: [noLatest] });

    const row = (await screen.findByText("No Latest Version")).closest("tr");
    if (row === null) throw new Error("row not found");
    expect(within(row).getByText("2.0")).toBeTruthy();
    expect(within(row).queryByText(/есть обновление/)).toBeNull();
    expect(within(row).queryByText(/→/)).toBeNull();
  });

  it("I2: on + empty reason disables Save and does not call setEgsBlocked", async () => {
    const game = egsGame({
      appId: 1800000007,
      name: "Empty Reason Game",
    });
    renderGames({ games: [], service: null, egs: [game] });

    const row = (await screen.findByText("Empty Reason Game")).closest("tr");
    if (row === null) throw new Error("row not found");

    fireEvent.click(
      within(row).getByRole("switch", { name: "Не запускается в GameCrate" }),
    );
    const reasonInput = within(row).getByLabelText(
      "Причина блокировки",
    ) as HTMLInputElement;
    fireEvent.change(reasonInput, { target: { value: "   " } });

    const saveButton = within(row).getByRole("button", {
      name: "Сохранить",
    }) as HTMLButtonElement;
    expect(saveButton.disabled).toBe(true);
    expect(within(row).getByText(/Укажите причину/)).toBeTruthy();

    const callsBefore = setEgsBlockedCalls.length;
    fireEvent.click(saveButton);
    expect(setEgsBlockedCalls.length).toBe(callsBefore);
  });

  it("I2: on + reason sends setEgsBlocked with the trimmed reason", async () => {
    const game = egsGame({
      appId: 1800000008,
      name: "Trim Reason Game",
    });
    renderGames({ games: [], service: null, egs: [game] });

    const row = (await screen.findByText("Trim Reason Game")).closest("tr");
    if (row === null) throw new Error("row not found");

    fireEvent.click(
      within(row).getByRole("switch", { name: "Не запускается в GameCrate" }),
    );
    const reasonInput = within(row).getByLabelText(
      "Причина блокировки",
    ) as HTMLInputElement;
    fireEvent.change(reasonInput, {
      target: { value: "  не работает мышь  " },
    });

    const saveButton = within(row).getByRole("button", {
      name: "Сохранить",
    }) as HTMLButtonElement;
    expect(saveButton.disabled).toBe(false);
    fireEvent.click(saveButton);

    await waitFor(() => {
      expect(setEgsBlockedCalls.at(-1)).toEqual({
        payload: { appId: 1800000008, reason: "не работает мышь" },
        reactivityKeys: ["admin"],
      });
    });
  });

  it("I2: off sends setEgsBlocked with null (unblocks)", async () => {
    const game = egsGame({
      appId: 1800000009,
      name: "Already Blocked Game",
      blockedReason: "старая причина",
    });
    renderGames({ games: [], service: null, egs: [game] });

    const row = (await screen.findByText("Already Blocked Game")).closest("tr");
    if (row === null) throw new Error("row not found");

    const switchEl = within(row).getByRole("switch", {
      name: "Не запускается в GameCrate",
    });
    expect(switchEl.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(switchEl);

    fireEvent.click(within(row).getByRole("button", { name: "Сохранить" }));

    await waitFor(() => {
      expect(setEgsBlockedCalls.at(-1)).toEqual({
        payload: { appId: 1800000009, reason: null },
        reactivityKeys: ["admin"],
      });
    });
  });

  it("delete button reuses the Steam delete flow (admin.games.delete)", async () => {
    const game = egsGame({
      appId: 1800000005,
      name: "Delete Me",
      workerId: "msk-3",
      sizeBytes: 50 * 1024 * 1024,
    });
    renderGames({ games: [], service: null, egs: [game] });

    const row = (await screen.findByText("Delete Me")).closest("tr");
    if (row === null) throw new Error("row not found");
    fireEvent.click(within(row).getByRole("button", { name: "Удалить" }));

    expect(
      await screen.findByText("Удалить Delete Me с сервера msk-3?"),
    ).toBeTruthy();
    const dialog = screen.getByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Удалить" }));

    await waitFor(() => {
      expect(deleteCalls.at(-1)).toEqual({
        payload: { workerId: "msk-3", appId: 1800000005 },
        reactivityKeys: ["admin"],
      });
    });
  });
});

describe("GamesTab shared library group", () => {
  const valheimOld = sharedVersion({
    id: "v-old",
    appId: 892970,
    name: "Valheim",
    buildId: "15000001",
    sizeBytes: 2 * 1024 ** 3,
    lastLaunchAt: new Date("2026-12-09T10:00:00Z").toISOString(),
    launches: 4,
    stale: true,
  });
  const valheimNew = sharedVersion({
    id: "v-new",
    appId: 892970,
    name: "Valheim",
    buildId: "15000002",
    sizeBytes: 3 * 1024 ** 3,
    launches: 7,
    activeSessions: 2,
  });

  it("hides the group when shared is null", async () => {
    renderGames({ games: [], service: null, shared: null });

    expect(await screen.findByText("Игр на хранилище нет")).toBeTruthy();
    expect(screen.queryByText("Общая библиотека")).toBeNull();
  });

  it("shows shared library group with usage", async () => {
    renderGames({
      games: [],
      service: null,
      shared: {
        usedBytes: 5 * 1024 ** 3,
        totalBytes: 1000 * 1024 ** 3,
        versions: [valheimOld, valheimNew],
      },
    });

    expect(await screen.findByText("Общая библиотека")).toBeTruthy();
    expect(
      screen.getByText("занято 5,0 из 1000 ГБ · свободно 995"),
    ).toBeTruthy();
    for (const name of [
      "Игра",
      "Версия",
      "Размер",
      "Последний запуск",
      "Запусков",
      "В сессиях",
      "Устарела",
    ]) {
      expect(
        screen.getAllByRole("columnheader", { name }).length,
      ).toBeGreaterThan(0);
    }

    const oldRow = screen.getByText("15000001").closest("tr");
    if (oldRow === null) throw new Error("row not found");
    expect(within(oldRow).getByText("Valheim")).toBeTruthy();
    expect(within(oldRow).getByText("2,0 ГБ")).toBeTruthy();
    expect(within(oldRow).getByText("4")).toBeTruthy();
    expect(within(oldRow).getByText("устарела")).toBeTruthy();
    expect(
      (
        within(oldRow).getByRole("button", {
          name: "Удалить",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);

    const newRow = screen.getByText("15000002").closest("tr");
    if (newRow === null) throw new Error("row not found");
    expect(within(newRow).getByText("3,0 ГБ")).toBeTruthy();
    expect(within(newRow).getByText("7")).toBeTruthy();
    expect(within(newRow).getByText("2")).toBeTruthy();
    expect(within(newRow).getByText("—")).toBeTruthy();
    expect(within(newRow).queryByText("устарела")).toBeNull();
    // В сессии — удалить нельзя, как у игр на серверах.
    expect(
      (
        within(newRow).getByRole("button", {
          name: "Удалить",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it("shows a deleting version without a button and the delete error under the name", async () => {
    renderGames({
      games: [],
      service: null,
      shared: {
        usedBytes: 0,
        totalBytes: 1000 * 1024 ** 3,
        versions: [
          sharedVersion({
            id: "v-deleting",
            appId: 1091500,
            name: "Katana ZERO",
            buildId: "201",
            deleting: true,
          }),
          sharedVersion({
            id: "v-failed",
            appId: 2379780,
            name: "Balatro",
            buildId: "202",
            deleteError: "нет доступа к хранилищу",
          }),
        ],
      },
    });

    const deletingRow = (await screen.findByText("201")).closest("tr");
    if (deletingRow === null) throw new Error("row not found");
    expect(within(deletingRow).getByText("Удаляется…")).toBeTruthy();
    expect(within(deletingRow).queryByRole("button")).toBeNull();

    const failedRow = screen.getByText("202").closest("tr");
    if (failedRow === null) throw new Error("row not found");
    expect(
      within(failedRow).getByText(
        "Не удалось удалить: нет доступа к хранилищу",
      ),
    ).toBeTruthy();
    // Повторить можно: кнопка на месте.
    expect(
      within(failedRow).getByRole("button", { name: "Удалить" }),
    ).toBeTruthy();
  });

  it("delete shared version asks for confirmation and sends versionId", async () => {
    deleteSharedResult = "started";
    const toastSuccess = spyOn(toast, "success").mockImplementation(
      () => "toast",
    );
    renderGames({
      games: [],
      service: null,
      shared: {
        usedBytes: 0,
        totalBytes: 1000 * 1024 ** 3,
        versions: [valheimOld],
      },
    });

    const row = (await screen.findByText("15000001")).closest("tr");
    if (row === null) throw new Error("row not found");
    fireEvent.click(within(row).getByRole("button", { name: "Удалить" }));

    expect(
      await screen.findByText(
        "Удалить Valheim (сборка 15000001) из общей библиотеки?",
      ),
    ).toBeTruthy();
    const dialog = screen.getByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Удалить" }));

    await waitFor(() => {
      expect(deleteSharedCalls.at(-1)).toEqual({
        payload: { versionId: "v-old" },
        reactivityKeys: ["admin"],
      });
      expect(toastSuccess).toHaveBeenCalledWith("Версия удаляется");
    });
    toastSuccess.mockRestore();
  });

  it("delete shared version shows in-use message", async () => {
    deleteSharedResult = "inUse";
    const toastError = spyOn(toast, "error").mockImplementation(() => "toast");
    renderGames({
      games: [],
      service: null,
      shared: {
        usedBytes: 0,
        totalBytes: 1000 * 1024 ** 3,
        versions: [valheimOld],
      },
    });

    const row = (await screen.findByText("15000001")).closest("tr");
    if (row === null) throw new Error("row not found");
    fireEvent.click(within(row).getByRole("button", { name: "Удалить" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Удалить" }));

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith("Нельзя удалить: игра в сессии");
    });
    toastError.mockRestore();
    deleteSharedResult = "started";
  });
});

// Каждый тест — свой `appId`, не пересекающийся с `describe("GamesTab")` выше
// (комментарий у `requirementsStore`).
describe("GameRequirementsPanel (expand row)", () => {
  const GiB = 1024 ** 3;

  const emptyRequirements = (
    patch: Partial<AdminGameRequirements> = {},
  ): AdminGameRequirements => ({
    requirements: null,
    rows: [],
    overall: { sessions: 0, vramP95: null, ramP95: null, cpuP95: null },
    ...patch,
  });

  it("shows 'нет данных' when the game has no stored requirements", async () => {
    const noDataGame = game({ appId: 9001, name: "No Data Game" });
    requirementsStore[9001] = emptyRequirements();

    renderGames({ games: [noDataGame], service: null });
    fireEvent.click(await screen.findByText("No Data Game"));

    expect(
      await screen.findByText(
        "нет данных, запускается только на самом сильном классе",
      ),
    ).toBeTruthy();
  });

  it("«Принять» fills in the requirement fields from the suggestion", async () => {
    const suggestGame = game({ appId: 9002, name: "Suggest Game" });
    requirementsStore[9002] = emptyRequirements({
      overall: {
        sessions: 3,
        vramP95: 3.3 * GiB,
        ramP95: 1 * GiB,
        cpuP95: 2.1,
      },
    });

    renderGames({ games: [suggestGame], service: null });
    fireEvent.click(await screen.findByText("Suggest Game"));

    const accept = await screen.findByRole("button", { name: "Принять" });
    fireEvent.click(accept);

    expect((screen.getByLabelText("VRAM, GB") as HTMLInputElement).value).toBe(
      "4.0",
    );
    expect((screen.getByLabelText("RAM, GB") as HTMLInputElement).value).toBe(
      "2.0",
    );
    expect(
      (screen.getByLabelText("Потоки CPU") as HTMLInputElement).value,
    ).toBe("3");
  });

  it("shows a crash hint line for a GPU with a high crash share", async () => {
    const crashGame = game({ appId: 9003, name: "Crash Game" });
    requirementsStore[9003] = emptyRequirements({
      rows: [
        {
          gpuName: "Test GPU",
          className: null,
          sessions: 5,
          vramP95: null,
          ramP95: null,
          cpuP95: null,
          gpuUtilP95: null,
          crashShare: 0.5,
          otherShare: 0,
          vramSources: ["process"],
          perSlotVramBytes: 4 * GiB,
        },
      ],
    });

    renderGames({ games: [crashGame], service: null });
    fireEvent.click(await screen.findByText("Crash Game"));

    expect(
      await screen.findByText(
        "На Test GPU игра падает в 50% сессий — поднять минимум VRAM выше 4.0 GB?",
      ),
    ).toBeTruthy();
  });
});
