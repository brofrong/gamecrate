// Раскладка пакетов «Из ящика» на настоящих архивах: ссылка — локальный Bun.serve,
// GAMES_DIR, SCRATCH_DIR и общая библиотека — временные каталоги, команды места —
// синхронный фейк (`syncShare`).
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentCommand, OwnArchiveFormat, OwnGameTarget } from "@cg/rpc";
import {
  Context,
  Deferred,
  Duration,
  Effect,
  Layer,
  Logger,
  Option,
  Queue,
  Redacted,
  References,
} from "effect";
import { AgentConfig } from "../../src/config";
import { FreeSpace } from "../../src/DiskSpace";
import {
  OwnGamePlacer,
  type OwnGamePlacerShape,
} from "../../src/ownGames/OwnGamePlacer";
import {
  SHARED_MARKER,
  ShareCommand,
  type ShareCommandShape,
  ShareError,
} from "../../src/SharedLibrary";
import { testConfig } from "../fakes";
import { syncShare } from "../installer/harness";
import { hasTool, pack, sha256Hex, type TreeFile, writeTree } from "./fixtures";

type PlaceOwnGame = Extract<AgentCommand, { _tag: "PlaceOwnGame" }>;

/** Подпись ссылки — секрет: её не должно быть ни в логах, ни в отчётах. */
const SIGNATURE = "X-Amz-Signature=deadbeefsecret";

/** Объекты «S3»: путь → байты; `hold` держит ответ после первых байтов. */
const objects = new Map<
  string,
  {
    readonly bytes: Uint8Array<ArrayBuffer>;
    readonly status?: number;
    readonly hold?: Promise<void>;
  }
>();
const requests: Array<string> = [];

const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: (request) => {
    const url = new URL(request.url);
    requests.push(url.pathname);
    const object = objects.get(url.pathname);
    if (object === undefined) return new Response("no", { status: 404 });
    if (object.status !== undefined)
      return new Response("denied", { status: object.status });
    const { bytes, hold } = object;
    if (hold === undefined) return new Response(bytes);
    return new Response(
      new ReadableStream({
        async start(controller) {
          controller.enqueue(bytes.subarray(0, 1));
          await hold;
          controller.enqueue(bytes.subarray(1));
          controller.close();
        },
      }),
    );
  },
});
afterAll(() => server.stop(true));

let root: string;
let games: string;
let scratch: string;
let shared: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cg-own-place-"));
  games = join(root, "games");
  scratch = join(root, "scratch");
  shared = join(root, "shared");
  for (const dir of [games, scratch, shared]) mkdirSync(dir);
  writeFileSync(join(shared, SHARED_MARKER), "");
  objects.clear();
  requests.length = 0;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

let archives = 0;

/** Архив дерева `files` в «S3» и команда раскладки на него. */
const upload = (
  format: OwnArchiveFormat,
  files: Readonly<Record<string, TreeFile>>,
  patch: Partial<PlaceOwnGame> & { readonly hold?: Promise<void> } = {},
): PlaceOwnGame => {
  const id = ++archives;
  const src = join(root, `src-${id}`);
  writeTree(src, files);
  const file = join(root, `archive-${id}.${format}`);
  pack(format, src, file);
  const bytes = new Uint8Array(readFileSync(file));
  const path = `/cg-own-games/pkg-${id}`;
  objects.set(path, { bytes, ...(patch.hold && { hold: patch.hold }) });
  const { hold: _hold, ...rest } = patch;
  return {
    _tag: "PlaceOwnGame",
    copyId: `copy-${id}`,
    slug: "soh",
    version: "1",
    url: Redacted.make(`http://127.0.0.1:${server.port}${path}?${SIGNATURE}`),
    sizeBytes: bytes.length,
    sha256: sha256Hex(bytes),
    format,
    command: "",
    target: "local",
    ...rest,
  };
};

const GAME: Readonly<Record<string, TreeFile>> = {
  "Game/run": { content: "#!/bin/sh\nexec ./soh.elf\n", mode: 0o755 },
  "Game/soh.elf": { content: "elf", mode: 0o755 },
  "Game/assets/oot.o2r": { content: "x".repeat(100) },
};

const GiB = 1024 ** 3;

