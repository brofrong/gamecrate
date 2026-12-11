import { describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Option } from "effect";
import { installReasons } from "../../src/installer/common";
import {
  type PublishItem,
  publishRuntime,
  publishVersion,
} from "../../src/installer/publish";
import {
  SHARED_MARKER,
  ShareCommand,
  type ShareCommandShape,
} from "../../src/SharedLibrary";
import { testConfig } from "../fakes";
import { syncShare, tree, write } from "./harness";

const MANIFEST = "manifest-736260";

const setup = () => {
  const root = mkdtempSync(join(tmpdir(), "cg-publish-"));
  const local = join(root, "local");
  const shared = join(root, "shared");
  mkdirSync(shared);
  writeFileSync(join(shared, SHARED_MARKER), "");
  write(local, {
    "steamapps/appmanifest_736260.acf": MANIFEST,
    "steamapps/common/Baba Is You/Chowdren": "game",
    "steamapps/common/Baba Is You/Data/levels.ld": "levels",
    "steamapps/compatdata/736260/cg-template": "build-1\n",
    "steamapps/appmanifest_1628350.acf": "manifest-runtime",
    "steamapps/common/SteamLinuxRuntime_sniper/run": "runtime",
  });
  const config = testConfig({ sharedLibraryDir: Option.some(shared) });
  return { root, local, shared, config };
};

type Setup = ReturnType<typeof setup>;

const gameItems = (local: string): ReadonlyArray<PublishItem> => [
  {
    from: join(local, "steamapps/appmanifest_736260.acf"),
    to: "steamapps/appmanifest_736260.acf",
  },
  {
    from: join(local, "steamapps/common/Baba Is You"),
    to: "steamapps/common/Baba Is You",
  },
  {
    from: join(local, "steamapps/compatdata/736260"),
    to: "prefix/compatdata/736260",
  },
];

const GAME_BYTES = MANIFEST.length + "game".length + "levels".length + 8;

/** Записывает команды хранилища и состояние цели в момент `mv`. */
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
  s: Setup,
  share: ShareCommandShape,
  effect: Effect.Effect<A, E>,
) =>
  Effect.runPromise(
    effect.pipe(
      Effect.provideService(ShareCommand, share),
      Effect.ensuring(
        Effect.sync(() => rmSync(s.root, { recursive: true, force: true })),
      ),
    ),
  );

