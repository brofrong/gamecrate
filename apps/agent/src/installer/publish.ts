import { dirname, join } from "node:path";
import type { SharedPrefix, SharedRuntime } from "@cg/rpc";
import { Effect } from "effect";
import type { AgentConfigValues } from "../config";
import { ShareCommand, sharedPath } from "../SharedLibrary";
import { Abort, installReasons } from "./common";
import { treeBytes } from "./disk";

/** Абсолютный локальный путь → путь внутри версии (`steamapps/…`, `prefix/…`). */
export interface PublishItem {
  readonly from: string;
  readonly to: string;
}

interface PublishInput {
  readonly config: AgentConfigValues;
  readonly jobId: string;
  readonly appId: number;
  readonly buildId: string;
  readonly items: ReadonlyArray<PublishItem>;
}

/** `buildid` берётся из манифеста Steam или каталога EGS: в путь идёт только безопасное имя. */
const SAFE_DIR = /^[A-Za-z0-9._+-]{1,128}$/;

const dirName = (buildId: string, jobId: string) =>
  SAFE_DIR.test(buildId) && buildId !== "." && buildId !== ".."
    ? buildId
    : jobId;

const fail = (cause: unknown) =>
  new Abort({ reason: installReasons.publish, cause });

/**
 * Копия собирается в `staging/<jobId>` и появляется одним `mv -T`: сессии и
 * соседние агенты не видят недописанную версию. Цель уже есть (её опубликовал
 * сосед или прошлый запуск) — она та же сборка, подготовка выбрасывается.
 */
const publishDir = (
  input: PublishInput & {
    readonly kind: "games" | "runtimes";
    readonly stagingName: string;
  },
) =>
  Effect.gen(function* () {
    const share = yield* ShareCommand;
    const path = `${input.kind}/${input.appId}/${dirName(input.buildId, input.jobId)}`;
    const paths = yield* Effect.try({
      try: () => ({
        target: sharedPath(input.config, path),
        staging: sharedPath(input.config, `staging/${input.jobId}`),
      }),
      catch: fail,
    });
    const stage = join(paths.staging, input.stagingName);
    const sizeBytes = yield* Effect.try({
      try: () =>
        input.items.reduce((sum, item) => sum + treeBytes(item.from), 0),
      catch: fail,
    });
    const publish = Effect.gen(function* () {
      if (yield* share.exists(paths.target)) return true;
      yield* share.run(["rm", "-rf", "--", stage]);
      yield* share.run(["mkdir", "-p", "--", stage]);
      for (const item of input.items) {
        const to = join(stage, item.to);
        yield* share.run(["mkdir", "-p", "--", dirname(to)]);
        yield* share.run(["cp", "-a", "--", item.from, to]);
      }
      const copied = yield* share.treeBytes(stage);
      if (copied !== sizeBytes)
        return yield* Effect.fail(
          fail(`copied ${copied} bytes of ${sizeBytes}: ${path}`),
        );
      yield* share.run(["mkdir", "-p", "--", dirname(paths.target)]);
      // Сосед мог успеть с той же сборкой между проверкой и `mv`.
      const moved = yield* share.run(["mv", "-T", stage, paths.target]).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
      if (moved) return false;
      if (yield* share.exists(paths.target)) return true;
      return yield* Effect.fail(fail(`mv failed: ${path}`));
    });
    const reused = yield* publish.pipe(
      Effect.mapError((error) =>
        error instanceof Abort ? error : fail(error),
      ),
      Effect.ensuring(
        share.run(["rm", "-rf", "--", paths.staging]).pipe(
          Effect.catch((error) =>
            Effect.logWarning("Removing shared staging failed", {
              jobId: input.jobId,
              error: error.message,
            }),
          ),
        ),
      ),
    );
    yield* Effect.logInfo(
      reused ? "Shared library already has it" : "Published to shared library",
      { jobId: input.jobId, path, sizeBytes },
    );
    return { path, sizeBytes, target: paths.target, reused };
  });

export const publishVersion = (
  input: PublishInput & { readonly prefixProton: string | null },
): Effect.Effect<
  {
    readonly path: string;
    readonly sizeBytes: number;
    readonly prefix: SharedPrefix | null;
  },
  Abort
> =>
  Effect.gen(function* () {
    const share = yield* ShareCommand;
    const done = yield* publishDir({
      ...input,
      kind: "games",
      stagingName: "version",
    });
    // Чужая версия могла выйти без шаблона: префикс — только если он там есть.
    const hasPrefix =
      input.prefixProton !== null &&
      (!done.reused ||
        (yield* share
          .exists(join(done.target, "prefix"))
          .pipe(Effect.orElseSucceed(() => false))));
    return {
      path: done.path,
      sizeBytes: done.sizeBytes,
      prefix:
        hasPrefix && input.prefixProton !== null
          ? { path: `${done.path}/prefix`, protonBuild: input.prefixProton }
          : null,
    };
  });

export const publishRuntime = (
  input: PublishInput,
): Effect.Effect<SharedRuntime, Abort> =>
  publishDir({
    ...input,
    kind: "runtimes",
    stagingName: `runtime-${input.appId}`,
  }).pipe(
    Effect.map((done) => ({
      appId: input.appId,
      buildId: input.buildId,
      path: done.path,
      sizeBytes: done.sizeBytes,
    })),
  );