interface Env {
  readonly placer: OwnGamePlacerShape;
  readonly logs: Array<string>;
}

const using = <A, E>(
  body: (env: Env) => Effect.Effect<A, E>,
  options: {
    readonly freeBytes?: number;
    readonly share?: ShareCommandShape;
  } = {},
) => {
  const logs: Array<string> = [];
  return Effect.gen(function* () {
    const context = yield* Layer.build(OwnGamePlacer.layer);
    return yield* body({ placer: Context.get(context, OwnGamePlacer), logs });
  }).pipe(
    Effect.scoped,
    Effect.provideService(
      AgentConfig,
      testConfig({
        gamesDir: Option.some(games),
        scratchDir: scratch,
        sharedLibraryDir: Option.some(shared),
        minFreeGb: 1,
      }),
    ),
    Effect.provideService(ShareCommand, options.share ?? syncShare),
    Effect.provideService(FreeSpace, () =>
      Effect.succeed(options.freeBytes ?? 100 * GiB),
    ),
    Effect.provide(
      Logger.layer([
        Logger.make(({ message }) => void logs.push(Bun.inspect(message))),
      ]),
    ),
    Effect.provideService(References.MinimumLogLevel, "All"),
    Effect.runPromise,
  );
};

const next = (placer: OwnGamePlacerShape) =>
  Queue.take(placer.reports).pipe(
    Effect.timeoutOrElse({
      duration: Duration.seconds(10),
      orElse: () => Effect.die(new Error("no report in 10 s")),
    }),
  );

/** Отчётов больше нет (за 300 мс). */
const noMore = (placer: OwnGamePlacerShape) =>
  Effect.sleep(Duration.millis(300)).pipe(
    Effect.andThen(Queue.size(placer.reports)),
  );

const isExecutable = (path: string) =>
  existsSync(path) && (statSync(path).mode & 0o111) !== 0;

const leftovers = () => [
  ...readdirSync(games).filter((name) => name.startsWith(".")),
  ...readdirSync(scratch),
];

const target = (base = games) => join(base, "soh", "1");

