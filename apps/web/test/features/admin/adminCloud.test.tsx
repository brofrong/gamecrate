// `CloudPanel` рендерится напрямую, без маршрута `/admin` (как в `adminTariffs.test.tsx`).
import { describe, expect, it } from "bun:test";
import type {
  AdminCloudServer,
  AdminCloudView,
  AdminRegion,
  AdminWorkerClass,
  CloudSettings,
} from "@cg/rpc";
import { RegistryProvider } from "@effect/atom-react";
import { RouterProvider } from "@tanstack/react-router";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Effect } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { mockRpc } from "../../moduleStubs";
import { testRouter } from "../../router";

type InitialValue =
  NonNullable<
    Parameters<typeof RegistryProvider>[0]["initialValues"]
  > extends Iterable<infer T>
    ? T
    : never;

const adminCloudAtom = Atom.make(
  AsyncResult.initial<AdminCloudView, { readonly _tag: string }>(),
);

const updateCalls: Array<unknown> = [];
const addCalls: Array<unknown> = [];
const deleteCalls: Array<unknown> = [];

/** Меняются перед каждым тестом, что ожидает нестандартный ответ сервера. */
let updateResult:
  CloudSettings | "classNotFound" | "regionNotFound" | "maxAboveQuota" =
  "classNotFound";
let addResult: "ok" | "atMax" = "ok";
let deleteResult: "ok" | "notFound" = "ok";

const adminUpdateCloudSettingsAtom = Atom.fn((arg: unknown) => {
  updateCalls.push(arg);
  return Effect.succeed(updateResult);
});
const adminAddCloudServerAtom = Atom.fn((arg: unknown) => {
  addCalls.push(arg);
  return Effect.succeed(addResult);
});
const adminDeleteCloudServerAtom = Atom.fn((arg: unknown) => {
  deleteCalls.push(arg);
  return Effect.succeed(deleteResult);
});

mockRpc(() => ({
  adminCloudAtom,
  adminUpdateCloudSettingsAtom,
  adminUpdateCloudSettingsArgs: (settings: unknown) => ({
    payload: settings,
    reactivityKeys: ["admin"],
  }),
  adminAddCloudServerAtom,
  adminAddCloudServerArgs: { payload: undefined, reactivityKeys: ["admin"] },
  adminDeleteCloudServerAtom,
  adminDeleteCloudServerArgs: (id: string) => ({
    payload: { id },
    reactivityKeys: ["admin"],
  }),
}));

const { CloudPanel } = await import("../../../src/features/admin/CloudPanel");

const settings: CloudSettings = {
  enabled: true,
  minServers: 0,
  maxServers: 3,
  spareSlots: 1,
  imageId: "img-1",
  flavorId: "3101",
  volumeType: "universal2.ru-6a",
  volumeGb: 200,
  deleteWindowStartMinute: 50,
  deleteWindowEndMinute: 58,
  activeTimeoutMinutes: 3,
  enrollTimeoutMinutes: 10,
  pricePerHourRub: 97,
  classId: null,
  regionId: null,
  sharedLibrary: { enabled: false, nfsExport: "", sizeGb: 1000 },
};

const classes: ReadonlyArray<AdminWorkerClass> = [
  { id: "c-standard", name: "Стандарт", rank: 1, workers: 1 },
];
const regions: ReadonlyArray<AdminRegion> = [
  { id: "r-msk", code: "msk", name: "Москва", position: 0, workers: 1 },
];

const server = (
  patch: Partial<AdminCloudServer> & { id: string; name: string },
): AdminCloudServer => ({
  workerId: null,
  state: "ready",
  publicIp: null,
  createdAt: "2026-12-02T08:00:00.000Z",
  readyAt: "2026-12-02T08:02:00.000Z",
  deletedAt: null,
  error: null,
  busy: false,
  deleteRequested: false,
  sharedLibrary: false,
  ...patch,
});

