import { describe, expect, it } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import { installed, tree, updatedOnLaunch, write, run } from "./harness";

describe("Installer", () => {
  it("reconcile removes orphan installs", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          const calls = h.fake.state.calls;
          // Сначала контейнер, потом его тома и scratch.
          expect(calls.indexOf("remove cg-install-old")).toBeLessThan(
            calls.indexOf("removeVolume cg-i-old-client"),
          );
          // Помощник hold, оставшийся от падения агента посреди старта, держит
          // тома смонтированными: убрать его до томов, иначе 409.
          expect(calls).toContain("remove cg-i-old-hold");
          expect(calls.indexOf("remove cg-i-old-hold")).toBeLessThan(
            calls.indexOf("removeVolume cg-i-old-client"),
          );
          for (const id of ["old", "stale"])
            for (const call of [
              `removeVolume cg-i-${id}-client`,
              `removeVolume cg-i-${id}-apps`,
              `create cg-i-${id}-cleanup`,
            ])
              expect(calls).toContain(call);
          expect(readdirSync(h.fake.state.installScratch).sort()).toEqual([
            "bad name",
            "note.txt",
          ]);
          // Слои клиента установок на SCRATCH_DIR тоже убраны (и того, чей
          // каталог остался только там), постороннее в `.install` — нет.
          expect(calls).toContain("removeVolume cg-i-nvme-client");
          expect(
            readdirSync(join(h.fake.state.scratch, ".install")).sort(),
          ).toEqual(["bad name", "note.txt"]);
          // Слои сессий в SCRATCH_DIR установщик не трогает никогда.
          expect(readdirSync(h.fake.state.scratch).sort()).toEqual([
            ".install",
            "s-live",
          ]);
          expect(calls.filter((call) => call.includes("s-live"))).toEqual([]);
          expect(tree(h.fake.state.lower)).toEqual([
            "common/",
            "common/Kept/",
            "common/Kept/x=1",
          ]);
          expect(h.installer.running()).toEqual([]);
          expect(yield* h.drain).toEqual([]);
        }),
      {
        setup: (fake) => {
          fake.state.existing = [
            {
              name: "cg-install-old",
              labels: { "cg.install": "old" },
              running: true,
            },
          ];
          fake.state.labelledVolumes = [
            { name: "cg-i-old-client", labels: { "cg.install": "old" } },
            { name: "cg-i-old-apps", labels: { "cg.install": "old" } },
          ];
          write(fake.state.installScratch, {
            "old/apps/upper/appmanifest_1.acf": installed(1, "One"),
            "stale/client/upper/x": "x",
            "bad name/x": "x",
            "note.txt": "x",
          });
          write(join(fake.state.scratch, ".install"), {
            "old/client/upper/x": "x",
            "nvme/client/upper/x": "x",
            "bad name/x": "x",
            "note.txt": "x",
          });
          write(fake.state.scratch, { "s-live/client/upper/x": "x" });
          write(fake.state.lower, { "common/Kept/x": "1" });
        },
      },
    ));

  it("games already in the library are updated only on launch", () =>
    run(
      (h) =>
        Effect.sync(() => {
          expect(tree(h.fake.state.lower)).toEqual([
            `appmanifest_10.acf=${updatedOnLaunch(installed(10, "Ten"))}`,
            "common/",
            "common/Ten/",
            "common/Ten/x=1",
          ]);
        }),
      {
        setup: (fake) =>
          write(fake.state.lower, {
            "appmanifest_10.acf": installed(10, "Ten"),
            "common/Ten/x": "1",
          }),
      },
    ));
});