describe("OwnGamePlacer.place local", () => {
  it("a tar.gz with one top folder and run inside lands as soh/1 with run", async () => {
    const command = upload("tar.gz", GAME);
    const { report, logs } = await using(({ placer, logs }) =>
      placer.place(command).pipe(
        Effect.andThen(next(placer)),
        Effect.map((report) => ({ report, logs })),
      ),
    );
    expect(report).toEqual({ _tag: "OwnGamePlaced", copyId: command.copyId });
    expect(isExecutable(join(target(), "run"))).toBe(true);
    expect(readFileSync(join(target(), "assets/oot.o2r"), "utf8")).toHaveLength(
      100,
    );
    expect(leftovers()).toEqual([]);
    expect(logs.join("\n")).not.toContain("deadbeefsecret");
  });

  it.skipIf(!hasTool("unzip"))(
    "a zip without run gets run from the command",
    async () => {
      const command = upload(
        "zip",
        {
          "bin/game": { content: "#!/bin/sh\n", mode: 0o755 },
          "data/level.pak": { content: "lvl" },
        },
        { command: "bin/game --x" },
      );
      const report = await using(({ placer }) =>
        placer.place(command).pipe(Effect.andThen(next(placer))),
      );
      expect(report).toEqual({ _tag: "OwnGamePlaced", copyId: command.copyId });
      const run = join(target(), "run");
      expect(isExecutable(run)).toBe(true);
      expect(readFileSync(run, "utf8")).toContain(
        'cd "$(dirname "$0")/bin" && exec ./game --x "$@"',
      );
      expect(existsSync(join(target(), "data/level.pak"))).toBe(true);
      expect(leftovers()).toEqual([]);
    },
  );

  it.skipIf(!hasTool("zstd"))("a tar.zst with run at the top", async () => {
    const command = upload("tar.zst", {
      run: { content: "#!/bin/sh\n", mode: 0o755 },
      "lib/a.so": { content: "so" },
    });
    const report = await using(({ placer }) =>
      placer.place(command).pipe(Effect.andThen(next(placer))),
    );
    expect(report).toEqual({ _tag: "OwnGamePlaced", copyId: command.copyId });
    expect(isExecutable(join(target(), "run"))).toBe(true);
    expect(existsSync(join(target(), "lib/a.so"))).toBe(true);
  });

  it("a wrong sha256 fails without a target dir and without the link in logs", async () => {
    const command = {
      ...upload("tar.gz", GAME),
      sha256: "0".repeat(64),
    };
    const { report, logs } = await using(({ placer, logs }) =>
      placer.place(command).pipe(
        Effect.andThen(next(placer)),
        Effect.map((report) => ({ report, logs })),
      ),
    );
    expect(report).toEqual({
      _tag: "OwnGamePlaceFailed",
      copyId: command.copyId,
      reason: "Пакет повреждён: размер/хеш не совпал",
    });
    expect(existsSync(target())).toBe(false);
    expect(leftovers()).toEqual([]);
    expect(logs.join("\n")).not.toContain("deadbeefsecret");
  });

  it("a denied link fails with the HTTP status only", async () => {
    const command = upload("tar.gz", GAME);
    for (const [path, object] of objects)
      objects.set(path, { ...object, status: 403 });
    const { report, logs } = await using(({ placer, logs }) =>
      placer.place(command).pipe(
        Effect.andThen(next(placer)),
        Effect.map((report) => ({ report, logs })),
      ),
    );
    expect(report).toEqual({
      _tag: "OwnGamePlaceFailed",
      copyId: command.copyId,
      reason: "Не удалось скачать пакет: HTTP 403",
    });
    expect(JSON.stringify(report)).not.toContain("deadbeefsecret");
    expect(logs.join("\n")).not.toContain("deadbeefsecret");
    expect(leftovers()).toEqual([]);
  });

  it("no run and an empty command fails, never a package without run", async () => {
    const command = upload("tar.gz", {
      "Game/soh.elf": { content: "elf", mode: 0o755 },
      "Game/readme": { content: "r" },
    });
    const report = await using(({ placer }) =>
      placer.place(command).pipe(Effect.andThen(next(placer))),
    );
    expect(report).toEqual({
      _tag: "OwnGamePlaceFailed",
      copyId: command.copyId,
      reason: "В пакете нет файла запуска run",
    });
    expect(existsSync(target())).toBe(false);
    expect(leftovers()).toEqual([]);
  });

  it("a command pointing to a missing file fails", async () => {
    const command = upload("tar.gz", GAME, { command: "bin/nope --x" });
    const report = await using(({ placer }) =>
      placer.place(command).pipe(Effect.andThen(next(placer))),
    );
    expect(report).toEqual({
      _tag: "OwnGamePlaceFailed",
      copyId: command.copyId,
      reason: "Нет файла запуска bin/nope",
    });
    expect(existsSync(target())).toBe(false);
  });

  it("not enough space on GAMES_DIR fails before unpacking", async () => {
    const command = upload("tar.gz", GAME);
    const report = await using(
      ({ placer }) => placer.place(command).pipe(Effect.andThen(next(placer))),
      { freeBytes: GiB / 2 },
    );
    expect(report).toEqual({
      _tag: "OwnGamePlaceFailed",
      copyId: command.copyId,
      reason: "Мало места: нужно 2 ГБ",
    });
    expect(existsSync(target())).toBe(false);
    expect(leftovers()).toEqual([]);
  });

  it("the same command while placing gives one report and one download", async () => {
    let release = () => {};
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const command = upload("tar.gz", GAME, { hold });
    const { reports, more } = await using(({ placer }) =>
      Effect.gen(function* () {
        yield* placer.place(command);
        yield* Effect.sleep(Duration.millis(100));
        yield* placer.place(command);
        release();
        const reports = [yield* next(placer)];
        return { reports, more: yield* noMore(placer) };
      }),
    );
    expect(reports).toEqual([
      { _tag: "OwnGamePlaced", copyId: command.copyId },
    ]);
    expect(more).toBe(0);
    expect(requests).toHaveLength(1);
  });

  it("a package already in place is reported without downloading", async () => {
    writeTree(target(), { run: { content: "#!/bin/sh\n", mode: 0o755 } });
    const command = upload("tar.gz", GAME);
    const report = await using(({ placer }) =>
      placer.place(command).pipe(Effect.andThen(next(placer))),
    );
    expect(report).toEqual({ _tag: "OwnGamePlaced", copyId: command.copyId });
    expect(requests).toEqual([]);
  });
});

