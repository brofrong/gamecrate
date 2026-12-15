// Обязательные поля, не относящиеся к тесту (релей, БД, S3 и т. п.), лежат в `base`, чтобы
// `orchestratorConfig.parse` не падал раньше проверяемого поля.
import { describe, expect, it } from "bun:test";
import { ConfigProvider, Effect, Option, Redacted } from "effect";
import { orchestratorConfig } from "../src/config";

/** base64 ровно 32 байт — формат `PROFILE_KEY`/`SEED_KEY` (`base64Key32` в config.ts). */
const key32 = (byte: number) => Buffer.alloc(32, byte).toString("base64");

const base = {
  DATABASE_URL: "postgres://unused",
  ORCHESTRATOR_PUBLIC_URL: "https://game.example.ru",
  RELAY_SECRET: "test-relay-secret-test-relay-secret-0001",
  S3_PUBLIC_ENDPOINT: "https://s3.example.ru",
  S3_ACCESS_KEY: "test-s3-access",
  S3_SECRET_KEY: "test-s3-secret",
  PROFILE_KEY: key32(2),
  SEED_KEY: key32(1),
};

const parse = (env: Record<string, string>) =>
  orchestratorConfig.parse(ConfigProvider.fromUnknown(env));

describe("orchestratorConfig — Selectel", () => {
  it("no selectel env → none", async () => {
    const config = await Effect.runPromise(parse(base));
    expect(Option.isNone(config.selectel)).toBe(true);
  });

  it("password set → Password credentials", async () => {
    const config = await Effect.runPromise(
      parse({
        ...base,
        SELECTEL_ACCOUNT_ID: "123",
        SELECTEL_PROJECT_ID: "proj-1",
        SELECTEL_USERNAME: "cg-autoscaler",
        SELECTEL_PASSWORD: "s3cr3t",
      }),
    );
    expect(Option.isSome(config.selectel)).toBe(true);
    if (!Option.isSome(config.selectel)) return;
    const credentials = config.selectel.value;
    expect(credentials._tag).toBe("Password");
    if (credentials._tag !== "Password") return;
    expect(credentials.accountId).toBe("123");
    expect(credentials.projectId).toBe("proj-1");
    expect(credentials.username).toBe("cg-autoscaler");
    expect(Redacted.value(credentials.password)).toBe("s3cr3t");
  });

  it("token only → Token credentials", async () => {
    const config = await Effect.runPromise(
      parse({
        ...base,
        SELECTEL_TOKEN: "tok-1",
        SELECTEL_PROJECT_ID: "proj-1",
      }),
    );
    expect(Option.isSome(config.selectel)).toBe(true);
    if (!Option.isSome(config.selectel)) return;
    const credentials = config.selectel.value;
    expect(credentials._tag).toBe("Token");
    if (credentials._tag !== "Token") return;
    expect(Redacted.value(credentials.token)).toBe("tok-1");
    expect(credentials.projectId).toBe("proj-1");
  });

  it("username without password → config error naming SELECTEL_PASSWORD", async () => {
    const result = await Effect.runPromise(
      Effect.result(
        parse({
          ...base,
          SELECTEL_ACCOUNT_ID: "123",
          SELECTEL_PROJECT_ID: "proj-1",
          SELECTEL_USERNAME: "cg-autoscaler",
        }),
      ),
    );
    expect(result._tag).toBe("Failure");
    if (result._tag !== "Failure") return;
    expect(result.failure.message).toContain("SELECTEL_PASSWORD");
  });

  it("token without project id → config error naming SELECTEL_PROJECT_ID", async () => {
    const result = await Effect.runPromise(
      Effect.result(parse({ ...base, SELECTEL_TOKEN: "tok-1" })),
    );
    expect(result._tag).toBe("Failure");
    if (result._tag !== "Failure") return;
    expect(result.failure.message).toContain("SELECTEL_PROJECT_ID");
  });

  it("empty strings count as unset", async () => {
    const config = await Effect.runPromise(
      parse({
        ...base,
        SELECTEL_ACCOUNT_ID: "",
        SELECTEL_PROJECT_ID: "",
        SELECTEL_USERNAME: "",
        SELECTEL_PASSWORD: "",
        SELECTEL_TOKEN: "",
      }),
    );
    expect(Option.isNone(config.selectel)).toBe(true);
  });

  it("docker compose plugin path defaults to /opt/cg-bin/docker-compose", async () => {
    const defaulted = await Effect.runPromise(parse(base));
    expect(defaulted.dockerComposeBin).toBe("/opt/cg-bin/docker-compose");
    const overridden = await Effect.runPromise(
      parse({ ...base, DOCKER_COMPOSE_BIN: "/tmp/dc" }),
    );
    expect(overridden.dockerComposeBin).toBe("/tmp/dc");
  });

  it("selectel region defaults to ru-6 and can be overridden", async () => {
    const defaulted = await Effect.runPromise(parse(base));
    expect(defaulted.selectelRegion).toBe("ru-6");
    const overridden = await Effect.runPromise(
      parse({ ...base, SELECTEL_REGION: "ru-7" }),
    );
    expect(overridden.selectelRegion).toBe("ru-7");
  });

  it("install tag defaults to public url host", async () => {
    const config = await Effect.runPromise(
      parse({ ...base, ORCHESTRATOR_PUBLIC_URL: "https://game.x.ru" }),
    );
    expect(config.cloudInstallTag).toBe("game.x.ru");
  });

  it("install tag uses CLOUD_INSTALL_TAG when set and not empty", async () => {
    const withTag = await Effect.runPromise(
      parse({ ...base, CLOUD_INSTALL_TAG: "prod" }),
    );
    expect(withTag.cloudInstallTag).toBe("prod");
    const withEmptyTag = await Effect.runPromise(
      parse({ ...base, CLOUD_INSTALL_TAG: "" }),
    );
    expect(withEmptyTag.cloudInstallTag).toBe("game.example.ru");
  });
});

