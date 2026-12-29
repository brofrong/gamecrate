// Хвост установки общего режима: скачанное уже в локальной библиотеке, дальше —
// ждать место от оркестратора, копировать в хранилище и убрать локальные копии.
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { AgentReport, SharedPrefix, SharedRuntime } from "@cg/rpc";
import { Clock, Deferred, Effect, Option, type Scope } from "effect";
import type { AgentConfigValues } from "../config";
import {
  type GameRemovalError,
  moveToTrash,
  planRemoval,
  type RemovalPlan,
} from "../GameRemoval";
import { sessionProtonTool, templateState } from "../PrefixTemplate";
import { templateDir } from "../prefixCache";
import { SHARED_MARKER, ShareCommand } from "../SharedLibrary";
import { isInstallDir, parseAppManifest } from "../steam/vdf";
import { activeTools } from "../toolsSlots";
import {
  Abort,
  type InstallGame,
  type InstallJob,
  installReasons,
} from "./common";
import { type PromotionPlan, treeBytes } from "./disk";
import { type PublishItem, publishRuntime, publishVersion } from "./publish";

export type SharedInstall = NonNullable<InstallGame["shared"]>;

/** Рантаймы хранилища (`runtimes/<appId>/<buildId>`), подложенные под установку. */
export const sharedRuntimeIds = (shared: SharedInstall): ReadonlySet<number> =>
  new Set(
    shared.runtimes.flatMap((path) => {
      const match = /^runtimes\/([1-9]\d{0,9})\//.exec(path);
      return match === null ? [] : [Number(match[1])];
    }),
  );

export interface SharedPart {
  readonly appId: number;
  readonly buildId: string;
  readonly items: ReadonlyArray<PublishItem>;
}

export interface SharedPlan {
  readonly runtimes: ReadonlyArray<SharedPart>;
  readonly version: SharedPart & { readonly prefixProton: string | null };
  /** Локальные копии: после публикации и при сбое уходят в корзину. */
  readonly local: ReadonlyArray<RemovalPlan>;
}

export interface SharedResult {
  readonly sizeBytes: number;
  readonly shared: {
    readonly path: string;
    readonly prefix: SharedPrefix | null;
    readonly runtimes: ReadonlyArray<SharedRuntime>;
  };
}

/** Шаблон префикса — в версию, только если он собран той же сборкой Proton. */
const prefixItems = (
  config: AgentConfigValues,
  appId: number,
  build: string | undefined,
) => {
  const dir = templateDir(config, appId);
  return build !== undefined && templateState(dir, { build }) === "fresh"
    ? {
        items: [{ from: dir, to: `prefix/compatdata/${appId}` }],
        prefixProton: build,
      }
    : { items: [], prefixProton: null };
};

const steamApp = (steamapps: string, appId: number, jobId: string) => {
  const name = `appmanifest_${appId}.acf`;
  const fields = parseAppManifest(readFileSync(join(steamapps, name), "utf8"));
  const installDir = fields?.installdir;
  if (!isInstallDir(installDir))
    throw new Error(`app ${appId} has no install dir`);
  return {
    appId,
    buildId: fields?.buildid || jobId,
    items: [
      { from: join(steamapps, name), to: `steamapps/${name}` },
      {
        from: join(steamapps, "common", installDir),
        to: `steamapps/common/${installDir}`,
      },
    ],
  };
};

/**
 * Перенесённые этой установкой рантаймы (Proton, SLR) публикуются отдельно от
 * игры, а её части из чужих приложений — внутри её версии: больше они никому не нужны.
 * Игра, которая уже была в библиотеке, публикуется, но не удаляется.
 */
export const steamSharedPlan = (input: {
  readonly config: AgentConfigValues;
  readonly jobId: string;
  readonly appId: number;
  readonly promotion: PromotionPlan;
}): SharedPlan => {
  const steamapps = join(input.config.libraryDir, "steamapps");
  const game = steamApp(steamapps, input.appId, input.jobId);
  const parts = input.promotion.moves
    .filter((move) => move.part)
    .flatMap((move) => [
      {
        from: move.manifest.to,
        to: `steamapps/${basename(move.manifest.to)}`,
      },
      ...(move.dir === undefined
        ? []
        : [
            {
              from: move.dir.to,
              to: `steamapps/common/${basename(move.dir.to)}`,
            },
          ]),
    ]);
  const prefix = prefixItems(
    input.config,
    input.appId,
    sessionProtonTool(input.config, activeTools(input.config))?.build,
  );
  return {
    runtimes: input.promotion.moves
      .filter((move) => move.appId !== input.appId && !move.part)
      .map((move) => steamApp(steamapps, move.appId, input.jobId)),
    version: {
      ...game,
      items: [...game.items, ...parts, ...prefix.items],
      prefixProton: prefix.prefixProton,
    },
    // Части уходят планом самой игры.
    local: input.promotion.moves
      .filter((move) => !move.part)
      .flatMap((move) => planRemoval(steamapps, move.appId) ?? []),
  };
};

