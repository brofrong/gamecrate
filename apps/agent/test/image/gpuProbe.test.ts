import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Обёртка пробы GPU: в контейнере её зовёт entrypoint базового образа. */
const script = join(
  import.meta.dir,
  "../../../../images/session/selkies-gpu-probe",
);

const good = "SELKIES_GPU_PRESENT=true\nSELKIES_GPU_ACCELERATED=true";
const bad = "SELKIES_GPU_PRESENT=true\nSELKIES_GPU_ACCELERATED=false";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cg-gpu-probe-"));
  // `timeout` из coreutils есть не на каждой машине разработчика.
  writeFileSync(join(dir, "timeout"), '#!/bin/bash\nshift\nexec "$@"\n');
  chmodSync(join(dir, "timeout"), 0o755);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const probe = (facts: string, options: { known?: string; exit?: number }) => {
  const real = join(dir, "real");
  writeFileSync(
    real,
    `#!/bin/bash\ncat <<'EOF'\n${facts}\nEOF\nexit ${options.exit ?? 0}\n`,
  );
  chmodSync(real, 0o755);
  const result = Bun.spawnSync(["bash", script], {
    env: {
      PATH: `${dir}:${process.env.PATH ?? "/usr/bin:/bin"}`,
      CG_GPU_PROBE: real,
      CG_GPU_FACTS_FILE: join(dir, "facts"),
      ...(options.known !== undefined && { CG_GPU_FACTS: options.known }),
    },
  });
  return {
    exitCode: result.exitCode,
    stdout: result.stdout.toString().trim(),
    stderr: result.stderr.toString().trim(),
  };
};
const saved = () =>
  existsSync(join(dir, "facts"))
    ? readFileSync(join(dir, "facts"), "utf8").trim()
    : undefined;

describe("selkies-gpu-probe", () => {
  it("runs the real probe and keeps a good answer", () => {
    expect(probe(good, {})).toMatchObject({ exitCode: 0, stdout: good });
    expect(saved()).toBe(good);
  });

  it("does not keep an answer without acceleration or a failed probe", () => {
    expect(probe(bad, {}).stdout).toBe(bad);
    expect(probe(good, { exit: 3 }).exitCode).toBe(3);
    expect(saved()).toBeUndefined();
  });

  it("prints known facts and verifies them in the background", () => {
    expect(probe(good, { known: good })).toEqual({
      exitCode: 0,
      stdout: good,
      stderr: "GPU: facts verified",
    });
    expect(probe(`${good}\nSELKIES_GPU_DRIVER=x`, { known: good }).stderr).toBe(
      "GPU: facts changed",
    );
    // Эту строку агент ищет в логе и обрывает сессию (GPU_FAILURE_LINE).
    expect(probe(bad, { known: good }).stderr).toStartWith(
      "GPU: the compositor cannot reach it",
    );
    expect(probe(good, { known: good, exit: 1 }).stderr).toStartWith(
      "GPU: the compositor cannot reach it",
    );
  });
});
