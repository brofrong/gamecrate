// Команды оркестратора по хранилищу: удаление версии и сверка с базой. Хранилище —
// временный каталог, команды записи — синхронный фейк (`syncShare`).
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentReport } from "@cg/rpc";
import {
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Queue,
  References,
  Scope,
} from "effect";
import { AgentConfig } from "../src/config";
import {
  SHARED_MARKER,
  ShareCommand,
  type ShareCommandShape,
} from "../src/SharedLibrary";
import {
  SharedLibraryOps,
  type SharedLibraryOpsShape,
} from "../src/SharedLibraryOps";
import { testConfig } from "./fakes";
import { syncShare, tree, write } from "./installer/harness";

let root: string;
let shared: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cg-shared-ops-"));
  shared = join(root, "shared");
  mkdirSync(shared);
  write(shared, { [SHARED_MARKER]: "" });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** Записывает команды хранилища (`run`) и пропускает их в `inner`. */
const recording = (inner: ShareCommandShape = syncShare) => {
  const commands: Array<ReadonlyArray<string>> = [];
  const share: ShareCommandShape = {
    ...inner,
    run: (argv) =>
      Effect.suspend(() => {
        commands.push(argv);
        return inner.run(argv);
      }),
  };
  return { share, commands };
};

const using = <A, E>(
  body: (ops: SharedLibraryOpsShape) => Effect.Effect<A, E>,
  options: {
    readonly share?: ShareCommandShape;
    readonly dir?: Option.Option<string>;
  } = {},
) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(SharedLibraryOps.layer);
    return yield* body(Context.get(context, SharedLibraryOps));
  }).pipe(
    Effect.scoped,
    Effect.provideService(
      AgentConfig,
      testConfig({ sharedLibraryDir: options.dir ?? Option.some(shared) }),
    ),
    Effect.provideService(ShareCommand, options.share ?? syncShare),
    Effect.provideService(References.MinimumLogLevel, "None"),
    Effect.runPromise,
  );

const nextReport = (ops: SharedLibraryOpsShape) => Queue.take(ops.reports);

