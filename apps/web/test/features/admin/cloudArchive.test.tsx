// `CloudArchive` рендерится напрямую, без маршрута `/admin` (как `adminCloud.test.tsx`).
import { describe, expect, it } from "bun:test";
import type { AdminCloudArchiveServer } from "@cg/rpc";
import { RegistryProvider } from "@effect/atom-react";
import { RouterProvider } from "@tanstack/react-router";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { AsyncResult, Atom } from "effect/reactivity";
import { mockRpc } from "../../moduleStubs";
import { testRouter } from "../../router";

const archive: Array<AdminCloudArchiveServer> = [
  {
    id: "a1",
    name: "sel-71d4c1",
    workerId: "sel-71d4c1",
    createdAt: "2026-12-09T11:02:00.000Z",
    readyAt: "2026-12-09T11:05:00.000Z",
    deletedAt: "2026-12-09T12:40:00.000Z",
    error: null,
  },
  {
    id: "a2",
    name: "sel-0f0f0f",
    workerId: null,
    createdAt: "2026-12-08T10:00:00.000Z",
    readyAt: null,
    deletedAt: "2026-12-08T10:04:00.000Z",
    error: "сервер не стал ACTIVE за 3 мин",
  },
];

/** Сколько раз компонент прочитал атом архива: чтение и запускает RPC. */
const reads = { count: 0 };
const adminCloudArchiveAtom = Atom.make(() => {
  reads.count += 1;
  return AsyncResult.success<
    ReadonlyArray<AdminCloudArchiveServer>,
    { readonly _tag: string }
  >(archive);
});

mockRpc(() => ({ adminCloudArchiveAtom }));

const { CloudArchive } =
  await import("../../../src/features/admin/CloudArchive");
const { formatShortDate } =
  await import("../../../src/features/admin/adminFormat");

function renderArchive(count: number) {
  reads.count = 0;
  return render(
    <RegistryProvider>
      <RouterProvider
        router={testRouter(
          <>
            <span>отрисовано</span>
            <CloudArchive count={count} />
          </>,
        )}
      />
    </RegistryProvider>,
  );
}

describe("CloudArchive", () => {
  it("is collapsed, shows the count and does not request the list", async () => {
    renderArchive(37);
    const toggle = await screen.findByRole("button", { name: /Архив \(37\)/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("sel-71d4c1")).toBeNull();
    expect(reads.count).toBe(0);
  });

  it("loads the list on click: dates, lifetime, error and logs link", async () => {
    renderArchive(2);
    fireEvent.click(await screen.findByRole("button", { name: /Архив \(2\)/ }));

    const [name] = await screen.findAllByText("sel-71d4c1");
    const row = name?.closest("tr") ?? null;
    if (row === null) throw new Error("row not found");
    expect(reads.count).toBeGreaterThan(0);
    expect(
      within(row).getByText(formatShortDate("2026-12-09T11:02:00.000Z")),
    ).toBeTruthy();
    expect(
      within(row).getByText(formatShortDate("2026-12-09T12:40:00.000Z")),
    ).toBeTruthy();
    expect(within(row).getByText("1 ч 38 мин")).toBeTruthy();

    const link = within(row).getByRole("link", { name: "Логи" });
    const url = new URL(link.getAttribute("href") ?? "", "http://x");
    expect(url.searchParams.get("tab")).toBe("logs");
    expect(url.searchParams.get("cloud")).toBe("sel-71d4c1");
    expect(url.searchParams.get("worker")).toBe("sel-71d4c1");
    expect(url.searchParams.get("from")).not.toBeNull();
    expect(url.searchParams.get("to")).not.toBeNull();
    expect(Date.parse(url.searchParams.get("from") ?? "")).toBeLessThanOrEqual(
      Date.parse("2026-12-09T11:02:00.000Z"),
    );
    expect(Date.parse(url.searchParams.get("to") ?? "")).toBeGreaterThanOrEqual(
      Date.parse("2026-12-09T12:40:00.000Z"),
    );

    // Сервер, не доживший до агента: без воркера, с причиной сбоя.
    const failed = screen.getByText("sel-0f0f0f").closest("tr");
    if (failed === null) throw new Error("row not found");
    expect(
      within(failed).getByText("сервер не стал ACTIVE за 3 мин"),
    ).toBeTruthy();
    expect(within(failed).getByText("4 мин")).toBeTruthy();
    const failedLink = within(failed).getByRole("link", { name: "Логи" });
    const failedUrl = new URL(
      failedLink.getAttribute("href") ?? "",
      "http://x",
    );
    expect(failedUrl.searchParams.get("worker")).toBeNull();
    expect(failedUrl.searchParams.get("cloud")).toBe("sel-0f0f0f");
  });

  it("renders nothing when the archive is empty", async () => {
    const { container } = renderArchive(0);
    await screen.findByText("отрисовано");
    expect(container.textContent ?? "").not.toContain("Архив");
    expect(reads.count).toBe(0);
  });
});