describe("orchestratorConfig — own games bucket", () => {
  it("no keys → placement off", async () => {
    const config = await Effect.runPromise(parse(base));
    expect(Option.isNone(config.ownGamesS3)).toBe(true);
    const empty = await Effect.runPromise(
      parse({
        ...base,
        OWN_GAMES_S3_ACCESS_KEY: "",
        OWN_GAMES_S3_SECRET_KEY: "",
      }),
    );
    expect(Option.isNone(empty.ownGamesS3)).toBe(true);
  });

  it("keys set → defaults to the profile S3 public endpoint and cg-own-games", async () => {
    const config = await Effect.runPromise(
      parse({
        ...base,
        OWN_GAMES_S3_ACCESS_KEY: "own-access",
        OWN_GAMES_S3_SECRET_KEY: "own-secret",
      }),
    );
    if (!Option.isSome(config.ownGamesS3)) throw new Error("expected Some");
    const { accessKey, secretKey, ...rest } = config.ownGamesS3.value;
    expect(rest).toEqual({
      publicEndpoint: "https://s3.example.ru",
      endpoint: "http://cg-rustfs:9000",
      bucket: "cg-own-games",
    });
    expect(Redacted.value(accessKey)).toBe("own-access");
    expect(Redacted.value(secretKey)).toBe("own-secret");
  });

  it("explicit endpoints and bucket win, trailing slashes dropped", async () => {
    const config = await Effect.runPromise(
      parse({
        ...base,
        OWN_GAMES_S3_PUBLIC_ENDPOINT: "https://packages.example.ru/",
        OWN_GAMES_S3_ENDPOINT: "http://rustfs:9000/",
        OWN_GAMES_S3_BUCKET: "pkgs",
        OWN_GAMES_S3_ACCESS_KEY: "own-access",
        OWN_GAMES_S3_SECRET_KEY: "own-secret",
      }),
    );
    if (!Option.isSome(config.ownGamesS3)) throw new Error("expected Some");
    expect(config.ownGamesS3.value).toMatchObject({
      publicEndpoint: "https://packages.example.ru",
      endpoint: "http://rustfs:9000",
      bucket: "pkgs",
    });
  });

  it("one key without the other → config error", async () => {
    const result = await Effect.runPromise(
      Effect.result(parse({ ...base, OWN_GAMES_S3_ACCESS_KEY: "own-access" })),
    );
    expect(result._tag).toBe("Failure");
    if (result._tag !== "Failure") return;
    expect(result.failure.message).toContain("OWN_GAMES_S3_SECRET_KEY");
    expect(result.failure.message).not.toContain("own-access");
  });
});
