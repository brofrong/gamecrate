import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const image = join(import.meta.dir, "../../../../images/session");
const script = join(image, "labwc/autostart");

let dir: string;

const fake = (name: string, body: string) => {
  const path = join(dir, "bin", name);
  writeFileSync(path, `#!/bin/bash\n${body}\n`);
  chmodSync(path, 0o755);
};

const log = (name: string) => {
  const path = join(dir, name);
  return existsSync(path) ? readFileSync(path, "utf8").trim() : undefined;
};

/** Обои и игра идут в фоне: ждём их следа, а не выхода автостарта. */
const waitFor = async (name: string) => {
  for (let i = 0; i < 200 && !log(name); i++) await Bun.sleep(10);
  return log(name);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cg-autostart-"));
  mkdirSync(join(dir, "bin"));
  fake("dbus-send", "exit 0");
  fake(
    "swaybg",
    `echo "$*|\${LD_PRELOAD-unset}" > "${join(dir, "part")}"; mv "${join(dir, "part")}" "${join(dir, "wallpaper")}"`,
  );
  fake(
    "cg-launch",
    `echo "\${LD_PRELOAD-unset}|$DBUS_SESSION_BUS_ADDRESS" > "${join(dir, "launch")}"`,
  );
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const autostart = (env: Record<string, string> = {}) =>
  Bun.spawnSync(["/bin/sh", script], {
    stdout: "ignore",
    stderr: "ignore",
    env: {
      PATH: `${join(dir, "bin")}:/usr/bin:/bin`,
      XDG_RUNTIME_DIR: dir,
      CG_LAUNCH: join(dir, "bin", "cg-launch"),
      ...env,
    },
  });

const launched = () => `unset|unix:path=${dir}/bus`;

describe("the labwc autostart", () => {
  it("shows the wallpaper and launches the game", async () => {
    autostart();
    expect(await waitFor("wallpaper")).toBe(
      "-m fill -i /usr/local/share/cg-wallpaper.png|unset",
    );
    expect(await waitFor("launch")).toBe(launched());
  });

  it("draws the picture that the image ships", () => {
    const installed = /^COPY .*wallpaper\/wallpaper\.png (\S+)$/m.exec(
      readFileSync(join(image, "Dockerfile"), "utf8"),
    )?.[1];
    expect(installed).toBe("/usr/local/share/cg-wallpaper.png");
    // Подпись PNG и размер из IHDR.
    const png = readFileSync(join(image, "wallpaper/wallpaper.png"));
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1920, 1080]);
  });

  it("keeps the gamepad interposer for the game only", async () => {
    // Несуществующая библиотека: загрузчик Linux о ней лишь предупреждает.
    autostart({ LD_PRELOAD: "/nonexistent/interposer.so" });
    expect(await waitFor("wallpaper")).toEndWith("|unset");
    expect(await waitFor("launch")).toStartWith("/nonexistent/interposer.so|");
  });

  it("installs games without the wallpaper", async () => {
    autostart({ CG_MODE: "install" });
    expect(await waitFor("launch")).toBe(launched());
    await Bun.sleep(100);
    expect(log("wallpaper")).toBeUndefined();
  });

  it("launches the game when the wallpaper crashes, hangs or is missing", async () => {
    for (const broken of ["exit 1", "exec sleep 2"]) {
      fake("swaybg", broken);
      autostart();
      expect(await waitFor("launch")).toBe(launched());
      rmSync(join(dir, "launch"));
    }
    rmSync(join(dir, "bin", "swaybg"));
    autostart();
    expect(await waitFor("launch")).toBe(launched());
  });

  it("does not wait for the session bus to show the wallpaper", async () => {
    fake(
      "dbus-send",
      `for _ in $(seq 100); do [ -e "${join(dir, "wallpaper")}" ] && exit 0; sleep 0.02; done; echo late > "${join(dir, "late")}"`,
    );
    autostart();
    expect(await waitFor("launch")).toBe(launched());
    expect(log("late")).toBeUndefined();
  });
});