describe("OwnGamePlacer restart", () => {
  it("start removes leftover .place-* and .own-* of the previous run", async () => {
    writeTree(join(games, ".place-x"), {
      "x/Game/run": { content: "#!/bin/sh\n", mode: 0o755 },
    });
    writeFileSync(join(scratch, ".own-x.archive"), "half");
    writeFileSync(join(scratch, "keep.txt"), "not ours");
    writeTree(join(games, "soh", ".build-2"), { run: { content: "b" } });
    await using(() => Effect.void);
    expect(existsSync(join(games, ".place-x"))).toBe(false);
    expect(readdirSync(scratch)).toEqual(["keep.txt"]);
    // Недособранное `add-game.sh` — не наше.
    expect(existsSync(join(games, "soh", ".build-2", "run"))).toBe(true);
  });

  it("a placement cut by shutdown leaves nothing, the resent command succeeds", async () => {
    const hold = new Promise<void>(() => {});
    const command = upload("tar.gz", GAME, { hold });
    await using(({ placer }) =>
      placer
        .place(command)
        .pipe(Effect.andThen(Effect.sleep(Duration.millis(200)))),
    );
    expect(leftovers()).toEqual([]);
    expect(existsSync(target())).toBe(false);

    const { hold: _held, ...object } = [...objects.values()][0]!;
    objects.set([...objects.keys()][0]!, object);
    const report = await using(({ placer }) =>
      placer.place(command).pipe(Effect.andThen(next(placer))),
    );
    expect(report).toEqual({ _tag: "OwnGamePlaced", copyId: command.copyId });
    expect(isExecutable(join(target(), "run"))).toBe(true);
  });
});