describe("SharedLibraryOps.deleteVersion", () => {
  it("deleteVersion moves to trash and reports deleted", async () => {
    write(shared, {
      "games/736260/12345/steamapps/appmanifest_736260.acf": "m",
      "games/736260/12345/prefix/compatdata/736260/pfx": "p",
      "games/736260/999/steamapps/appmanifest_736260.acf": "other",
    });
    const { share, commands } = recording();
    const report = await using(
      (ops) =>
        ops
          .deleteVersion("v1", "games/736260/12345")
          .pipe(Effect.andThen(nextReport(ops))),
      { share },
    );
    expect(report).toEqual({ _tag: "SharedVersionDeleted", versionId: "v1" });
    expect(commands).toContainEqual([
      "mv",
      "-T",
      join(shared, "games/736260/12345"),
      join(shared, "trash/v1"),
    ]);
    expect(commands.at(-1)).toEqual([
      "rm",
      "-rf",
      "--",
      join(shared, "trash/v1"),
    ]);
    // Соседняя версия и маркер на месте, корзина пуста.
    expect(tree(shared)).toEqual([
      ".cg-library=",
      "games/",
      "games/736260/",
      "games/736260/999/",
      "games/736260/999/steamapps/",
      "games/736260/999/steamapps/appmanifest_736260.acf=other",
      "trash/",
    ]);
  });

  it("deleteVersion reports deleted when the version is already gone", async () => {
    const { share, commands } = recording();
    const report = await using(
      (ops) =>
        ops
          .deleteVersion("v1", "games/736260/12345")
          .pipe(Effect.andThen(nextReport(ops))),
      { share },
    );
    expect(report).toEqual({ _tag: "SharedVersionDeleted", versionId: "v1" });
    expect(commands.some((argv) => argv[0] === "mv")).toBe(false);
  });

  it("deleteVersion reports failure when path is invalid", async () => {
    write(shared, { "games/736260/12345/steamapps/a": "a" });
    const { share, commands } = recording();
    const reports = await using(
      (ops) =>
        Effect.gen(function* () {
          const out: Array<AgentReport> = [];
          for (const path of [
            "../outside",
            "games",
            "games/736260",
            "staging/j1",
            "games/736260/12345/steamapps",
            "games/736260/.",
            "games/736260/..",
            "games/736260/1 2",
          ]) {
            yield* ops.deleteVersion("v1", path);
            out.push(yield* nextReport(ops));
          }
          return out;
        }),
      { share },
    );
    for (const report of reports) {
      expect(report._tag).toBe("SharedVersionDeleteFailed");
      expect(report).toMatchObject({ versionId: "v1" });
      expect(
        (report as { readonly reason: string }).reason.length,
      ).toBeGreaterThan(0);
    }
    expect(commands).toEqual([]);
    expect(existsSync(join(shared, "games/736260/12345/steamapps/a"))).toBe(
      true,
    );
  });

  it("deleteVersion reports failure with a reason when mv fails", async () => {
    write(shared, { "games/736260/12345/steamapps/a": "a" });
    const share: ShareCommandShape = {
      ...syncShare,
      run: (argv) =>
        argv[0] === "mv"
          ? syncShare.run([
              "sh",
              "-c",
              "echo 'mv: Stale file handle' >&2; false",
            ])
          : syncShare.run(argv),
    };
    const report = await using(
      (ops) =>
        ops
          .deleteVersion("v1", "games/736260/12345")
          .pipe(Effect.andThen(nextReport(ops))),
      { share },
    );
    expect(report._tag).toBe("SharedVersionDeleteFailed");
    expect((report as { readonly reason: string }).reason).toContain(
      "Stale file handle",
    );
    expect(existsSync(join(shared, "games/736260/12345/steamapps/a"))).toBe(
      true,
    );
  });

  it("deleteVersion reports deleted when only emptying the trash fails", async () => {
    // Версии в `games/` уже нет: `Failed` вернул бы её строку в выдачу сессиям.
    write(shared, { "games/736260/12345/steamapps/a": "a" });
    const share: ShareCommandShape = {
      ...syncShare,
      // Падает только очистка после переноса, не уборка остатка перед ним.
      run: (argv) =>
        argv[0] === "rm" &&
        argv.at(-1) === join(shared, "trash/v1") &&
        !existsSync(join(shared, "games/736260/12345"))
          ? syncShare.run(["false"])
          : syncShare.run(argv),
    };
    const report = await using(
      (ops) =>
        ops
          .deleteVersion("v1", "games/736260/12345")
          .pipe(Effect.andThen(nextReport(ops))),
      { share },
    );
    expect(report).toEqual({ _tag: "SharedVersionDeleted", versionId: "v1" });
    expect(existsSync(join(shared, "games/736260/12345"))).toBe(false);
  });

  it("deleteVersion fails when the storage is not mounted", async () => {
    rmSync(join(shared, SHARED_MARKER));
    const report = await using((ops) =>
      ops
        .deleteVersion("v1", "games/736260/12345")
        .pipe(Effect.andThen(nextReport(ops))),
    );
    expect(report._tag).toBe("SharedVersionDeleteFailed");
  });

  it("a re-sent delete while the first is running does not start a second", async () => {
    write(shared, { "games/736260/12345/steamapps/a": "a" });
    const gate = Effect.runSync(Deferred.make<void>());
    const { share, commands } = recording({
      ...syncShare,
      run: (argv) =>
        argv[0] === "mv"
          ? Deferred.await(gate).pipe(Effect.andThen(syncShare.run(argv)))
          : syncShare.run(argv),
    });
    const result = await using(
      (ops) =>
        Effect.gen(function* () {
          yield* ops.deleteVersion("v1", "games/736260/12345");
          yield* Effect.sleep("10 millis");
          yield* ops.deleteVersion("v1", "games/736260/12345");
          yield* Deferred.succeed(gate, undefined);
          const first = yield* nextReport(ops);
          // Второго итога нет: повтор не запускал удаление.
          yield* Effect.sleep("50 millis");
          const rest = yield* Queue.clear(ops.reports);
          return {
            first,
            rest,
            moves: commands.filter((argv) => argv[0] === "mv").length,
          };
        }),
      { share },
    );
    expect(result.first).toEqual({
      _tag: "SharedVersionDeleted",
      versionId: "v1",
    });
    expect(result.rest).toEqual([]);
    expect(result.moves).toBe(1);
  });

  it("without SHARED_LIBRARY_DIR a delete is only logged", async () => {
    const reports = await using(
      (ops) =>
        ops
          .deleteVersion("v1", "games/736260/12345")
          .pipe(
            Effect.andThen(Effect.sleep("20 millis")),
            Effect.andThen(Queue.clear(ops.reports)),
          ),
      { dir: Option.none() },
    );
    expect(reports).toEqual([]);
  });
});