describe("publish", () => {
  it("publishes version atomically into games dir", () => {
    const s = setup();
    const target = join(s.shared, "games/736260/12345");
    let targetBeforeMove: boolean | undefined;
    const { share, commands } = recording({
      ...syncShare,
      run: (argv) =>
        Effect.suspend(() => {
          if (argv[0] === "mv") targetBeforeMove = existsSync(target);
          return syncShare.run(argv);
        }),
    });
    return using(
      s,
      share,
      Effect.gen(function* () {
        const result = yield* publishVersion({
          config: s.config,
          jobId: "j1",
          appId: 736260,
          buildId: "12345",
          items: gameItems(s.local),
          prefixProton: "build-1",
        });
        expect(result).toEqual({
          path: "games/736260/12345",
          sizeBytes: GAME_BYTES,
          prefix: { path: "games/736260/12345/prefix", protonBuild: "build-1" },
        });
        expect(tree(target)).toEqual([
          "prefix/",
          "prefix/compatdata/",
          "prefix/compatdata/736260/",
          "prefix/compatdata/736260/cg-template=build-1\n",
          "steamapps/",
          `steamapps/appmanifest_736260.acf=${MANIFEST}`,
          "steamapps/common/",
          "steamapps/common/Baba Is You/",
          "steamapps/common/Baba Is You/Chowdren=game",
          "steamapps/common/Baba Is You/Data/",
          "steamapps/common/Baba Is You/Data/levels.ld=levels",
        ]);
        // Версия появляется одним `mv -T` готовой подготовки, а подготовка убрана.
        expect(targetBeforeMove).toBe(false);
        expect(commands.find((argv) => argv[0] === "mv")).toEqual([
          "mv",
          "-T",
          join(s.shared, "staging/j1/version"),
          target,
        ]);
        expect(existsSync(join(s.shared, "staging/j1"))).toBe(false);
        // Исходники на месте: локальные копии удаляет установщик.
        expect(existsSync(join(s.local, "steamapps/common/Baba Is You"))).toBe(
          true,
        );
      }),
    );
  });

  it("publishes runtime into runtimes dir", () => {
    const s = setup();
    return using(
      s,
      syncShare,
      Effect.gen(function* () {
        const result = yield* publishRuntime({
          config: s.config,
          jobId: "j1",
          appId: 1628350,
          buildId: "77",
          items: [
            {
              from: join(s.local, "steamapps/appmanifest_1628350.acf"),
              to: "steamapps/appmanifest_1628350.acf",
            },
            {
              from: join(s.local, "steamapps/common/SteamLinuxRuntime_sniper"),
              to: "steamapps/common/SteamLinuxRuntime_sniper",
            },
          ],
        });
        expect(result).toEqual({
          appId: 1628350,
          buildId: "77",
          path: "runtimes/1628350/77",
          sizeBytes: "manifest-runtime".length + "runtime".length,
        });
        expect(tree(join(s.shared, "runtimes/1628350/77"))).toEqual([
          "steamapps/",
          "steamapps/appmanifest_1628350.acf=manifest-runtime",
          "steamapps/common/",
          "steamapps/common/SteamLinuxRuntime_sniper/",
          "steamapps/common/SteamLinuxRuntime_sniper/run=runtime",
        ]);
        expect(existsSync(join(s.shared, "staging/j1"))).toBe(false);
      }),
    );
  });

  it("reuses existing version and removes staging", () => {
    const s = setup();
    write(s.shared, {
      "games/736260/12345/steamapps/appmanifest_736260.acf": "old",
      // Подготовка, брошенная упавшим агентом.
      "staging/j1/version/steamapps/partial": "x",
    });
    const { share, commands } = recording();
    return using(
      s,
      share,
      Effect.gen(function* () {
        const result = yield* publishVersion({
          config: s.config,
          jobId: "j1",
          appId: 736260,
          buildId: "12345",
          items: gameItems(s.local),
          prefixProton: null,
        });
        expect(result).toEqual({
          path: "games/736260/12345",
          sizeBytes: GAME_BYTES,
          prefix: null,
        });
        expect(tree(join(s.shared, "games/736260/12345"))).toEqual([
          "steamapps/",
          "steamapps/appmanifest_736260.acf=old",
        ]);
        expect(commands.some((argv) => argv[0] === "cp")).toBe(false);
        expect(existsSync(join(s.shared, "staging/j1"))).toBe(false);
      }),
    );
  });

  it("fails publish on size mismatch", () => {
    const s = setup();
    // Копия «потеряла» файл: `cp` прошёл, но в подготовке меньше байт.
    const share: ShareCommandShape = {
      ...syncShare,
      run: (argv) =>
        syncShare.run(argv).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              const last = argv.at(-1) ?? "";
              if (argv[0] === "cp" && last.endsWith("Baba Is You"))
                rmSync(join(last, "Data/levels.ld"));
            }),
          ),
        ),
    };
    return using(
      s,
      share,
      Effect.gen(function* () {
        const error = yield* Effect.flip(
          publishVersion({
            config: s.config,
            jobId: "j1",
            appId: 736260,
            buildId: "12345",
            items: gameItems(s.local),
            prefixProton: "build-1",
          }),
        );
        expect(error._tag).toBe("InstallAbort");
        expect(error.reason).toBe(installReasons.publish);
        expect(existsSync(join(s.shared, "games"))).toBe(false);
        expect(existsSync(join(s.shared, "staging/j1"))).toBe(false);
      }),
    );
  });

  it("fails publish when a copy fails and leaves no partial dirs", () => {
    const s = setup();
    const share: ShareCommandShape = {
      ...syncShare,
      run: (argv) =>
        argv[0] === "cp" && (argv.at(-1) ?? "").includes("prefix")
          ? syncShare.run(["false"])
          : syncShare.run(argv),
    };
    return using(
      s,
      share,
      Effect.gen(function* () {
        const error = yield* Effect.flip(
          publishVersion({
            config: s.config,
            jobId: "j1",
            appId: 736260,
            buildId: "12345",
            items: gameItems(s.local),
            prefixProton: "build-1",
          }),
        );
        expect(error.reason).toBe(installReasons.publish);
        expect(existsSync(join(s.shared, "games"))).toBe(false);
        expect(existsSync(join(s.shared, "staging/j1"))).toBe(false);
      }),
    );
  });
});