export const egsSharedPlan = (input: {
  readonly config: AgentConfigValues;
  readonly appId: number;
  readonly appName: string;
  readonly gameDir: string;
  readonly buildId: string;
  readonly protonBuild: string;
  readonly local: RemovalPlan;
}): SharedPlan => {
  const prefix = prefixItems(input.config, input.appId, input.protonBuild);
  return {
    runtimes: [],
    version: {
      appId: input.appId,
      buildId: input.buildId,
      items: [
        { from: input.gameDir, to: `steamapps/egs/${input.appName}` },
        ...prefix.items,
      ],
      prefixProton: prefix.prefixProton,
    },
    local: [input.local],
  };
};

export interface SharedPublishDeps {
  readonly config: AgentConfigValues;
  readonly scope: Scope.Scope;
  readonly emit: (report: AgentReport) => Effect.Effect<void>;
  readonly clearTrash: Effect.Effect<void, GameRemovalError>;
}

export const makeSharedPublish = (deps: SharedPublishDeps) => {
  const { config, scope, emit, clearTrash } = deps;

  /**
   * Ожидание ставится до отчётов: `PublishInstall` может прийти сразу за ними.
   * Сторожа «stalled» нет — оркестратор держит очередь, пока место не освободится.
   */
  const awaitSpace = (job: InstallJob, sizeBytes: number) =>
    Effect.gen(function* () {
      // Отмена может прийти до awaitSpace: проверим сразу, чтобы не эмитить этапы.
      if (yield* Deferred.isDone(job.cancelRequested))
        return yield* new Abort({ reason: installReasons.cancelled });
      const grant = yield* Deferred.make<void>();
      job.publishGrant = grant;
      yield* emit({ _tag: "InstallStage", jobId: job.jobId, stage: "space" });
      yield* emit({ _tag: "InstallNeedsSpace", jobId: job.jobId, sizeBytes });
      const granted = yield* Effect.raceFirst(
        Deferred.await(grant).pipe(Effect.as(true)),
        Deferred.await(job.cancelRequested).pipe(Effect.as(false)),
      );
      if (!granted)
        return yield* new Abort({ reason: installReasons.cancelled });
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          job.publishGrant = undefined;
        }),
      ),
    );

  /** Корзина библиотеки чистится в фоне: десятки ГБ не держат отчёт. */
  const trashLocal = (job: InstallJob, plans: ReadonlyArray<RemovalPlan>) =>
    Effect.gen(function* () {
      if (plans.length === 0) return;
      const stamp = String(yield* Clock.currentTimeMillis);
      for (const plan of plans)
        yield* Effect.try({
          try: () => moveToTrash(plan, config.libraryDir, stamp),
          catch: (error) => error,
        }).pipe(
          Effect.catch((error) =>
            Effect.logWarning("Removing the local copy failed", {
              jobId: job.jobId,
              path: plan.manifest,
              error: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      yield* Effect.forkIn(
        clearTrash.pipe(
          Effect.catchTag("GameRemovalError", (error) =>
            Effect.logWarning("Emptying the library trash failed", {
              jobId: job.jobId,
              error: error.message,
            }),
          ),
        ),
        scope,
      );
    });

  const copy = (job: InstallJob, plan: SharedPlan) =>
    Effect.gen(function* () {
      const parts = [...plan.runtimes, plan.version];
      const sizeBytes = yield* Effect.try({
        try: () =>
          parts
            .flatMap((part) => part.items)
            .reduce((sum, item) => sum + treeBytes(item.from), 0),
        catch: (cause) => new Abort({ reason: installReasons.publish, cause }),
      });
      yield* awaitSpace(job, sizeBytes);
      yield* emit({
        _tag: "InstallStage",
        jobId: job.jobId,
        stage: "publishing",
      });
      const share = yield* ShareCommand;
      const root = Option.getOrUndefined(config.sharedLibraryDir);
      // Хранилище могло отвалиться за время ожидания: без маркера там локальный диск.
      const mounted =
        root !== undefined &&
        (yield* share
          .exists(join(root, SHARED_MARKER))
          .pipe(Effect.orElseSucceed(() => false)));
      if (!mounted)
        return yield* new Abort({
          reason: installReasons.publish,
          cause: "shared library is not mounted",
        });
      const runtimes: Array<SharedRuntime> = [];
      for (const runtime of plan.runtimes)
        runtimes.push(
          yield* publishRuntime({ config, jobId: job.jobId, ...runtime }),
        );
      const version = yield* publishVersion({
        config,
        jobId: job.jobId,
        ...plan.version,
      });
      return {
        sizeBytes: version.sizeBytes,
        shared: { path: version.path, prefix: version.prefix, runtimes },
      } satisfies SharedResult;
    });

  /** Локальные копии убираются и при сбое: игра общего режима живёт только в хранилище. */
  const publish = (job: InstallJob, plan: SharedPlan) =>
    copy(job, plan).pipe(Effect.ensuring(trashLocal(job, plan.local)));

  return { publish };
};

export type SharedPublish = ReturnType<typeof makeSharedPublish>;
