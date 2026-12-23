import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Duration, Effect } from "effect";
import {
  makeProfileCache,
  type ProfileCacheOptions,
} from "../../src/profile/profileCache";

let root: string;
let dir: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cg-profile-cache-"));
  dir = join(root, ".profiles");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const run = Effect.runPromise;
const cacheOf = (options: Omit<ProfileCacheOptions, "dir"> = {}) =>
  makeProfileCache({ dir, ...options });
const bytes = (size: number, fill = 7) => new Uint8Array(size).fill(fill);

describe("profile cache", () => {
  it("returns what was written and nothing for an unknown key", async () => {
    const cache = cacheOf();
    expect(await run(cache.read("profiles/u1/a.cgp"))).toBeUndefined();
    await run(cache.write("profiles/u1/a.cgp", bytes(16)));
    expect(await run(cache.read("profiles/u1/a.cgp"))).toEqual(bytes(16));
    expect(await run(cache.read("profiles/u1/b.cgp"))).toBeUndefined();
  });

  it("keeps files private and does not reveal the player in the name", async () => {
    await run(cacheOf().write("profiles/player-one/a.cgp", bytes(16)));
    const [name] = readdirSync(dir);
    expect(name).toMatch(/^[0-9a-f]{24}\.[0-9a-f]{40}$/);
    expect(statSync(join(dir, name!)).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });

  it("keeps only the last profile of a player", async () => {
    const cache = cacheOf();
    await run(cache.write("profiles/u1/a.cgp", bytes(16)));
    await run(cache.write("profiles/u2/a.cgp", bytes(16, 2)));
    await run(cache.write("profiles/u1/b.cgp", bytes(16, 3)));
    expect(await run(cache.read("profiles/u1/a.cgp"))).toBeUndefined();
    expect(await run(cache.read("profiles/u1/b.cgp"))).toEqual(bytes(16, 3));
    expect(await run(cache.read("profiles/u2/a.cgp"))).toEqual(bytes(16, 2));
  });

  it("forgets every copy of a deleted player and leaves the others", async () => {
    const cache = cacheOf();
    await run(cache.forget("u1"));
    await run(cache.write("profiles/u1/a.cgp", bytes(16)));
    await run(cache.write("profiles/u2/a.cgp", bytes(16, 2)));
    await run(cache.forget("u1"));
    expect(await run(cache.read("profiles/u1/a.cgp"))).toBeUndefined();
    expect(await run(cache.read("profiles/u2/a.cgp"))).toEqual(bytes(16, 2));
  });

  it("drops the least recently used copies above the size limit", async () => {
    const cache = cacheOf({ maxBytes: 40 });
    const age = (seconds: number) => {
      const at = new Date(Date.now() - seconds * 1000);
      for (const name of readdirSync(dir)) utimesSync(join(dir, name), at, at);
    };
    await run(cache.write("profiles/u1/a.cgp", bytes(16)));
    age(60);
    await run(cache.write("profiles/u2/a.cgp", bytes(16)));
    age(30);
    // Чтение продлевает жизнь копии.
    await run(cache.read("profiles/u1/a.cgp"));
    await run(cache.write("profiles/u3/a.cgp", bytes(16)));
    expect(await run(cache.read("profiles/u1/a.cgp"))).toBeDefined();
    expect(await run(cache.read("profiles/u2/a.cgp"))).toBeUndefined();
    expect(await run(cache.read("profiles/u3/a.cgp"))).toBeDefined();
  });

  it("does not store a profile larger than the whole cache", async () => {
    const cache = cacheOf({ maxBytes: 8 });
    await run(cache.write("profiles/u1/a.cgp", bytes(16)));
    expect(await run(cache.read("profiles/u1/a.cgp"))).toBeUndefined();
  });

  it("removes old copies and leftovers of interrupted writes", async () => {
    const cache = cacheOf({ maxAge: Duration.days(1) });
    await run(cache.write("profiles/u1/a.cgp", bytes(16)));
    writeFileSync(join(dir, "feed.tmp"), "x");
    const old = new Date(Date.now() - 2 * 86_400_000);
    for (const name of readdirSync(dir)) utimesSync(join(dir, name), old, old);
    await run(cache.write("profiles/u2/a.cgp", bytes(16)));
    expect(readdirSync(dir)).toHaveLength(1);
  });

  it("never fails: a broken directory means an empty cache", async () => {
    writeFileSync(dir, "not a directory");
    const cache = cacheOf();
    await run(cache.write("profiles/u1/a.cgp", bytes(16)));
    expect(await run(cache.read("profiles/u1/a.cgp"))).toBeUndefined();
    await run(cache.drop("profiles/u1/a.cgp"));
  });
});
