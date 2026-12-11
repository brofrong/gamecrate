import { describe, expect, it } from "bun:test";
import { ConfigProvider, Effect, Option } from "effect";
import { agentConfig, orchestratorHttpBase } from "../src/config";

/** Валидный токен сервера: `cgw_` + 43 символа base64url. */
const workerToken = `cgw_${"a".repeat(43)}`;

/** Минимальное окружение агента воркера. */
const base: Record<string, string> = {
  WORKER_ID: "w1",
  ORCHESTRATOR_URL: "ws://cg-orchestrator:3001/agent",
  WORKER_TOKEN: workerToken,
  WORKER_PUBLIC_IP: "203.0.113.7",
  SESSION_IMAGE: "cg-session:550.163.01",
  LIBRARY_DIR: "/raid/cloud-gaming/library",
  STEAM_CLIENT_DIR: "/raid/cloud-gaming/steam-client",
  SCRATCH_DIR: "/home/brofrong/cloud-gaming/scratch",
};

const parse = (env: Record<string, string>) =>
  Effect.runPromise(
    Effect.result(agentConfig.parse(ConfigProvider.fromEnv({ env }))),
  );

const ok = async (env: Record<string, string>) => {
  const result = await parse(env);
  if (result._tag === "Failure") throw new Error(String(result.failure));
  return result.success;
};

const error = async (env: Record<string, string>) => {
  const result = await parse(env);
  if (result._tag === "Success") throw new Error("expected a config error");
  return result.failure.message;
};

describe("agentConfig roles", () => {
  it("defaults to a worker without an install scratch dir", async () => {
    const config = await ok(base);
    expect(config.roles).toEqual(["worker"]);
    expect(config.installScratchDir).toEqual(Option.none());
  });

  it("reads comma-separated roles and the install scratch dir", async () => {
    const config = await ok({
      ...base,
      ROLES: " worker , gamestore,worker",
      INSTALL_SCRATCH_DIR: "/raid/cloud-gaming/install-scratch",
    });
    expect(config.roles).toEqual(["worker", "gamestore"]);
    expect(config.installScratchDir).toEqual(
      Option.some("/raid/cloud-gaming/install-scratch"),
    );
  });

  it("gamestore without INSTALL_SCRATCH_DIR is a config error", async () => {
    expect(await error({ ...base, ROLES: "gamestore" })).toContain(
      "INSTALL_SCRATCH_DIR",
    );
  });

  it("unknown or empty roles are a config error", async () => {
    expect(await error({ ...base, ROLES: "worker,builder" })).toContain(
      "builder",
    );
    expect(await error({ ...base, ROLES: " , " })).toContain("ROLES");
  });

  it("install scratch must not share a directory tree with session scratch", async () => {
    for (const dir of [
      base.SCRATCH_DIR,
      `${base.SCRATCH_DIR}/install`,
      "/home/brofrong/cloud-gaming",
    ])
      expect(
        await error({
          ...base,
          ROLES: "worker,gamestore",
          INSTALL_SCRATCH_DIR: dir as string,
        }),
      ).toContain("INSTALL_SCRATCH_DIR");
    // Общий префикс имени — не вложенность.
    await ok({
      ...base,
      ROLES: "gamestore",
      INSTALL_SCRATCH_DIR: `${base.SCRATCH_DIR}-install`,
    });
  });

  it("session scratch must not share a directory tree with the library or the Steam client", async () => {
    const cases: Array<[string, string]> = [
      ["/raid/cloud-gaming/library", "LIBRARY_DIR"],
      ["/raid/cloud-gaming/library/steamapps", "LIBRARY_DIR"],
      ["/raid/cloud-gaming", "LIBRARY_DIR"],
      ["/raid/cloud-gaming/steam-client", "STEAM_CLIENT_DIR"],
      ["/raid/cloud-gaming/steam-client/scratch", "STEAM_CLIENT_DIR"],
      ["/", "LIBRARY_DIR"],
    ];
    // Любой агент, не только gamestore: уборка слоёв сессий — тоже `rm -rf` от root.
    for (const [dir, other] of cases)
      expect(await error({ ...base, SCRATCH_DIR: dir })).toContain(
        `SCRATCH_DIR must not be ${other}`,
      );
  });

  it("install scratch must not share a directory tree with the library or the Steam client", async () => {
    const cases: Array<[string, string]> = [
      ["/raid/cloud-gaming/library", "LIBRARY_DIR"],
      ["/raid/cloud-gaming/library/steamapps", "LIBRARY_DIR"],
      ["/raid/cloud-gaming", "LIBRARY_DIR"],
      ["/raid/cloud-gaming/steam-client", "STEAM_CLIENT_DIR"],
      ["/raid/cloud-gaming/steam-client/install", "STEAM_CLIENT_DIR"],
    ];
    for (const [dir, other] of cases)
      expect(
        await error({
          ...base,
          ROLES: "worker,gamestore",
          INSTALL_SCRATCH_DIR: dir,
        }),
      ).toContain(`INSTALL_SCRATCH_DIR must not be ${other}`);
    // Раскладка brofrong: соседние каталоги на одной ФС.
    const config = await ok({
      ...base,
      ROLES: "worker,gamestore",
      INSTALL_SCRATCH_DIR: "/raid/cloud-gaming/install-scratch",
    });
    expect(config.installScratchDir).toEqual(
      Option.some("/raid/cloud-gaming/install-scratch"),
    );
  });
});

