import { putPart, RequestRejected } from "./http";

export type PartPut = typeof putPart;

const PAUSES_MS = [2000, 4000, 8000, 16000];

const toHex = (buffer: ArrayBuffer) =>
  Array.from(new Uint8Array(buffer), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

const abortableSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });

/**
 * Досылает части `file`, которых нет в `done`, строго по одной: api держит часть (64 МиБ)
 * в памяти целиком, а у него 512 МБ на всё. Часть повторяется до 5 попыток; ответ, на
 * который повтор не поможет (`RequestRejected`), и отмена обрывают загрузку сразу.
 * `onProgress` — сколько байт файла уже в S3, вместе с `done`.
 */
export const uploadArchive = async (
  file: Blob,
  {
    versionId,
    partBytes,
    done,
  }: { versionId: string; partBytes: number; done: ReadonlySet<number> },
  {
    onProgress,
    onPart,
    signal,
    put = putPart,
    sleep = abortableSleep,
  }: {
    onProgress: (sentBytes: number) => void;
    onPart?: (n: number) => void;
    signal?: AbortSignal;
    put?: PartPut;
    sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  },
): Promise<void> => {
  const parts = Math.max(1, Math.ceil(file.size / partBytes));
  const sizeOf = (n: number) =>
    Math.min(partBytes, file.size - (n - 1) * partBytes);
  let sent = 0;
  for (const n of done) if (n >= 1 && n <= parts) sent += sizeOf(n);
  onProgress(sent);
  for (let n = 1; n <= parts; n++) {
    if (done.has(n)) continue;
    signal?.throwIfAborted();
    const body = file.slice((n - 1) * partBytes, n * partBytes);
    const sha256 = toHex(
      await crypto.subtle.digest("SHA-256", await body.arrayBuffer()),
    );
    for (let attempt = 0; ; attempt++) {
      try {
        await put({ versionId, n, body, sha256, signal });
        break;
      } catch (error) {
        signal?.throwIfAborted();
        const pause = PAUSES_MS[attempt];
        if (error instanceof RequestRejected || pause === undefined)
          throw error;
        await sleep(pause, signal);
      }
    }
    sent += body.size;
    onPart?.(n);
    onProgress(sent);
  }
};
