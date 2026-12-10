import { describe, expect, it } from "bun:test";
import { Effect, Option } from "effect";
import { installReasons } from "../src/Installer";
import { run, install, failed } from "./installer/harness";

describe("Installer", () => {
  it("second install while one runs fails as busy", () =>
    run((h) =>
      Effect.gen(function* () {
        yield* h.installer.install(install);
        yield* h.tick("0 seconds");
        yield* h.installer.install({ ...install, jobId: "j2", appId: 1 });
        // Повтор той же команды — не вторая установка.
        yield* h.installer.install(install);
        yield* h.tick("0 seconds");
        expect(yield* h.drain).toEqual([failed(installReasons.busy, "j2")]);
        expect(
          h.fake.state.created.filter((spec) =>
            spec.name.startsWith("cg-install-"),
          ),
        ).toHaveLength(1);
        expect(h.installer.running()).toEqual(["j1"]);
      }),
    ));

  it("invalid command is rejected without touching Docker", () =>
    run((h) =>
      Effect.gen(function* () {
        const before = h.fake.state.dockerCalls;
        yield* h.installer.install({ ...install, jobId: "../j" });
        yield* h.installer.install({ ...install, jobId: "j3", userId: "u/1" });
        yield* h.installer.install({ ...install, jobId: "j4", appId: 0 });
        yield* h.tick("0 seconds");
        expect(yield* h.drain).toEqual([
          failed(installReasons.invalidCommand, "../j"),
          failed(installReasons.invalidCommand, "j3"),
          failed(installReasons.invalidCommand, "j4"),
        ]);
        expect(h.fake.state.dockerCalls).toBe(before);
        expect(h.installer.running()).toEqual([]);
      }),
    ));

  it("worker-only agent answers installs with a failure and never touches Docker", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.installer.install(install);
          yield* h.installer.cancel("j1");
          yield* h.tick("0 seconds");
          expect(yield* h.drain).toEqual([failed(installReasons.notGamestore)]);
          expect(h.fake.state.dockerCalls).toBe(0);
          expect(h.installer.running()).toEqual([]);
        }),
      { config: { roles: ["worker"], installScratchDir: Option.none() } },
    ));
});
