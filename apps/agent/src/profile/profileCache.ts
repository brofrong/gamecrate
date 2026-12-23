// Копии зашифрованных профилей на диске воркера: хранилище профилей может быть далеко, а игрок
// обычно возвращается на тот же воркер. Объект по ключу не меняется, поэтому копия не устаревает.
// Сбой кэша сессию не трогает: профиль возьмут из хранилища.
import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { Duration, Effect } from "effect";

/** С точкой: такого id сессии не бывает (`isValidId`). */
export const PROFILE_CACHE_DIR = ".profiles";
export const PROFILE_CACHE_BYTES = 2 * 1024 ** 3;
export const PROFILE_CACHE_AGE = Duration.days(14);

const digest = (text: string, length: number) =>
  createHash("sha256").update(text).digest("hex").slice(0, length);

/** Игрок узнаётся по папке ключа: у него хранится только последний профиль. */
const ownerPrefix = (objectKey: string) =>
  `${digest(objectKey.slice(0, objectKey.lastIndexOf("/") + 1), 24)}.`;

const fileName = (objectKey: string) =>
  `${ownerPrefix(objectKey)}${digest(objectKey, 40)}`;

export interface ProfileCacheOptions {
  readonly dir: string;
  readonly maxBytes?: number;
  readonly maxAge?: Duration.Duration;
}

export interface ProfileCache {
  readonly read: (objectKey: string) => Effect.Effect<Uint8Array | undefined>;
  /** Прежние профили того же игрока, устаревшие и лишние по объёму копии удаляются. */
  readonly write: (
    objectKey: string,
    sealed: Uint8Array,
  ) => Effect.Effect<void>;
  readonly drop: (objectKey: string) => Effect.Effect<void>;
  /** Все копии игрока: аккаунт удалён. */
  readonly forget: (userId: string) => Effect.Effect<void>;
}

export const makeProfileCache = ({
  dir,
  maxBytes = PROFILE_CACHE_BYTES,
  maxAge = PROFILE_CACHE_AGE,
}: ProfileCacheOptions): ProfileCache => {
  const trim = async (keep: string, owner: string) => {
    const oldest = Date.now() - Duration.toMillis(maxAge);
    const files: Array<{ path: string; size: number; usedAt: number }> = [];
    for (const name of await readdir(dir)) {
      const path = join(dir, name);
      const info = await stat(path).catch(() => undefined);
      if (info === undefined) continue;
      const stale = name !== keep && name.startsWith(owner);
      if (stale || info.mtimeMs < oldest) await rm(path, { force: true });
      else files.push({ path, size: info.size, usedAt: info.mtimeMs });
    }
    files.sort((a, b) => b.usedAt - a.usedAt);
    let total = 0;
    for (const file of files) {
      total += file.size;
      if (total > maxBytes) await rm(file.path, { force: true });
    }
  };

  const quietly = <A>(what: string, action: () => Promise<A>) =>
    Effect.tryPromise(action).pipe(
      Effect.catch((error) =>
        Effect.logWarning(`Profile cache ${what} failed`, {
          error: String(error.cause),
        }).pipe(Effect.as(undefined)),
      ),
    );

  return {
    read: (objectKey) =>
      quietly("read", async () => {
        const path = join(dir, fileName(objectKey));
        const sealed = await readFile(path).catch((error: unknown) => {
          if ((error as NodeJS.ErrnoException).code === "ENOENT")
            return undefined;
          throw error;
        });
        if (sealed === undefined) return undefined;
        // Время изменения — отметка последнего использования.
        const now = new Date();
        await utimes(path, now, now);
        return new Uint8Array(sealed);
      }),
    write: (objectKey, sealed) =>
      quietly("write", async () => {
        if (sealed.byteLength > maxBytes) return;
        await mkdir(dir, { recursive: true, mode: 0o700 });
        const name = fileName(objectKey);
        const temporary = join(
          dir,
          `${ownerPrefix(objectKey)}${randomUUID()}.tmp`,
        );
        try {
          await writeFile(temporary, sealed, { mode: 0o600 });
          await rename(temporary, join(dir, name));
        } finally {
          await rm(temporary, { force: true });
        }
        await trim(name, ownerPrefix(objectKey));
      }),
    drop: (objectKey) =>
      quietly("drop", () =>
        rm(join(dir, fileName(objectKey)), { force: true }),
      ),
    forget: (userId) =>
      quietly("forget", async () => {
        const owner = ownerPrefix(`profiles/${userId}/`);
        const names = await readdir(dir).catch((error: unknown) => {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
          throw error;
        });
        for (const name of names)
          if (name.startsWith(owner))
            await rm(join(dir, name), { force: true });
      }),
  };
};
