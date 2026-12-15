// RPC подменяется через `mockRpc` полным набором экспортов: `src/routes/admin.tsx`
// статически импортирует все вкладки (см. `adminGames.test.tsx`).
import { describe, expect, it } from "bun:test";
import {
  type AdminCloudView,
  type AdminRegion,
  type AdminWorker,
  type CurrentUserShape,
  defaultCloudSettings,
} from "@cg/rpc";
import { render, screen } from "@testing-library/react";
import {
  createMemoryHistory,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { AsyncResult, Atom } from "effect/reactivity";
import { RegistryProvider } from "@effect/atom-react";
import { mockRpc } from "../../moduleStubs";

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
const adminWorkersAtom = Atom.make(
  AsyncResult.initial<Array<AdminWorker>, { readonly _tag: string }>(),
);
const adminRegionsAtom = Atom.make(
  AsyncResult.initial<Array<AdminRegion>, { readonly _tag: string }>(),
);
const adminCloudAtom = Atom.make(
  AsyncResult.initial<AdminCloudView, { readonly _tag: string }>(),
);

mockRpc(() => ({
  meAtom,
  adminPingAtom,
  adminWorkersAtom,
  adminRegionsAtom,
  adminCloudAtom,
  adminClassesAtom: Atom.make(AsyncResult.success([])),
  adminSessionsAtom: Atom.family((_failedOnly: boolean) =>
    Atom.make(AsyncResult.success({ active: [], recent: [] })),
  ),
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

const worker = (patch: Partial<AdminWorker> & { id: string }): AdminWorker => ({
  publicIp: "1.2.3.4",
  slots: 1,
  roles: ["worker"],
  online: true,
  lastSeenAt: new Date("2026-11-09T12:00:00Z").toISOString(),
  draining: false,
  classId: null,
  regionId: null,
  enrolled: true,
  pendingCode: null,
  hardware: null,
  versions: null,
  stats: null,
  sessions: [],
  cloud: false,
  ...patch,
});

const routeTree = rootRoute.addChildren([adminRoute]);

const cloudView = (archivedCount: number): AdminCloudView => ({
  settings: defaultCloudSettings,
  status: null,
  servers: [],
  spend: { todayRub: 0, monthRub: 0 },
  archivedCount,
  sharedSpace: null,
});

function renderWorkers(
  workers: ReadonlyArray<AdminWorker>,
  regions: ReadonlyArray<AdminRegion>,
  cloud: AdminCloudView = cloudView(0),
) {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/admin?tab=workers"] }),
  });
  const initialValues: Array<InitialValue> = [
    [meAtom, AsyncResult.success(admin)],
    [adminWorkersAtom, AsyncResult.success(workers)],
    [adminRegionsAtom, AsyncResult.success(regions)],
    [adminCloudAtom, AsyncResult.success(cloud)],
  ];
  return render(
    <RegistryProvider initialValues={initialValues}>
      <RouterProvider router={router} />
    </RegistryProvider>,
  );
}

describe("WorkersTab", () => {
  it('groups workers by region in position order with "Без региона" last', async () => {
    // `admin.regions.list` отдаёт регионы по `position asc`, а `RegionsCard` (как и
    // `ClassesCard`) не пересортировывает — порядок здесь как от настоящего API.
    const regions: ReadonlyArray<AdminRegion> = [
      { id: "r-msk", code: "msk", name: "Москва", position: 0, workers: 1 },
      { id: "r-spb", code: "spb", name: "Питер", position: 1, workers: 1 },
    ];
    const workers: ReadonlyArray<AdminWorker> = [
      worker({ id: "spb-1", regionId: "r-spb" }),
      worker({ id: "msk-1", regionId: "r-msk" }),
      worker({ id: "no-region-1", regionId: null }),
    ];
    renderWorkers(workers, regions);
    await screen.findByText("spb-1");

    const text = document.body.textContent ?? "";
    const mskIndex = text.indexOf("Москва");
    const spbIndex = text.indexOf("Питер");
    const noRegionIndex = text.indexOf("Без региона");

    expect(mskIndex).toBeGreaterThan(-1);
    expect(spbIndex).toBeGreaterThan(-1);
    expect(noRegionIndex).toBeGreaterThan(-1);
    expect(mskIndex).toBeLessThan(spbIndex);
    expect(spbIndex).toBeLessThan(noRegionIndex);
  });

  it("shows the empty message when there are no workers at all", async () => {
    renderWorkers([], []);
    expect(
      await screen.findByText(
        "Воркеров нет: ни один агент ещё не подключался.",
      ),
    ).toBeTruthy();
  });

  it("shows the collapsed archive with the count below the servers", async () => {
    renderWorkers([worker({ id: "srv5" })], [], cloudView(37));
    const toggle = await screen.findByRole("button", { name: /Архив \(37\)/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const text = document.body.textContent ?? "";
    expect(text.indexOf("srv5")).toBeLessThan(text.indexOf("Архив (37)"));
  });

  it("hides the archive block when nothing is archived", async () => {
    renderWorkers([worker({ id: "srv5" })], [], cloudView(0));
    await screen.findByText("srv5");
    expect(screen.queryByRole("button", { name: /Архив/ })).toBeNull();
  });
});