describe("agentConfig GAMES_DIR", () => {
  it("not given — Option.none", async () => {
    expect((await ok(base)).gamesDir).toEqual(Option.none());
  });

  it("given — Option.some", async () => {
    const config = await ok({
      ...base,
      GAMES_DIR: "/raid/cloud-gaming/games",
    });
    expect(config.gamesDir).toEqual(Option.some("/raid/cloud-gaming/games"));
  });

  it("must not share a directory tree with the session scratch", async () => {
    for (const dir of [base.SCRATCH_DIR, `${base.SCRATCH_DIR}/games`])
      expect(await error({ ...base, GAMES_DIR: dir as string })).toContain(
        "GAMES_DIR must not be SCRATCH_DIR",
      );
  });

  it("must not share a directory tree with the install scratch", async () => {
    expect(
      await error({
        ...base,
        ROLES: "worker,gamestore",
        INSTALL_SCRATCH_DIR: "/raid/cloud-gaming/install-scratch",
        GAMES_DIR: "/raid/cloud-gaming/install-scratch/games",
      }),
    ).toContain("GAMES_DIR must not be INSTALL_SCRATCH_DIR");
  });
});

describe("agentConfig SHARED_LIBRARY_DIR", () => {
  it("not given or empty — Option.none", async () => {
    expect((await ok(base)).sharedLibraryDir).toEqual(Option.none());
    expect(
      (await ok({ ...base, SHARED_LIBRARY_DIR: "" })).sharedLibraryDir,
    ).toEqual(Option.none());
  });

  it("given — Option.some", async () => {
    const config = await ok({
      ...base,
      SHARED_LIBRARY_DIR: "/srv/cg/shared-library",
    });
    expect(config.sharedLibraryDir).toEqual(
      Option.some("/srv/cg/shared-library"),
    );
  });

  it("rejects paths that would break the overlay lowerdir option", async () => {
    for (const dir of ["srv/cg", "/srv/cg:/etc", "/srv/cg,x"])
      expect(await error({ ...base, SHARED_LIBRARY_DIR: dir })).toContain(
        "SHARED_LIBRARY_DIR",
      );
  });

  it("must not share a directory tree with the session or install scratch", async () => {
    for (const dir of [base.SCRATCH_DIR, `${base.SCRATCH_DIR}/shared`])
      expect(
        await error({ ...base, SHARED_LIBRARY_DIR: dir as string }),
      ).toContain("SHARED_LIBRARY_DIR must not be SCRATCH_DIR");
    expect(
      await error({
        ...base,
        ROLES: "worker,gamestore",
        INSTALL_SCRATCH_DIR: "/raid/cloud-gaming/install-scratch",
        SHARED_LIBRARY_DIR: "/raid/cloud-gaming/install-scratch/shared",
      }),
    ).toContain("SHARED_LIBRARY_DIR must not be INSTALL_SCRATCH_DIR");
  });
});

