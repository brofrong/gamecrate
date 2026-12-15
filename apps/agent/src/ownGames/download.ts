// Скачивание пакета по подписанной ссылке. Ссылка — секрет (подпись S3): её нет
// ни в аргументах процессов, ни в логах, ни в причинах ошибок.
import { type FileHandle, open } from "node:fs/promises";
import { Effect, Redacted } from "effect";
import { PlaceError } from "./archive";

/** Ни байта за это время — загрузка зависла: иначе копия ждала бы вечно. */
const STALL_MS = 60_000;

const CORRUPT = "Пакет повреждён: размер/хеш не совпал";

class Corrupt extends Error {}

/** Только код или имя ошибки: в `message` fetch бывает адрес. */
const failure = (error: unknown) => {
  if (error instanceof Corrupt) return new PlaceError({ reason: CORRUPT });
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String(error.code)
      : error instanceof Error
        ? error.name
        : "ошибка";
  return new PlaceError({ reason: `Не удалось скачать пакет: ${code}` });
};

const stream = (
  url: Redacted.Redacted<string>,
  file: FileHandle,
  expected: { readonly sizeBytes: number; readonly sha256: string },
) =>
  Effect.tryPromise({
    try: async (signal) => {
      const stall = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const watch = () => {
        clearTimeout(timer);
        timer = setTimeout(() => stall.abort(), STALL_MS);
      };
      watch();
      try {
        const response = await fetch(Redacted.value(url), {
          signal: AbortSignal.any([signal, stall.signal]),
          redirect: "error",
        });
        if (!response.ok || response.body === null) {
          await response.body?.cancel();
          throw Object.assign(new Error("http"), {
            code: `HTTP ${response.status}`,
          });
        }
        const hasher = new Bun.CryptoHasher("sha256");
        let size = 0;
        for await (const chunk of response.body) {
          watch();
          size += chunk.byteLength;
          if (size > expected.sizeBytes) throw new Corrupt();
          hasher.update(chunk);
          await file.write(chunk);
        }
        if (
          size !== expected.sizeBytes ||
          hasher.digest("hex") !== expected.sha256
        )
          throw new Corrupt();
      } catch (error) {
        if (stall.signal.aborted && !signal.aborted)
          throw Object.assign(new Error("stall"), {
            code: `нет данных ${STALL_MS / 1000} с`,
          });
        throw error;
      } finally {
        clearTimeout(timer);
      }
    },
    catch: failure,
  });

/**
 * Файл открывается до загрузки и закрывается при любом исходе: прерванный
 * `open` не создаст архив уже после того, как раскладка его удалила.
 */
export const downloadVerified = (
  url: Redacted.Redacted<string>,
  dest: string,
  expected: { readonly sizeBytes: number; readonly sha256: string },
): Effect.Effect<void, PlaceError> =>
  Effect.acquireUseRelease(
    Effect.tryPromise({
      try: () => open(dest, "w", 0o644),
      catch: () =>
        new PlaceError({
          reason: "Не удалось скачать пакет: файл в scratch не создаётся",
        }),
    }),
    (file) => stream(url, file, expected),
    (file) => Effect.tryPromise(() => file.close()).pipe(Effect.ignore),
  );
