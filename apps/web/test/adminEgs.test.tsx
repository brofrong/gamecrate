// Карточка «Epic Games Store» на вкладке «Настройки» (Task 15): переключатель
// «Включён» целиком закрывает/открывает каталог EGS, не трогая уже привязанные
// аккаунты игроков — плюс строка о риске (неофициальный путь, как у входа Epic,
// см. `EpicLogin.tsx`). Тестируем `EgsSettingsCard` напрямую (приём как в
// `adminCloud.test.tsx`), без похода через весь маршрут `/admin`.
import { describe, expect, it, mock } from "bun:test";
import type { EgsSettings } from "@cg/rpc";
import { RegistryProvider } from "@effect/atom-react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Effect } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { rpcStub } from "./moduleStubs";

type InitialValue =
  NonNullable<
    Parameters<typeof RegistryProvider>[0]["initialValues"]
  > extends Iterable<infer T>
    ? T
    : never;

const adminEgsAtom = Atom.make(
  AsyncResult.initial<EgsSettings, { readonly _tag: string }>(),
);

const updateCalls: Array<unknown> = [];
const adminUpdateEgsAtom = Atom.fn((arg: unknown) => {
  updateCalls.push(arg);
  return Effect.succeed({ enabled: true } satisfies EgsSettings);
});

mock.module("../src/rpc", () => ({
  ...rpcStub(),
  adminEgsAtom,
  adminUpdateEgsAtom,
  adminUpdateEgsArgs: (settings: EgsSettings) => ({
    payload: settings,
    reactivityKeys: ["admin"],
  }),
}));

const { EgsSettingsCard } = await import(
  "../src/components/admin/EgsSettingsCard"
);

function renderCard(settings: EgsSettings = { enabled: false }) {
  const initialValues: Array<InitialValue> = [
    [adminEgsAtom, AsyncResult.success(settings)],
  ];
  return render(
    <RegistryProvider initialValues={initialValues}>
      <EgsSettingsCard />
    </RegistryProvider>,
  );
}

describe("EgsSettingsCard", () => {
  it("shows the «Включён» switch and a risk line", async () => {
    renderCard({ enabled: false });

    const toggle = await screen.findByRole("switch", { name: "Включён" });
    expect((toggle as HTMLButtonElement).getAttribute("aria-checked")).toBe(
      "false",
    );
    expect(
      screen.getByText(/неофициальным путём/),
    ).toBeTruthy();
  });

  it("switch calls admin.egs.update", async () => {
    renderCard({ enabled: false });

    const toggle = await screen.findByRole("switch", { name: "Включён" });
    fireEvent.click(toggle);

    await waitFor(() => {
      expect(updateCalls.at(-1)).toEqual({
        payload: { enabled: true },
        reactivityKeys: ["admin"],
      });
    });
  });
});