describe("OwnGamePlacer.place shared", () => {
  const sharedCommand = (
    patch: Partial<PlaceOwnGame> & { readonly hold?: Promise<void> } = {},
  ) => upload("tar.gz", GAME, { target: "shared" as OwnGameTarget, ...patch });
  const own = () => join(shared, "own-games");
  const stages = () => {
    const dir = join(own(), ".staging");
    return existsSync(dir) ? readdirSync(dir) : [];
  };

  it("asks for space, unpacks nothing until granted, then lands in own-games/", async () => {
    const command = sharedCommand();
    const { needs, waiting, before, placed } = await using(({ placer }) =>
      Effect.gen(function* () {
        yield* placer.place(command);
        const needs = yield* next(placer);
        const waiting = yield* noMore(placer);
        const own = join(shared, "own-games");
        const before = existsSync(own)
          ? readdirSync(own, { recursive: true })
          : [];
        yield* placer.grant(command.copyId);
        return { needs, waiting, before, placed: yield* next(placer) };
      }),
    );
    const unpacked = Object.values(GAME).reduce(
      (sum, file) => sum + file.content.length,
      0,
    );
    expect(needs).toEqual({
      _tag: "OwnGameNeedsSpace",
      copyId: command.copyId,
      sizeBytes: unpacked,
    });
    // Без `grant` ничего не распаковано.
    expect(waiting).toBe(0);
    expect(before.filter((path) => String(path).includes("Game"))).toEqual([]);
    expect(placed).toEqual({ _tag: "OwnGamePlaced", copyId: command.copyId });
    const own = join(shared, "own-games");
    expect(isExecutable(join(target(own), "run"))).toBe(true);
    expect(readdirSync(join(own, ".staging"))).toEqual([]);
    expect(readdirSync(scratch)).toEqual([]);
  });

  it("the resent command while waiting asks for space again", async () => {
    const command = sharedCommand();
    const reports = await using(({ placer }) =>
      Effect.gen(function* () {
        yield* placer.place(command);
        const first = yield* next(placer);
        yield* placer.place(command);
        const second = yield* next(placer);
        yield* placer.grant(command.copyId);
        return [first, second, yield* next(placer)];
      }),
    );
    expect(reports.map((report) => report._tag)).toEqual([
      "OwnGameNeedsSpace",
      "OwnGameNeedsSpace",
      "OwnGamePlaced",
    ]);
    expect(requests).toHaveLength(1);
  });

  it("without the storage marker fails instead of writing to the mount point", async () => {
    rmSync(join(shared, SHARED_MARKER));
    const command = sharedCommand();
    const report = await using(({ placer }) =>
      placer.place(command).pipe(Effect.andThen(next(placer))),
    );
    expect(report).toEqual({
      _tag: "OwnGamePlaceFailed",
      copyId: command.copyId,
      reason: "Общая библиотека не подключена",
    });
    expect(existsSync(join(shared, "own-games"))).toBe(false);
  });

  it("прерванная раскладка убирает следы, повтор в том же агенте качает и раскладывает заново", async () => {
    const command = sharedCommand();
    const scratchFiles = () =>
      readdirSync(scratch).filter((name) =>
        name.startsWith(`.own-${command.copyId}.`),
      );
    const result = await using(({ placer }) =>
      Effect.gen(function* () {
        yield* placer.place(command);
        const first = yield* next(placer);
        const scratchBefore = scratchFiles();
        yield* placer.interruptShared();
        const scratchAfter = scratchFiles();
        const stagesAfter = stages();
        yield* placer.place(command);
        const second = yield* next(placer);
        yield* placer.grant(command.copyId);
        const placed = yield* next(placer);
        return {
          first,
          scratchBefore,
          scratchAfter,
          stagesAfter,
          second,
          placed,
        };
      }),
    );
    const needs = {
      _tag: "OwnGameNeedsSpace" as const,
      copyId: command.copyId,
      sizeBytes: expect.any(Number),
    };
    expect(result.first).toEqual(needs);
    expect(result.scratchBefore).toEqual([`.own-${command.copyId}.archive`]);
    expect(result.scratchAfter).toEqual([]);
    expect(result.stagesAfter).toEqual([]);
    expect(result.second).toEqual(needs);
    // Вторая загрузка: повтор не попал на запись прерванной раскладки в `jobs`.
    expect(requests).toHaveLength(2);
    expect(result.placed).toEqual({
      _tag: "OwnGamePlaced",
      copyId: command.copyId,
    });
    expect(isExecutable(join(target(own()), "run"))).toBe(true);
    expect(stages()).toEqual([]);
    expect(readdirSync(scratch)).toEqual([]);
  });

  it("interruptShared не трогает локальную раскладку", async () => {
    let release = () => {};
    const local = upload("tar.gz", GAME, {
      hold: new Promise<void>((resolve) => {
        release = resolve;
      }),
    });
    const remote = sharedCommand({ hold: new Promise<void>(() => {}) });
    const { report, more } = await using(({ placer }) =>
      Effect.gen(function* () {
        yield* placer.place(local);
        yield* placer.place(remote);
        yield* placer.interruptShared();
        release();
        const report = yield* next(placer);
        return { report, more: yield* noMore(placer) };
      }),
    );
    expect(report).toEqual({ _tag: "OwnGamePlaced", copyId: local.copyId });
    expect(more).toBe(0);
    expect(isExecutable(join(target(), "run"))).toBe(true);
    expect(existsSync(target(own()))).toBe(false);
  });

  it("две попытки одной копии распаковывают в разные stage-каталоги", async () => {
    const command = sharedCommand();
    const stagesAtMove: Array<ReadonlyArray<string>> = [];
    const held = Deferred.makeUnsafe<void>();
    // Первая попытка встаёт на `mv -T` с распакованным stage, вторая проходит.
    const share: ShareCommandShape = {
      ...syncShare,
      run: (argv) =>
        Effect.suspend(() => {
          if (argv[0] !== "mv" || !argv[2]?.includes(".staging"))
            return syncShare.run(argv);
          stagesAtMove.push(stages());
          return stagesAtMove.length === 1
            ? Deferred.succeed(held, undefined).pipe(
                Effect.andThen(Effect.never),
              )
            : syncShare.run(argv);
        }),
    };
    const result = await using(
      ({ placer }) =>
        Effect.gen(function* () {
          yield* placer.place(command);
          yield* next(placer);
          yield* placer.grant(command.copyId);
          yield* Deferred.await(held);
          yield* placer.interruptShared();
          const stagesAfter = stages();
          yield* placer.place(command);
          const needs = yield* next(placer);
          yield* placer.grant(command.copyId);
          const placed = yield* next(placer);
          return { stagesAfter, needs, placed };
        }),
      { share },
    );
    expect(stagesAtMove).toHaveLength(2);
    const [first, second] = stagesAtMove.map((names) => {
      expect(names).toHaveLength(1);
      expect(names[0]!.startsWith(`${command.copyId}-`)).toBe(true);
      return names[0]!;
    });
    expect(first).not.toBe(second);
    expect(result.stagesAfter).toEqual([]);
    expect(result.needs._tag).toBe("OwnGameNeedsSpace");
    expect(result.placed).toEqual({
      _tag: "OwnGamePlaced",
      copyId: command.copyId,
    });
    expect(isExecutable(join(target(own()), "run"))).toBe(true);
    expect(stages()).toEqual([]);
  });

  /** Кладёт `files` в цель между запросом места и грантом: `mv -T` проигрывает. */
  const placeOverExisting = (files: Readonly<Record<string, TreeFile>>) => {
    const command = sharedCommand();
    return using(({ placer }) =>
      Effect.gen(function* () {
        yield* placer.place(command);
        yield* next(placer);
        writeTree(target(own()), files);
        yield* placer.grant(command.copyId);
        return { command, report: yield* next(placer) };
      }),
    );
  };

  it("mv -T проиграл, но в цели уже есть run — копия разложена, чужой run цел", async () => {
    const run = "#!/bin/sh\nexec ./other\n";
    const { command, report } = await placeOverExisting({
      run: { content: run, mode: 0o755 },
    });
    expect(report).toEqual({ _tag: "OwnGamePlaced", copyId: command.copyId });
    expect(readdirSync(target(own()))).toEqual(["run"]);
    expect(readFileSync(join(target(own()), "run"), "utf8")).toBe(run);
    expect(isExecutable(join(target(own()), "run"))).toBe(true);
    expect(stages()).toEqual([]);
  });

  it("mv -T проиграл, в цели нет run — ошибка «уже есть без run»", async () => {
    const { command, report } = await placeOverExisting({
      "readme.txt": { content: "чужое" },
    });
    expect(report).toEqual({
      _tag: "OwnGamePlaceFailed",
      copyId: command.copyId,
      reason: "Каталог soh/1 уже есть без run",
    });
    expect(readdirSync(target(own()))).toEqual(["readme.txt"]);
    expect(stages()).toEqual([]);
  });

  it("остатки других попыток удаляются перед распаковкой", async () => {
    const command = sharedCommand();
    await using(({ placer }) =>
      Effect.gen(function* () {
        const own_dir = own();
        const stageDir = join(own_dir, ".staging");
        mkdirSync(stageDir, { recursive: true });
        const leftover = join(stageDir, `${command.copyId}-oldnonce`);
        mkdirSync(leftover);
        writeFileSync(join(leftover, "marker.txt"), "leftover");
        expect(existsSync(leftover)).toBe(true);
        yield* placer.place(command);
        yield* next(placer);
        yield* placer.grant(command.copyId);
        const report = yield* next(placer);
        expect(report).toEqual({
          _tag: "OwnGamePlaced",
          copyId: command.copyId,
        });
        expect(existsSync(leftover)).toBe(false);
        expect(stages()).toEqual([]);
      }),
    );
  });

  it("stages других copyId остаются при размещении", async () => {
    const c1 = sharedCommand();
    const c2 = upload("tar.gz", GAME, { target: "shared" as OwnGameTarget });
    await using(({ placer }) =>
      Effect.gen(function* () {
        const own_dir = own();
        const stageDir = join(own_dir, ".staging");
        mkdirSync(stageDir, { recursive: true });
        const otherStage = join(stageDir, `${c2.copyId}-someversion`);
        mkdirSync(otherStage);
        writeFileSync(join(otherStage, "content.bin"), "x");
        yield* placer.place(c1);
        yield* next(placer);
        yield* placer.grant(c1.copyId);
        yield* next(placer);
        const remaining = readdirSync(stageDir);
        expect(remaining).toContain(`${c2.copyId}-someversion`);
      }),
    );
  });
});

