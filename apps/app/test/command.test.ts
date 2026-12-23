import { describe, expect, it } from "bun:test";
import { join } from "node:path";
import { type Command, parseCommand } from "../src/command";

const root = join(import.meta.dir, "../../..");

/** `command` и healthcheck сервисов на `cg-app` из compose-файла, без имени исполняемого файла. */
const composeCommands = async (file: string) => {
  const compose = Bun.YAML.parse(
    await Bun.file(join(root, "deploy", file)).text(),
  ) as {
    services: Record<
      string,
      {
        image: string;
        command?: string[];
        healthcheck?: { test: string[] };
      }
    >;
  };
  return Object.entries(compose.services)
    .filter(([, service]) => service.image.includes("/cg-app:"))
    .map(([name, service]) => ({
      name,
      command: service.command,
      healthcheck: service.healthcheck?.test,
    }));
};

const probe = (port: string) =>
  `fetch('http://localhost:'+(${port})+'/healthz').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))`;

describe("команды cg-app", () => {
  it("роли, разовые команды и healthcheck", () => {
    const cases: readonly (readonly [readonly string[], Command])[] = [
      [["api"], { kind: "api" }],
      [["orchestrator"], { kind: "orchestrator" }],
      [["agent"], { kind: "agent" }],
      [
        ["own-games", "add-version", "--slug", "soh"],
        { kind: "own-games", args: ["add-version", "--slug", "soh"] },
      ],
      [
        ["prefix-template", "440", "570"],
        { kind: "prefix-template", args: ["440", "570"] },
      ],
      [["healthcheck", "api"], { kind: "healthcheck", service: "api" }],
      [
        ["healthcheck", "orchestrator"],
        { kind: "healthcheck", service: "orchestrator" },
      ],
    ];
    for (const [argv, command] of cases)
      expect(parseCommand(argv)).toEqual(command);
  });

  it("прежние строки `bun …` из compose-файлов серверов и инструкций", () => {
    const cases: readonly (readonly [readonly string[], Command])[] = [
      [["apps/api/src/main.ts"], { kind: "api" }],
      [["apps/orchestrator/src/main.ts"], { kind: "orchestrator" }],
      [["apps/agent/src/main.ts"], { kind: "agent" }],
      [
        ["-e", probe("process.env.PORT||3000")],
        { kind: "healthcheck", service: "api" },
      ],
      [
        ["-e", probe("process.env.ORCHESTRATOR_PORT||3001")],
        { kind: "healthcheck", service: "orchestrator" },
      ],
      [
        ["apps/api/src/ownGames/cli.ts", "add-version", "--slug", "soh"],
        { kind: "own-games", args: ["add-version", "--slug", "soh"] },
      ],
      [
        ["apps/agent/src/prefixTemplateCli.ts", "440"],
        { kind: "prefix-template", args: ["440"] },
      ],
    ];
    for (const [argv, command] of cases)
      expect(parseCommand(argv)).toEqual(command);
  });

  it("остальное не запускается", () => {
    const cases: readonly (readonly string[])[] = [
      [],
      ["worker"],
      ["toString"],
      ["api", "extra"],
      ["healthcheck"],
      ["healthcheck", "agent"],
      ["-e"],
      ["-e", "process.exit(0)"],
      ["-e", probe("process.env.PORT||3000"), "extra"],
      ["--version"],
    ];
    for (const argv of cases) expect(parseCommand(argv)).toBeUndefined();
  });
});

describe("compose-файлы", () => {
  it("compose.main.yaml: api по умолчанию образа, оркестратор и оба healthcheck", async () => {
    expect(await composeCommands("compose.main.yaml")).toEqual([
      {
        name: "cg-api",
        command: undefined,
        healthcheck: ["CMD", "cg-app", "healthcheck", "api"],
      },
      {
        name: "cg-orchestrator",
        command: ["cg-app", "orchestrator"],
        healthcheck: ["CMD", "cg-app", "healthcheck", "orchestrator"],
      },
    ]);
  });

  it("compose.worker.yaml: агент", async () => {
    expect(await composeCommands("compose.worker.yaml")).toEqual([
      {
        name: "cg-agent",
        command: ["cg-app", "agent"],
        healthcheck: undefined,
      },
    ]);
  });
});
