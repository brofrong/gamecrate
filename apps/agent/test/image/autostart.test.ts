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

/** Записать аргументы и LD_PRELOAD; через mv — чтобы тест не прочёл недописанное. */
const note = (name: string) =>
  `echo "$*|\${LD_PRELOAD-unset}" > "${join(dir, `${name}.part`)}"; mv "${join(dir, `${name}.part`)}" "${join(dir, name)}"`;

const STILL = "-m fill -i /usr/local/share/cg-wallpaper/wallpaper.png|unset";

/** Обои и игра идут в фоне: ждём их следа, а не выхода автостарта. */
const waitFor = async (name: string) => {
  for (let i = 0; i < 200 && !log(name); i++) await Bun.sleep(10);
  return log(name);
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cg-autostart-"));
  mkdirSync(join(dir, "bin"));
  fake("dbus-send", "exit 0");
  fake("cg-wallpaper", note("wallpaper"));
  fake("swaybg", note("picture"));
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
      "/usr/local/share/cg-wallpaper|unset",
    );
    expect(await waitFor("launch")).toBe(launched());
    await Bun.sleep(100);
    expect(log("picture")).toBeUndefined();
  });

  it("leaves a still picture when the animation fails or is missing", async () => {
    for (const broken of ["exit 1", "kill -SEGV $$"]) {
      fake("cg-wallpaper", broken);
      autostart();
      expect(await waitFor("picture")).toBe(STILL);
      rmSync(join(dir, "picture"));
    }
    rmSync(join(dir, "bin", "cg-wallpaper"));
    autostart({ LD_PRELOAD: "/nonexistent/interposer.so" });
    expect(await waitFor("picture")).toBe(STILL);
  });

  it("draws the layers that the image ships", () => {
    const copied =
      /^COPY (.*)(wallpaper\/\S+\.png) (\S+\.png) (\S+\.png) (\S+)$/m
        .exec(
          readFileSync(join(image, "Dockerfile"), "utf8").replaceAll(
            /\\\n\s*/g,
            "",
          ),
        )
        ?.slice(1);
    expect(copied).toEqual([
      // С --chmod=0644 каталог назначения остался бы без права входа.
      "",
      "wallpaper/wallpaper.png",
      "wallpaper/wallpaper-lit.png",
      "wallpaper/wallpaper-map.png",
      "/usr/local/share/cg-wallpaper/",
    ]);
    for (const layer of copied?.slice(1, 4) ?? []) {
      // Подпись PNG и размер из IHDR.
      const png = readFileSync(join(image, layer));
      expect(png.subarray(1, 4).toString()).toBe("PNG");
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([
        1920, 1080,
      ]);
    }
  });

  it("keeps the gamepad interposer for the game only", async () => {
    // Несуществующая библиотека: загрузчик Linux о ней лишь предупреждает.
    autostart({ LD_PRELOAD: "/nonexistent/interposer.so" });
    expect(await waitFor("wallpaper")).toEndWith("|unset");
    expect(await waitFor("launch")).toStartWith("/nonexistent/interposer.so|");
  });

  it("names the gamepad sockets where the Steam runtime still finds them", () => {
    // Рантайм Steam подменяет XDG_RUNTIME_DIR, а интерпозер без этой переменной ищет сокеты там.
    const set = readFileSync(join(image, "Dockerfile"), "utf8")
      .split("\n")
      .filter((line) => line.startsWith("ENV SELKIES_JS_SOCKET_PATH="));
    expect(set).toEqual(['ENV SELKIES_JS_SOCKET_PATH="${XDG_RUNTIME_DIR}"']);
  });

  it("installs games without the wallpaper", async () => {
    autostart({ CG_MODE: "install" });
    expect(await waitFor("launch")).toBe(launched());
    await Bun.sleep(100);
    expect(log("wallpaper")).toBeUndefined();
    expect(log("picture")).toBeUndefined();
  });

  it("launches the game when the wallpaper crashes, hangs or is missing", async () => {
    for (const broken of ["exit 1", "exec sleep 2"]) {
      fake("cg-wallpaper", broken);
      fake("swaybg", broken);
      autostart();
      expect(await waitFor("launch")).toBe(launched());
      rmSync(join(dir, "launch"));
    }
    rmSync(join(dir, "bin", "cg-wallpaper"));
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
