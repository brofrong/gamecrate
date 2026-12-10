import { Effect, Layer } from "effect";
import { EpicClient, type EpicClientShape } from "../../src/epic/EpicClient";

/** Один вызов фейкового `EpicClient` — какой метод, с какими аргументами. */
export interface FakeEpicClientCall {
  readonly name: keyof EpicClientShape;
  readonly args: ReadonlyArray<unknown>;
}

/**
 * Фейковый `EpicClient` для тестов `EpicTokens`/`EpicLibrary` (и далее —
 * задач 9/10): что не подменили в `overrides` — падает дефектом (метод
 * вызван по ошибке, не ожидался этим тестом). `calls` — журнал всех вызовов
 * в порядке, в котором они произошли, с аргументами — для проверки, что
 * метод не стучался к Epic (`calls.filter((call) => call.name === "refresh")`
 * и т.п.) или что он получил ожидаемые аргументы (группировка по `namespace`,
 * размер пачки).
 */
export const makeFakeEpicClient = (overrides: Partial<EpicClientShape> = {}) => {
  const calls: Array<FakeEpicClientCall> = [];
  const notStubbed = (name: keyof EpicClientShape) => () =>
    Effect.die(new Error(`fake EpicClient: ${name} is not stubbed in this test`));
  const track = <Args extends ReadonlyArray<unknown>, A, E>(
    name: keyof EpicClientShape,
    fn: (...args: Args) => Effect.Effect<A, E>,
  ) =>
    (...args: Args) => {
      calls.push({ name, args });
      return fn(...args);
    };
  const shape: EpicClientShape = {
    switchClientToken: track("switchClientToken", overrides.switchClientToken ?? notStubbed("switchClientToken")),
    deviceAuthorization: track(
      "deviceAuthorization",
      overrides.deviceAuthorization ?? notStubbed("deviceAuthorization"),
    ),
    pollDeviceCode: track("pollDeviceCode", overrides.pollDeviceCode ?? notStubbed("pollDeviceCode")),
    exchangeCode: track("exchangeCode", overrides.exchangeCode ?? notStubbed("exchangeCode")),
    launcherTokens: track("launcherTokens", overrides.launcherTokens ?? notStubbed("launcherTokens")),
    refresh: track("refresh", overrides.refresh ?? notStubbed("refresh")),
    assets: track("assets", overrides.assets ?? notStubbed("assets")),
    catalogItems: track("catalogItems", overrides.catalogItems ?? notStubbed("catalogItems")),
    killSession: track("killSession", overrides.killSession ?? notStubbed("killSession")),
  };
  return { layer: Layer.succeed(EpicClient, shape), calls };
};
