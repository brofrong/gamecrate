import { Effect, Layer } from "effect";
import { EpicClient, type EpicClientShape } from "../../src/epic/EpicClient";

/** Один вызов фейкового `EpicClient` — какой метод, с какими аргументами. */
export interface FakeEpicClientCall {
  readonly name: keyof EpicClientShape;
  readonly args: ReadonlyArray<unknown>;
}

/**
 * Фейковый `EpicClient`: метод, не подменённый в `overrides`, падает дефектом (тест его не
 * ожидал). `calls` — журнал вызовов по порядку с аргументами: проверить, что к Epic не
 * стучались, или что аргументы ожидаемые (группировка по `namespace`, размер пачки).
 */
export const makeFakeEpicClient = (
  overrides: Partial<EpicClientShape> = {},
) => {
  const calls: Array<FakeEpicClientCall> = [];
  const notStubbed = (name: keyof EpicClientShape) => () =>
    Effect.die(
      new Error(`fake EpicClient: ${name} is not stubbed in this test`),
    );
  const track =
    <Args extends ReadonlyArray<unknown>, A, E>(
      name: keyof EpicClientShape,
      fn: (...args: Args) => Effect.Effect<A, E>,
    ) =>
    (...args: Args) => {
      calls.push({ name, args });
      return fn(...args);
    };
  const shape: EpicClientShape = {
    switchClientToken: track(
      "switchClientToken",
      overrides.switchClientToken ?? notStubbed("switchClientToken"),
    ),
    deviceAuthorization: track(
      "deviceAuthorization",
      overrides.deviceAuthorization ?? notStubbed("deviceAuthorization"),
    ),
    pollDeviceCode: track(
      "pollDeviceCode",
      overrides.pollDeviceCode ?? notStubbed("pollDeviceCode"),
    ),
    exchangeCode: track(
      "exchangeCode",
      overrides.exchangeCode ?? notStubbed("exchangeCode"),
    ),
    launcherTokens: track(
      "launcherTokens",
      overrides.launcherTokens ?? notStubbed("launcherTokens"),
    ),
    refresh: track("refresh", overrides.refresh ?? notStubbed("refresh")),
    assets: track("assets", overrides.assets ?? notStubbed("assets")),
    catalogItems: track(
      "catalogItems",
      overrides.catalogItems ?? notStubbed("catalogItems"),
    ),
    killSession: track(
      "killSession",
      overrides.killSession ?? notStubbed("killSession"),
    ),
  };
  return { layer: Layer.succeed(EpicClient, shape), calls };
};