const view = (patch: Partial<AdminCloudView> = {}): AdminCloudView => ({
  settings,
  status: {
    checkedAt: "2026-12-02T08:05:00.000Z",
    error: "нет доступных ресурсов",
    pausedUntil: "2026-12-02T11:30:00.000Z",
    tokenExpiresAt: "2026-12-02T12:00:00.000Z",
    floatingIpQuota: 12,
    infra: null,
    createFailures: 1,
    errorKind: "api",
  },
  servers: [
    server({
      id: "s1",
      name: "sel-aaa111",
      state: "ready",
      publicIp: "1.2.3.4",
    }),
    server({ id: "s2", name: "sel-bbb222", state: "creating", readyAt: null }),
  ],
  spend: { todayRub: 150, monthRub: 3200 },
  archivedCount: 0,
  sharedSpace: null,
  ...patch,
});

function renderPanel(value: AdminCloudView = view()) {
  const initialValues: Array<InitialValue> = [
    [adminCloudAtom, AsyncResult.success(value)],
  ];
  return render(
    <RegistryProvider initialValues={initialValues}>
      <RouterProvider
        router={testRouter(<CloudPanel classes={classes} regions={regions} />)}
      />
    </RegistryProvider>,
  );
}

describe("CloudPanel", () => {
  it("shows status error and servers with russian states", async () => {
    renderPanel();

    // Строка состояния — ошибка, пауза и токен по московскому времени, квота IP.
    expect(await screen.findByText("нет доступных ресурсов")).toBeTruthy();
    expect(screen.getByText(/Пауза создания до 14:30/)).toBeTruthy();
    expect(screen.getByText(/Токен истекает 15:00/)).toBeTruthy();
    expect(screen.getByText(/Квота IP: 12/)).toBeTruthy();

    // Серверы — состояние по-русски.
    const first = (await screen.findByText("sel-aaa111")).closest("tr");
    if (first === null) throw new Error("row not found");
    expect(within(first).getByText("готов")).toBeTruthy();
    expect(within(first).getByText("1.2.3.4")).toBeTruthy();
    expect(within(first).queryByText("занят")).toBeNull();

    const second = screen.getByText("sel-bbb222").closest("tr");
    if (second === null) throw new Error("row not found");
    expect(within(second).getByText("создаётся")).toBeTruthy();
    expect(within(second).getByText("—")).toBeTruthy();

    // Расход — точный текст.
    expect(
      screen.getByText("≈ 150 ₽ сегодня · 3200 ₽ за месяц (оценка)"),
    ).toBeTruthy();
  });

  it("no capacity in Selectel shows a notice with the next attempt instead of a red error", async () => {
    renderPanel(
      view({
        status: {
          ...view().status!,
          error:
            "В Selectel нет свободных серверов этой конфигурации (зона ru-6a)",
          errorKind: "capacity",
          createFailures: 3,
        },
      }),
    );

    const notice = await screen.findByRole("status");
    expect(
      within(notice).getByText("В облаке не хватает серверов"),
    ).toBeTruthy();
    expect(
      within(notice).getByText(
        "В Selectel нет свободных серверов этой конфигурации (зона ru-6a)",
      ),
    ).toBeTruthy();
    expect(
      within(notice).getByText(
        /Отказов подряд: 3\. Следующая попытка в 14:30\./,
      ),
    ).toBeTruthy();
    // Пауза — в плашке, отдельной строкой не дублируется; токен и квота остаются.
    expect(screen.queryByText(/Пауза создания до/)).toBeNull();
    expect(screen.getByText(/Токен истекает 15:00/)).toBeTruthy();
  });

  it("failed server shows why it failed", async () => {
    renderPanel(
      view({
        servers: [
          server({
            id: "s3",
            name: "sel-ccc333",
            state: "failed",
            readyAt: null,
            error: "сервер не стал ACTIVE за 3 мин",
          }),
          server({ id: "s4", name: "sel-ddd444", error: "старая ошибка" }),
        ],
      }),
    );

    const failed = (await screen.findByText("sel-ccc333")).closest("tr");
    if (failed === null) throw new Error("row not found");
    expect(within(failed).getByText("ошибка")).toBeTruthy();
    expect(
      within(failed).getByText("сервер не стал ACTIVE за 3 мин"),
    ).toBeTruthy();

    // У живого сервера ошибка не показывается.
    expect(screen.queryByText("старая ошибка")).toBeNull();
  });

  it("saving settings sends admin.cloud.update", async () => {
    updateResult = settings;
    renderPanel();

    fireEvent.change(await screen.findByLabelText("Максимум серверов"), {
      target: { value: "4" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() => {
      const call = updateCalls.at(-1) as { payload: CloudSettings };
      expect(call.payload.maxServers).toBe(4);
      // Не редактируемые в форме поля уходят как были загружены, не теряются.
      expect(call.payload.flavorId).toBe("3101");
      expect(call.payload.volumeType).toBe("universal2.ru-6a");
    });
  });

  it("shows shared library space by the server measurement", async () => {
    const GiB = 1024 ** 3;
    renderPanel(
      view({
        sharedSpace: {
          totalBytes: 2048 * GiB,
          usedBytes: 220 * GiB,
          freeBytes: 1828 * GiB,
          measured: true,
        },
      }),
    );

    expect(
      await screen.findByText("занято 0,2 из 2,0 ТБ · свободно 1,8"),
    ).toBeTruthy();
    expect(screen.getByText("По замеру сервера общего режима")).toBeTruthy();
  });

  it("marks shared library space as an estimate without a measurement", async () => {
    renderPanel(
      view({
        sharedSpace: {
          totalBytes: 1024 ** 4,
          usedBytes: 0,
          freeBytes: 1024 ** 4,
          measured: false,
        },
      }),
    );

    expect(
      await screen.findByText(/^Оценка: серверов общего режима нет/),
    ).toBeTruthy();
  });

  it("hides shared library space while the mode is off", async () => {
    renderPanel();

    await screen.findByLabelText("Общая библиотека игр");
    expect(screen.queryByText("Место")).toBeNull();
  });

  it("shared library checkbox disabled without export", async () => {
    renderPanel();

    const checkbox = (await screen.findByLabelText(
      "Общая библиотека игр",
    )) as HTMLButtonElement;
    expect(checkbox.disabled).toBe(true);
    expect(screen.getByText("Действует на новые серверы")).toBeTruthy();

    const address = screen.getByLabelText("Адрес хранилища (NFS)");
    fireEvent.change(address, {
      target: { value: "10.77.0.5:/shares/share-1" },
    });
    expect(checkbox.disabled).toBe(false);
  });

  it("clearing the address keeps the switch on and blocks saving", async () => {
    renderPanel();
    const before = updateCalls.length;

    const address = await screen.findByLabelText("Адрес хранилища (NFS)");
    fireEvent.change(address, {
      target: { value: "10.77.0.5:/shares/share-1" },
    });
    const checkbox = screen.getByLabelText(
      "Общая библиотека игр",
    ) as HTMLButtonElement;
    fireEvent.click(checkbox);
    fireEvent.change(address, { target: { value: "" } });
    // Режим молча не выключается; включённую галочку всё ещё можно снять.
    expect(checkbox.getAttribute("aria-checked")).toBe("true");
    expect(checkbox.disabled).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    expect(
      await screen.findByText("Адрес вида 10.77.0.5:/shares/share-…"),
    ).toBeTruthy();
    expect(updateCalls.length).toBe(before);

    fireEvent.click(checkbox);
    expect(checkbox.getAttribute("aria-checked")).toBe("false");
    expect(checkbox.disabled).toBe(true);
  });

  it("saves shared library settings", async () => {
    updateResult = settings;
    renderPanel();

    fireEvent.change(await screen.findByLabelText("Адрес хранилища (NFS)"), {
      target: { value: " 10.77.0.5:/shares/share-1 " },
    });
    fireEvent.change(screen.getByLabelText("Объём, ГБ"), {
      target: { value: "2000" },
    });
    fireEvent.click(screen.getByLabelText("Общая библиотека игр"));
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() => {
      const call = updateCalls.at(-1) as { payload: CloudSettings };
      expect(call.payload.sharedLibrary).toEqual({
        enabled: true,
        nfsExport: "10.77.0.5:/shares/share-1",
        sizeGb: 2000,
      });
    });
  });

  it("invalid shared library address or size is not sent", async () => {
    renderPanel();
    const before = updateCalls.length;

    fireEvent.change(await screen.findByLabelText("Адрес хранилища (NFS)"), {
      target: { value: "share-1" },
    });
    fireEvent.click(screen.getByLabelText("Общая библиотека игр"));
    fireEvent.change(screen.getByLabelText("Объём, ГБ"), {
      target: { value: "10" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    expect(
      await screen.findByText("Адрес вида 10.77.0.5:/shares/share-…"),
    ).toBeTruthy();
    expect(screen.getByText("Целое число от 100 до 100000")).toBeTruthy();
    expect(updateCalls.length).toBe(before);
  });

  it("cloud server row marks shared library mode", async () => {
    renderPanel(
      view({
        servers: [
          server({ id: "s1", name: "sel-aaa111", sharedLibrary: true }),
          server({ id: "s2", name: "sel-bbb222" }),
        ],
      }),
    );

    const shared = (await screen.findByText("sel-aaa111")).closest("tr");
    if (shared === null) throw new Error("row not found");
    expect(within(shared).getByText("общая библиотека")).toBeTruthy();
    const local = screen.getByText("sel-bbb222").closest("tr");
    if (local === null) throw new Error("row not found");
    expect(within(local).queryByText("общая библиотека")).toBeNull();
  });

  it("add server button calls addServer and shows atMax", async () => {
    addResult = "atMax";
    renderPanel();

    fireEvent.click(
      await screen.findByRole("button", { name: "Добавить сервер сейчас" }),
    );

    await waitFor(() => expect(addCalls.length).toBe(1));
    expect(await screen.findByText("Уже максимум серверов")).toBeTruthy();
  });

  it("delete asks for confirmation", async () => {
    deleteResult = "ok";
    renderPanel();

    const row = (await screen.findByText("sel-aaa111")).closest("tr");
    if (row === null) throw new Error("row not found");
    fireEvent.click(
      within(row).getByRole("button", { name: "Удалить сейчас" }),
    );

    expect(await screen.findByText("Удалить сервер сейчас?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Удалить" }));

    await waitFor(() => {
      expect(deleteCalls.at(-1)).toEqual({
        payload: { id: "s1" },
        reactivityKeys: ["admin"],
      });
    });
  });

  it("busy server shows a different confirmation text", async () => {
    renderPanel(
      view({
        servers: [
          server({
            id: "s1",
            name: "sel-aaa111",
            busy: true,
          }),
        ],
      }),
    );

    const row = (await screen.findByText("sel-aaa111")).closest("tr");
    if (row === null) throw new Error("row not found");
    expect(within(row).getByText("занят")).toBeTruthy();
    fireEvent.click(
      within(row).getByRole("button", { name: "Удалить сейчас" }),
    );

    expect(
      await screen.findByText(
        "Сервер занят — удалится, когда освободится. Удалить?",
      ),
    ).toBeTruthy();
  });

  it("delete already requested — no button, shows the status text instead", async () => {
    renderPanel(
      view({
        servers: [
          server({ id: "s1", name: "sel-aaa111", deleteRequested: true }),
        ],
      }),
    );

    const row = (await screen.findByText("sel-aaa111")).closest("tr");
    if (row === null) throw new Error("row not found");
    expect(within(row).getByText("удаление запрошено")).toBeTruthy();
    expect(
      within(row).queryByRole("button", { name: "Удалить сейчас" }),
    ).toBeNull();
  });
});