describe("OwnGamePlacer.remove", () => {
  it("removes a placed package and reports removed", async () => {
    const command = upload("tar.gz", GAME);
    const reports = await using(({ placer }) =>
      Effect.gen(function* () {
        yield* placer.place(command);
        const placed = yield* next(placer);
        yield* placer.remove({
          _tag: "RemoveOwnGame",
          copyId: command.copyId,
          slug: "soh",
          version: "1",
          target: "local",
        });
        return [placed, yield* next(placer)];
      }),
    );
    expect(reports).toEqual([
      { _tag: "OwnGamePlaced", copyId: command.copyId },
      { _tag: "OwnGameRemoved", copyId: command.copyId },
    ]);
    expect(existsSync(target())).toBe(false);
    expect(leftovers()).toEqual([]);
  });

  it("копия без цели после упавшей раскладки — удаление убирает её stages", async () => {
    const copyId = "copy-failed";
    const stageDir = join(shared, "own-games", ".staging");
    mkdirSync(join(stageDir, `${copyId}-deadbeef`, "x"), { recursive: true });
    writeFileSync(join(stageDir, `${copyId}-deadbeef`, "x", "half.bin"), "x");
    mkdirSync(join(stageDir, copyId));
    mkdirSync(join(stageDir, "copy-other-cafebabe"));
    const report = await using(({ placer }) =>
      placer
        .remove({
          _tag: "RemoveOwnGame",
          copyId,
          slug: "soh",
          version: "1",
          target: "shared",
        })
        .pipe(Effect.andThen(next(placer))),
    );
    expect(report).toEqual({ _tag: "OwnGameRemoved", copyId });
    expect(existsSync(join(shared, "own-games", "soh", "1"))).toBe(false);
    expect(readdirSync(stageDir)).toEqual(["copy-other-cafebabe"]);
  });

  it("a missing package is already removed", async () => {
    const report = await using(({ placer }) =>
      placer
        .remove({
          _tag: "RemoveOwnGame",
          copyId: "c9",
          slug: "soh",
          version: "1",
          target: "shared",
        })
        .pipe(Effect.andThen(next(placer))),
    );
    expect(report).toEqual({ _tag: "OwnGameRemoved", copyId: "c9" });
  });

  it("remove fails if existence check errors (ESTALE over NFS)", async () => {
    const command = upload("tar.gz", GAME);
    // Create a mock that tracks if we're in removal phase
    let inRemoval = false;
    const shareWithError: typeof syncShare = {
      ...syncShare,
      exists: (path) => {
        // During removal, fail the existence check to simulate NFS error
        if (inRemoval) {
          return Effect.fail(new ShareError({ message: "ESTALE" }));
        }
        // During placement, use normal behavior
        return syncShare.exists(path);
      },
    };
    // Custom using that accepts a ShareCommand override
    const report = await Effect.gen(function* () {
      const context = yield* Layer.build(OwnGamePlacer.layer);
      const placer = Context.get(context, OwnGamePlacer);
      yield* placer.place(command);
      yield* next(placer);
      inRemoval = true;
      yield* placer.remove({
        _tag: "RemoveOwnGame",
        copyId: command.copyId,
        slug: "soh",
        version: "1",
        target: "local",
      });
      return yield* next(placer);
    }).pipe(
      Effect.scoped,
      Effect.provideService(
        AgentConfig,
        testConfig({
          gamesDir: Option.some(games),
          scratchDir: scratch,
          sharedLibraryDir: Option.some(shared),
          minFreeGb: 1,
        }),
      ),
      Effect.provideService(ShareCommand, shareWithError),
      Effect.provideService(FreeSpace, () => Effect.succeed(100 * GiB)),
      Effect.provide(Logger.layer([])),
      Effect.provideService(References.MinimumLogLevel, "All"),
      Effect.runPromise,
    );
    if (report._tag === "OwnGameRemoveFailed") {
      expect(report.copyId).toBe(command.copyId);
      expect(report.reason).toContain("ESTALE");
    } else {
      throw new Error(`Expected OwnGameRemoveFailed but got ${report._tag}`);
    }
  });
});