describe("SharedLibraryOps.sweep", () => {
  const keep = {
    keepVersions: ["games/736260/12345", "games/42/7"],
    keepRuntimes: ["runtimes/1628350/20", "runtimes/1391110/3"],
    keepStaging: [] as Array<string>,
  };

  it("sweep trashes unknown dirs and reports missing known", async () => {
    write(shared, {
      "games/736260/12345/steamapps/a": "known",
      "games/736260/111/steamapps/a": "unknown build",
      "games/555/1/steamapps/a": "unknown game",
      "runtimes/1628350/20/steamapps/r": "known runtime",
      "runtimes/1628350/19/steamapps/r": "old runtime",
      "trash/v9/steamapps/a": "leftover",
      "trash/sweep-old/games/1/1/a": "leftover",
      "staging/j7/version/a": "dead job",
    });
    const report = await using((ops) =>
      ops.sweep(keep).pipe(Effect.andThen(nextReport(ops))),
    );
    expect(report).toEqual({
      _tag: "SharedLibrarySwept",
      missing: ["games/42/7", "runtimes/1391110/3"],
    });
    expect(tree(shared)).toEqual([
      ".cg-library=",
      "games/",
      "games/555/",
      "games/736260/",
      "games/736260/12345/",
      "games/736260/12345/steamapps/",
      "games/736260/12345/steamapps/a=known",
      "runtimes/",
      "runtimes/1628350/",
      "runtimes/1628350/20/",
      "runtimes/1628350/20/steamapps/",
      "runtimes/1628350/20/steamapps/r=known runtime",
      "staging/",
      "trash/",
    ]);
  });

  it("sweep keeps staging of running jobs", async () => {
    write(shared, {
      "games/9/9/steamapps/a": "unknown",
      "staging/j1/version/steamapps/a": "copying",
      "staging/j2/version/steamapps/a": "dead",
    });
    const report = await using((ops) =>
      ops
        .sweep({ ...keep, keepStaging: ["j1"] })
        .pipe(Effect.andThen(nextReport(ops))),
    );
    expect(report._tag).toBe("SharedLibrarySwept");
    expect(tree(shared)).toEqual([
      ".cg-library=",
      "games/",
      "games/9/",
      "staging/",
      "staging/j1/",
      "staging/j1/version/",
      "staging/j1/version/steamapps/",
      "staging/j1/version/steamapps/a=copying",
      "trash/",
    ]);
  });

  it("sweep removes dead staging when no version moves", async () => {
    write(shared, {
      "staging/j1/version/steamapps/a": "copying",
      "staging/j2/version/steamapps/a": "dead",
    });
    const report = await using((ops) =>
      ops
        .sweep({ keepVersions: [], keepRuntimes: [], keepStaging: ["j1"] })
        .pipe(Effect.andThen(nextReport(ops))),
    );
    expect(report).toEqual({ _tag: "SharedLibrarySwept", missing: [] });
    expect(existsSync(join(shared, "staging/j2"))).toBe(false);
    expect(tree(shared)).toEqual([
      ".cg-library=",
      "staging/",
      "staging/j1/",
      "staging/j1/version/",
      "staging/j1/version/steamapps/",
      "staging/j1/version/steamapps/a=copying",
      "trash/",
    ]);
  });

  /** `rm` в корзине ждёт `gate`; `started` — что он уже начался. */
  const gatedTrash = () => {
    const started = Effect.runSync(Deferred.make<void>());
    const gate = Effect.runSync(Deferred.make<void>());
    const state = { interrupted: false, completed: false };
    const share: ShareCommandShape = {
      ...syncShare,
      run: (argv) =>
        argv[0] === "rm"
          ? Deferred.succeed(started, undefined).pipe(
              Effect.andThen(Deferred.await(gate)),
              Effect.andThen(syncShare.run(argv)),
              Effect.andThen(
                Effect.sync(() => {
                  state.completed = true;
                }),
              ),
              Effect.onInterrupt(() =>
                Effect.sync(() => {
                  state.interrupted = true;
                }),
              ),
            )
          : syncShare.run(argv),
    };
    return { started, gate, state, share };
  };

  it("sweep replies before emptying trash", async () => {
    write(shared, {
      "games/555/1/steamapps/a": "unknown",
      "trash/v9/steamapps/a": "leftover",
    });
    const { started, gate, share } = gatedTrash();
    const result = await using(
      (ops) =>
        Effect.gen(function* () {
          const fiber = yield* Effect.forkChild(ops.sweep(keep));
          yield* Deferred.await(started);
          // `rm` стоит на `gate`: ответ уже должен лежать в очереди.
          const early = yield* Queue.poll(ops.reports);
          const trashWhileBlocked = existsSync(join(shared, "trash/v9"));
          yield* Deferred.succeed(gate, undefined);
          yield* Fiber.join(fiber);
          return { early, trashWhileBlocked };
        }),
      { share },
    );
    expect(result.early).toEqual(
      Option.some({
        _tag: "SharedLibrarySwept",
        missing: [
          "games/736260/12345",
          "games/42/7",
          "runtimes/1628350/20",
          "runtimes/1391110/3",
        ],
      }),
    );
    expect(result.trashWhileBlocked).toBe(true);
    expect(tree(shared)).toEqual([
      ".cg-library=",
      "games/",
      "games/555/",
      "trash/",
    ]);
  });

  it("closing the link scope interrupts emptying the trash", async () => {
    write(shared, { "trash/v9/steamapps/a": "leftover" });
    const { started, gate, state, share } = gatedTrash();
    const report = await using(
      (ops) =>
        Effect.gen(function* () {
          const link = yield* Scope.make();
          yield* Effect.forkIn(ops.sweep(keep), link);
          const report = yield* Queue.take(ops.reports);
          yield* Deferred.await(started);
          yield* Scope.close(link, Exit.void);
          yield* Deferred.succeed(gate, undefined);
          // Живой `rm` после открытия `gate` успел бы выполниться за это время.
          yield* Effect.sleep("20 millis");
          return report;
        }),
      { share },
    );
    expect(report._tag).toBe("SharedLibrarySwept");
    expect(state.interrupted).toBe(true);
    expect(state.completed).toBe(false);
    expect(existsSync(join(shared, "trash/v9/steamapps/a"))).toBe(true);
  });

  it("sweep skips an entry it cannot move and still replies", async () => {
    write(shared, {
      "games/1/1/steamapps/a": "stuck",
      "games/2/1/steamapps/a": "movable",
    });
    const share: ShareCommandShape = {
      ...syncShare,
      run: (argv) =>
        argv[0] === "mv" && argv[2] === join(shared, "games/1/1")
          ? syncShare.run(["false"])
          : syncShare.run(argv),
    };
    const report = await using(
      (ops) =>
        ops
          .sweep({ keepVersions: [], keepRuntimes: [], keepStaging: [] })
          .pipe(Effect.andThen(nextReport(ops))),
      { share },
    );
    expect(report).toEqual({ _tag: "SharedLibrarySwept", missing: [] });
    expect(existsSync(join(shared, "games/1/1/steamapps/a"))).toBe(true);
    expect(existsSync(join(shared, "games/2/1"))).toBe(false);
  });

  it("sweep replies with nothing missing on an unexpected failure", async () => {
    write(shared, { "games/1/1/steamapps/a": "a" });
    const share: ShareCommandShape = {
      ...syncShare,
      list: () => Effect.die(new Error("boom")),
    };
    const report = await using(
      (ops) => ops.sweep(keep).pipe(Effect.andThen(nextReport(ops))),
      { share },
    );
    expect(report).toEqual({ _tag: "SharedLibrarySwept", missing: [] });
  });

  it("sweep of an unmounted storage touches nothing and reports nothing missing", async () => {
    rmSync(join(shared, SHARED_MARKER));
    write(shared, { "games/1/1/steamapps/a": "a" });
    const { share, commands } = recording();
    const report = await using(
      (ops) => ops.sweep(keep).pipe(Effect.andThen(nextReport(ops))),
      { share },
    );
    expect(report).toEqual({ _tag: "SharedLibrarySwept", missing: [] });
    expect(commands).toEqual([]);
    expect(existsSync(join(shared, "games/1/1/steamapps/a"))).toBe(true);
  });

  it("sweep without SHARED_LIBRARY_DIR still replies", async () => {
    write(shared, { "games/1/1/steamapps/a": "a" });
    const { share, commands } = recording();
    const report = await using(
      (ops) => ops.sweep(keep).pipe(Effect.andThen(nextReport(ops))),
      { share, dir: Option.none() },
    );
    expect(report).toEqual({ _tag: "SharedLibrarySwept", missing: [] });
    expect(commands).toEqual([]);
    expect(existsSync(join(shared, "games/1/1/steamapps/a"))).toBe(true);
  });

  describe("path validation", () => {
    it("deleteVersion accepts dotted EGS version paths like games/x/1.0.2", async () => {
      write(shared, { "games/1800000777/1.0.2/steamapps/a": "egs" });
      const { share, commands } = recording();
      const report = await using(
        (ops) =>
          ops
            .deleteVersion("v-egs", "games/1800000777/1.0.2")
            .pipe(Effect.andThen(nextReport(ops))),
        { share },
      );
      expect(report).toEqual({
        _tag: "SharedVersionDeleted",
        versionId: "v-egs",
      });
      expect(commands.some((argv) => argv[0] === "mv")).toBe(true);
    });

    it("deleteVersion rejects . and .. parts in paths", async () => {
      write(shared, { "games/736260/12345/steamapps/a": "a" });
      const { share, commands } = recording();
      const reports = await using(
        (ops) =>
          Effect.gen(function* () {
            const out: Array<AgentReport> = [];
            for (const path of ["games/736260/.", "games/736260/.."]) {
              yield* ops.deleteVersion("v1", path);
              out.push(yield* nextReport(ops));
            }
            return out;
          }),
        { share },
      );
      for (const report of reports) {
        expect(report._tag).toBe("SharedVersionDeleteFailed");
        expect(
          (report as { readonly reason: string }).reason.length,
        ).toBeGreaterThan(0);
      }
      expect(commands).toEqual([]);
    });
  });
});
