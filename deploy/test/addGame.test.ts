import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Проверки deploy/add-game.sh до сборки: заглушка ssh в PATH пишет журнал вызовов и отвечает на
 * проверку доступа к главному и на `docker inspect` cg-api. Любой другой вызов (mktemp, сборка)
 * заглушка отклоняет — до них тесты доходить не должны.
 */
const script = join(import.meta.dir, "../add-game.sh");

interface Sandbox {
  readonly dir: string;
  readonly bin: string;
  readonly log: string;
  readonly rom: string;
}

let sandbox: Sandbox;

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), "cg-add-game-"));
  sandbox = {
    dir,
    bin: join(dir, "bin"),
    log: join(dir, "ssh.log"),
    rom: join(dir, "rom.z64"),
  };
  mkdirSync(sandbox.bin);
  writeFileSync(sandbox.log, "");
  writeFileSync(sandbox.rom, "не ROM");
  const ssh = join(sandbox.bin, "ssh");
  writeFileSync(
    ssh,
    `#!/usr/bin/env bash
printf '%s\\n' "$*" >>"${sandbox.log}"
case "$*" in
  *"docker inspect -f"*) echo "\${API_RUNNING:-true}" ;;
  *" true") exit "\${MAIN_SSH_RC:-0}" ;;
  *) exit 99 ;;
esac
`,
  );
  chmodSync(ssh, 0o755);
});

afterEach(() => {
  rmSync(sandbox.dir, { recursive: true, force: true });
});

const run = (args: ReadonlyArray<string>, env: Record<string, string> = {}) => {
  const result = Bun.spawnSync(["bash", script, ...args], {
    env: {
      ...process.env,
      PATH: `${sandbox.bin}:${process.env.PATH ?? ""}`,
      ...env,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: result.exitCode,
    stderr: result.stderr.toString(),
    calls: readFileSync(sandbox.log, "utf8").split("\n").filter(Boolean),
  };
};

describe("add-game.sh до сборки", () => {
  it("rejects a bad slug without touching hosts", () => {
    const r = run(["../soh", "--input", `rom=${sandbox.rom}`]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("slug");
    expect(r.calls).toEqual([]);
  });

  it("rejects a --main that would break the remote command", () => {
    const r = run([
      "soh",
      "--input",
      `rom=${sandbox.rom}`,
      "--main",
      "srv5;rm",
    ]);
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("--main");
    expect(r.calls).toEqual([]);
  });

  it("asks for every input from build.json", () => {
    const missing = run(["soh"]);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toContain("не хватает входных файлов: rom");

    const unknown = run([
      "soh",
      "--input",
      `rom=${sandbox.rom}`,
      "--input",
      `bios=${sandbox.rom}`,
    ]);
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toContain("--input bios: такого входа нет");

    const twice = run([
      "soh",
      "--input",
      `rom=${sandbox.rom}`,
      "--input",
      `rom=${sandbox.rom}`,
    ]);
    expect(twice.code).toBe(1);
    expect(twice.stderr).toContain("передан дважды");

    const absent = run(["soh", "--input", `rom=${sandbox.dir}/нет.z64`]);
    expect(absent.code).toBe(1);
    expect(absent.stderr).toContain("нет файла");
    expect([
      ...missing.calls,
      ...unknown.calls,
      ...twice.calls,
      ...absent.calls,
    ]).toEqual([]);
  });

  it("stops before the build when the build host cannot ssh to main", () => {
    const r = run(["soh", "--input", `rom=${sandbox.rom}`], {
      MAIN_SSH_RC: "255",
    });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("--forward-agent");
    expect(r.calls).toEqual([
      "brofrong ssh -o BatchMode=yes -o ConnectTimeout=15 srv5 true",
    ]);
  });

  it("forwards the agent and uses the given hosts for the check", () => {
    const r = run(
      [
        "soh",
        "--input",
        `rom=${sandbox.rom}`,
        "--host",
        "builder",
        "--main",
        "root@main.example",
        "--forward-agent",
      ],
      { MAIN_SSH_RC: "255" },
    );
    expect(r.code).toBe(1);
    expect(r.calls).toEqual([
      "-A builder ssh -o BatchMode=yes -o ConnectTimeout=15 root@main.example true",
    ]);
  });

  it("stops before the build when cg-api is not running on main", () => {
    const r = run(["soh", "--input", `rom=${sandbox.rom}`], {
      API_RUNNING: "false",
    });
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("не запущен cg-api");
    expect(r.calls).toHaveLength(2);
    expect(r.calls[1]).toContain(
      "docker inspect -f '{{.State.Running}}' cg-api",
    );
  });
});
