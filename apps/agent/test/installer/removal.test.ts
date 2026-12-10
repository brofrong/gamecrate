import { describe, expect, it } from "bun:test";
import { chmodSync, existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AgentReport } from "@cg/rpc";
import { Effect, Option } from "effect";
import { deleteReasons } from "../../src/Installer";
import {
  installed,
  rootRm,
  type Fake,
  tree,
  write,
  type Harness,
  run,
  install,
} from "./harness";

/**
 * Ждёт `count` отчётов (кроме `InstallStage`) по реальному времени: удаление
 * игры чистит корзину асинхронным `fs.rm`, TestClock его не продвигает.
 */
const awaitReports = (h: Harness, count: number) =>
  Effect.gen(function* () {
    const out: Array<AgentReport> = [];
    for (let i = 0; i < 400 && out.length < count; i++) {
      out.push(...(yield* h.drain));
      if (out.length < count) yield* Effect.promise(() => Bun.sleep(5));
    }
    return out;
  });

/** Ждёт условие по реальному времени (как `awaitReports`). */
const awaitCondition = (condition: () => boolean) =>
  Effect.gen(function* () {
    for (let i = 0; i < 400 && !condition(); i++)
      yield* Effect.promise(() => Bun.sleep(5));
  });

/** Игра в библиотеке фейка: манифест, `common/Balatro`, `shadercache/2379780`. */
const balatroInLibrary = (fake: Fake) =>
  write(fake.state.lower, {
    "appmanifest_2379780.acf": installed(2379780, "Balatro", {
      name: "Balatro",
      SizeOnDisk: "67108864",
    }),
    "common/Balatro/Balatro.exe": "game",
    "common/Balatro/data/save.dat": "data",
    "shadercache/2379780/cache.bin": "cache",
    "appmanifest_1493710.acf": installed(1493710, "Proton - Experimental"),
    "common/Proton - Experimental/proton": "proton",
  });

const trashOf = (fake: Fake) => join(fake.state.library, ".trash");