describe("agentConfig MIN_FREE_GB", () => {
  it("defaults to 20 GB and reads a non-negative integer", async () => {
    expect((await ok(base)).minFreeGb).toBe(20);
    expect((await ok({ ...base, MIN_FREE_GB: "5" })).minFreeGb).toBe(5);
    expect((await ok({ ...base, MIN_FREE_GB: "0" })).minFreeGb).toBe(0);
    expect(await error({ ...base, MIN_FREE_GB: "-1" })).toContain(
      "MIN_FREE_GB",
    );
    expect(await error({ ...base, MIN_FREE_GB: "lots" })).toContain(
      "MIN_FREE_GB",
    );
  });
});

describe("agentConfig agentCommit", () => {
  it("defaults to unknown", async () => {
    expect((await ok(base)).agentCommit).toBe("unknown");
  });

  it("reads CG_COMMIT; empty is unknown", async () => {
    expect((await ok({ ...base, CG_COMMIT: "abc1234" })).agentCommit).toBe(
      "abc1234",
    );
    expect((await ok({ ...base, CG_COMMIT: " " })).agentCommit).toBe("unknown");
  });
});

describe("agentConfig cgVersion", () => {
  it("defaults to dev", async () => {
    expect((await ok(base)).cgVersion).toBe("dev");
  });

  it("reads CG_VERSION", async () => {
    expect((await ok({ ...base, CG_VERSION: "1.2.3" })).cgVersion).toBe(
      "1.2.3",
    );
  });
});

describe("agentConfig WORKER_TOKEN", () => {
  it("accepts the cgw_ token format", async () => {
    const config = await ok(base);
    expect(config.workerToken).toBeDefined();
  });

  it("rejects WORKER_TOKEN without cgw_ prefix", async () => {
    expect(await error({ ...base, WORKER_TOKEN: "a".repeat(47) })).toContain(
      "WORKER_TOKEN",
    );
  });

  it("rejects WORKER_TOKEN with the wrong length", async () => {
    expect(
      await error({ ...base, WORKER_TOKEN: `cgw_${"a".repeat(42)}` }),
    ).toContain("WORKER_TOKEN");
  });
});

describe("orchestratorHttpBase", () => {
  it("maps wss and ws", () => {
    expect(orchestratorHttpBase("wss://h/agent")).toBe("https://h");
    expect(orchestratorHttpBase("ws://h:3001/agent")).toBe("http://h:3001");
  });
});

describe("agentConfig GBM allocator", () => {
  // compose.worker.yaml передаёт `${GBM_ALLOCATOR_PATH:-}`: пустая строка, когда GBM-бэкенд
  // подкладывает сам nvidia-container-toolkit (Ubuntu, драйвер 595) — без bind-монтирований.
  it("empty GBM_ALLOCATOR_PATH means no GBM binds", async () => {
    const config = await ok({ ...base, GBM_ALLOCATOR_PATH: "" });
    expect(config.gbmAllocatorPath).toEqual(Option.none());
  });

  it("reads GBM_ALLOCATOR_PATH", async () => {
    const config = await ok({ ...base, GBM_ALLOCATOR_PATH: "/usr/lib/x.so" });
    expect(config.gbmAllocatorPath).toEqual(Option.some("/usr/lib/x.so"));
  });
});