describe("Installer DeleteGame", () => {
  it("DeleteGame removes manifest and files, reports GameDeleted", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.installer.deleteGame(2379780);
          expect(yield* awaitReports(h, 1)).toEqual([
            { _tag: "GameDeleted", appId: 2379780 },
          ]);
          // Чужие игры не тронуты, корзина пуста; помощник от root не нужен.
          expect(tree(h.fake.state.lower)).toEqual([
            "appmanifest_1493710.acf=" +
              installed(1493710, "Proton - Experimental"),
            "common/",
            "common/Proton - Experimental/",
            "common/Proton - Experimental/proton=proton",
            "shadercache/",
          ]);
          expect(readdirSync(trashOf(h.fake))).toEqual([]);
          expect(
            h.fake.state.created.filter(
              (spec) => spec.labels["cg.helper"] === "delete-game",
            ),
          ).toEqual([]);
        }),
      { setup: balatroInLibrary },
    ));

  it.skipIf(process.getuid?.() === 0)(
    "files uid 1000 cannot remove go to a root helper",
    () =>
      run(
        (h) =>
          Effect.gen(function* () {
            yield* h.installer.deleteGame(2379780);
            expect(yield* awaitReports(h, 1)).toEqual([
              { _tag: "GameDeleted", appId: 2379780 },
            ]);
            const trash = trashOf(h.fake);
            const helpers = h.fake.state.created.filter(
              (spec) => spec.labels["cg.helper"] === "delete-game",
            );
            expect(helpers).toHaveLength(1);
            const [helper] = helpers;
            expect(helper?.user).toBe("0");
            expect(helper?.binds).toEqual([`${trash}:${trash}`]);
            expect(helper?.network).toBe("none");
            // Только то, что агент не смог удалить сам, — внутри корзины.
            const [rm, flag, ...paths] = helper?.entrypoint ?? [];
            expect([rm, flag]).toEqual(["rm", "-rf"]);
            expect(paths.length).toBeGreaterThan(0);
            for (const path of paths) expect(dirname(path)).toBe(trash);
            expect(readdirSync(trash)).toEqual([]);
            expect(existsSync(join(h.fake.state.lower, "common/Balatro"))).toBe(
              false,
            );
          }),
        {
          setup: (fake) => {
            balatroInLibrary(fake);
            // Каталог, из которого uid 1000 не может удалять (как `work/work` от root).
            const locked = join(fake.state.lower, "common/Balatro/locked");
            write(locked, { "file.bin": "x" });
            chmodSync(locked, 0o555);
          },
        },
      ),
  );

  it.skipIf(process.getuid?.() === 0)(
    "trash that cannot be emptied after the move still reports GameDeleted",
    () =>
      run(
        (h) =>
          Effect.gen(function* () {
            yield* h.installer.deleteGame(2379780);
            expect(yield* awaitReports(h, 1)).toEqual([
              { _tag: "GameDeleted", appId: 2379780 },
            ]);
            // Игры в библиотеке нет; корзина осталась до следующей очистки.
            expect(
              existsSync(join(h.fake.state.lower, "appmanifest_2379780.acf")),
            ).toBe(false);
            expect(existsSync(join(h.fake.state.lower, "common/Balatro"))).toBe(
              false,
            );
            expect(readdirSync(trashOf(h.fake)).length).toBeGreaterThan(0);
            expect(
              h.fake.state.created.filter(
                (spec) => spec.labels["cg.helper"] === "delete-game",
              ),
            ).toHaveLength(1);
            // Следующее удаление не валится из-за застрявшей корзины.
            yield* h.installer.deleteGame(1493710);
            expect(yield* awaitReports(h, 1)).toEqual([
              { _tag: "GameDeleted", appId: 1493710 },
            ]);
            // Корзину дочистит следующий запуск (помощник уже исправен).
            h.fake.state.deleteHelperExit = 0;
            rootRm(trashOf(h.fake));
          }),
        {
          setup: (fake) => {
            balatroInLibrary(fake);
            const locked = join(fake.state.lower, "common/Balatro/locked");
            write(locked, { "file.bin": "x" });
            chmodSync(locked, 0o555);
            fake.state.deleteHelperExit = 1;
          },
        },
      ),
  );

  it.skipIf(process.getuid?.() === 0)(
    "a defect while emptying the trash after the move still reports GameDeleted (manifest already gone from Steam)",
    () =>
      run(
        (h) =>
          Effect.gen(function* () {
            yield* h.installer.deleteGame(2379780);
            // Манифест и каталоги уже перенесены в корзину — Steam игру не
            // видит, итог GameDeleted, несмотря на баг в очистке корзины.
            expect(yield* awaitReports(h, 1)).toEqual([
              { _tag: "GameDeleted", appId: 2379780 },
            ]);
            expect(
              existsSync(join(h.fake.state.lower, "appmanifest_2379780.acf")),
            ).toBe(false);
            expect(existsSync(join(h.fake.state.lower, "common/Balatro"))).toBe(
              false,
            );
            // Другое удаление после дефекта не висит и не ломается.
            h.fake.state.deleteHelperDefect = false;
            h.fake.state.deleteHelperExit = 0;
            yield* h.installer.deleteGame(1493710);
            expect(yield* awaitReports(h, 1)).toEqual([
              { _tag: "GameDeleted", appId: 1493710 },
            ]);
          }),
        {
          setup: (fake) => {
            balatroInLibrary(fake);
            const locked = join(fake.state.lower, "common/Balatro/locked");
            write(locked, { "file.bin": "x" });
            chmodSync(locked, 0o555);
            fake.state.deleteHelperDefect = true;
          },
        },
      ),
  );

  it.skipIf(process.getuid?.() === 0)(
    "dir rename failure after the manifest moved restores it and reports GameDeleteFailed",
    () =>
      run(
        (h) =>
          Effect.gen(function* () {
            const common = join(h.fake.state.lower, "common");
            yield* h.installer.deleteGame(2379780).pipe(
              Effect.andThen(awaitReports(h, 1)),
              Effect.tap((reports) =>
                Effect.sync(() => {
                  expect(reports).toHaveLength(1);
                  const [report] = reports;
                  expect(report?._tag).toBe("GameDeleteFailed");
                  if (report?._tag === "GameDeleteFailed") {
                    expect(report.appId).toBe(2379780);
                    expect(report.reason).toContain("EACCES");
                  }
                }),
              ),
              Effect.ensuring(Effect.sync(() => chmodSync(common, 0o755))),
            );
            // Игра на месте: манифест возвращён, каталоги не тронуты.
            expect(
              existsSync(join(h.fake.state.lower, "appmanifest_2379780.acf")),
            ).toBe(true);
            expect(
              existsSync(
                join(h.fake.state.lower, "common/Balatro/Balatro.exe"),
              ),
            ).toBe(true);
            expect(
              existsSync(join(h.fake.state.lower, "shadercache/2379780")),
            ).toBe(true);
            expect(readdirSync(trashOf(h.fake))).toEqual([]);
          }),
        {
          setup: (fake) => {
            balatroInLibrary(fake);
            // Из `common` нельзя переносить: `rename` каталога игры — EACCES.
            chmodSync(join(fake.state.lower, "common"), 0o555);
          },
        },
      ),
  );

  it("DeleteGame for a missing manifest reports GameDeleted", () =>
    run((h) =>
      Effect.gen(function* () {
        const before = h.fake.state.dockerCalls;
        yield* h.installer.deleteGame(2379780);
        expect(yield* awaitReports(h, 1)).toEqual([
          { _tag: "GameDeleted", appId: 2379780 },
        ]);
        expect(h.fake.state.dockerCalls).toBe(before);
      }),
    ));

  it("DeleteGame during the same app's install reports GameDeleteFailed", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.installer.install(install);
          yield* h.tick("0 seconds");
          expect(h.installer.running()).toEqual(["j1"]);
          yield* h.installer.deleteGame(736260);
          expect(yield* awaitReports(h, 1)).toEqual([
            {
              _tag: "GameDeleteFailed",
              appId: 736260,
              reason: "Игра сейчас устанавливается",
            },
          ]);
          expect(
            existsSync(join(h.fake.state.lower, "appmanifest_736260.acf")),
          ).toBe(true);
          // Другую игру удалить можно и во время установки.
          yield* h.installer.deleteGame(2379780);
          expect(yield* awaitReports(h, 1)).toEqual([
            { _tag: "GameDeleted", appId: 2379780 },
          ]);
          expect(h.installer.running()).toEqual(["j1"]);
        }),
      {
        setup: (fake) => {
          balatroInLibrary(fake);
          write(fake.state.lower, {
            "appmanifest_736260.acf": installed(736260, "Baba Is You"),
          });
        },
      },
    ));

  it("DeleteGame while a live cg.app container (e.g. a game session) exists reports GameDeleteFailed", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.installer.deleteGame(2379780);
          expect(yield* awaitReports(h, 1)).toEqual([
            {
              _tag: "GameDeleteFailed",
              appId: 2379780,
              reason: "Игра запущена",
            },
          ]);
          // Игра на месте: до переноса в корзину дело не дошло.
          expect(
            existsSync(join(h.fake.state.lower, "appmanifest_2379780.acf")),
          ).toBe(true);
          expect(existsSync(join(h.fake.state.lower, "common/Balatro"))).toBe(
            true,
          );
          // Другую игру (не из cg.app меток) удалить можно.
          yield* h.installer.deleteGame(1493710);
          expect(yield* awaitReports(h, 1)).toEqual([
            { _tag: "GameDeleted", appId: 1493710 },
          ]);
        }),
      {
        setup: (fake) => {
          balatroInLibrary(fake);
          fake.state.appContainers = [
            {
              name: "cg-session-s1",
              labels: { "cg.app": "2379780" },
              running: true,
            },
          ];
        },
      },
    ));

  it("DeleteGame while the prefix template is building reports GameDeleteFailed", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.installer.deleteGame(2379780);
          expect(yield* awaitReports(h, 1)).toEqual([
            {
              _tag: "GameDeleteFailed",
              appId: 2379780,
              reason: deleteReasons.templateBuilding,
            },
          ]);
          // Игра на месте: до переноса в корзину дело не дошло.
          expect(
            existsSync(join(h.fake.state.lower, "appmanifest_2379780.acf")),
          ).toBe(true);
          expect(existsSync(join(h.fake.state.lower, "common/Balatro"))).toBe(
            true,
          );
          // Другую игру (её шаблон не собирается) удалить можно.
          yield* h.installer.deleteGame(1493710);
          expect(yield* awaitReports(h, 1)).toEqual([
            { _tag: "GameDeleted", appId: 1493710 },
          ]);
        }),
      {
        setup: balatroInLibrary,
        templateBuilding: (appId) => appId === 2379780,
      },
    ));

  it("DeleteGame removes the prefix template directory (compatdata/<appId>) and clears it from the trash", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.installer.deleteGame(2379780);
          expect(yield* awaitReports(h, 1)).toEqual([
            { _tag: "GameDeleted", appId: 2379780 },
          ]);
          expect(
            existsSync(join(h.fake.state.lower, "compatdata/2379780")),
          ).toBe(false);
          // Шаблон другой игры не тронут.
          expect(
            existsSync(join(h.fake.state.lower, "compatdata/1493710")),
          ).toBe(true);
          // Корзина очищена — шаблон не остаётся там навсегда.
          expect(readdirSync(trashOf(h.fake))).toEqual([]);
        }),
      {
        setup: (fake) => {
          balatroInLibrary(fake);
          write(fake.state.lower, {
            "compatdata/2379780/pfx/user.reg": "x",
            "compatdata/1493710/pfx/user.reg": "x",
          });
        },
      },
    ));

  it("duplicate DeleteGame for the same app while a removal is in flight is dropped", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          // Обе команды уходят подряд — вторая видит appId уже «в работе».
          yield* h.installer.deleteGame(2379780);
          yield* h.installer.deleteGame(2379780);
          expect(yield* awaitReports(h, 1)).toEqual([
            { _tag: "GameDeleted", appId: 2379780 },
          ]);
          // Удаление завершилось, appId освободился — повтор снова запускает его
          // (отличается от команды, пришедшей, пока первая ещё шла).
          yield* h.installer.deleteGame(2379780);
          expect(yield* awaitReports(h, 1)).toEqual([
            { _tag: "GameDeleted", appId: 2379780 },
          ]);
        }),
      { setup: balatroInLibrary },
    ));

  it("invalid appId reports GameDeleteFailed without touching the library", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.installer.deleteGame(0);
          yield* h.installer.deleteGame(1.5);
          expect(yield* awaitReports(h, 2)).toEqual([
            {
              _tag: "GameDeleteFailed",
              appId: 0,
              reason: "Некорректная команда удаления",
            },
            {
              _tag: "GameDeleteFailed",
              appId: 1.5,
              reason: "Некорректная команда удаления",
            },
          ]);
        }),
      { setup: balatroInLibrary },
    ));

  it("startup empties .trash", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          const trash = trashOf(h.fake);
          yield* awaitCondition(() => readdirSync(trash).length === 0);
          expect(readdirSync(trash)).toEqual([]);
          // Библиотека не тронута, отчётов нет.
          expect(
            existsSync(join(h.fake.state.lower, "appmanifest_2379780.acf")),
          ).toBe(true);
          expect(yield* h.drain).toEqual([]);
        }),
      {
        setup: (fake) => {
          balatroInLibrary(fake);
          write(trashOf(fake), {
            "2379780-1/Balatro.exe": "game",
            "2379780-1-1": "manifest",
          });
        },
      },
    ));

  it("worker-only agent answers DeleteGame with a failure", () =>
    run(
      (h) =>
        Effect.gen(function* () {
          yield* h.installer.deleteGame(2379780);
          expect(yield* awaitReports(h, 1)).toEqual([
            {
              _tag: "GameDeleteFailed",
              appId: 2379780,
              reason: "Нет роли gamestore",
            },
          ]);
          expect(h.fake.state.dockerCalls).toBe(0);
          expect(
            existsSync(join(h.fake.state.lower, "appmanifest_2379780.acf")),
          ).toBe(true);
        }),
      {
        setup: balatroInLibrary,
        config: { roles: ["worker"], installScratchDir: Option.none() },
      },
    ));
});
