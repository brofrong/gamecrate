// Формат зашифрованного профиля: `CGP1` (4 байта ASCII) + IV (12 байт) +
// AES-256-GCM(gzip(tar)) с тегом аутентификации в конце шифротекста.
import { Effect, Redacted, Schema } from "effect";

export const PROFILE_MAGIC = "CGP1";
const MAGIC_BYTES = new TextEncoder().encode(PROFILE_MAGIC);
/** 96 бит — рекомендация NIST для AES-GCM. */
const IV_LENGTH = 12;
export const PROFILE_KEY_LENGTH = 32;

/** Чужой ключ проявляется так же, как повреждение: не сходится тег AES-GCM. */
export class ProfileCorrupt extends Schema.TaggedError<ProfileCorrupt>()(
  "ProfileCorrupt",
  { reason: Schema.String },
) {}

export class ProfileKeyInvalid extends Schema.TaggedError<ProfileKeyInvalid>()(
  "ProfileKeyInvalid",
  { reason: Schema.String },
) {}

/** Значение ключа никогда не попадает в ошибку. */
export const importProfileKey = (
  base64: Redacted.Redacted<string>,
): Effect.Effect<CryptoKey, ProfileKeyInvalid> =>
  Effect.gen(function* () {
    const raw = new Uint8Array(Buffer.from(Redacted.value(base64), "base64"));
    if (raw.length !== PROFILE_KEY_LENGTH)
      return yield* Effect.fail(
        new ProfileKeyInvalid({
          reason: `ожидается ${PROFILE_KEY_LENGTH} байт, получено ${raw.length}`,
        }),
      );
    return yield* Effect.tryPromise({
      try: () =>
        crypto.subtle.importKey("raw", raw, "AES-GCM", false, [
          "encrypt",
          "decrypt",
        ]),
      catch: () =>
        new ProfileKeyInvalid({ reason: "не удалось импортировать ключ" }),
    });
  });

const isGzip = (bytes: Uint8Array) => bytes[0] === 0x1f && bytes[1] === 0x8b;

/** Новый образ сессии сжимает архив сам, прежний отдаёт просто tar. */
export const sealProfile = (
  archive: Uint8Array,
  key: CryptoKey,
): Effect.Effect<Uint8Array> =>
  Effect.promise(async () => {
    // Не `new Uint8Array(archive)`: это копия архива до 1 ГиБ. Приведение только для TS —
    // `archive` на деле всегда `Uint8Array<ArrayBuffer>`, без `SharedArrayBuffer`.
    const bytes = archive as Uint8Array<ArrayBuffer>;
    const gzipped = isGzip(bytes) ? bytes : Bun.gzipSync(bytes);
    const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH));
    const ciphertext = new Uint8Array(
      await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, gzipped),
    );
    const blob = new Uint8Array(
      MAGIC_BYTES.length + iv.length + ciphertext.length,
    );
    blob.set(MAGIC_BYTES, 0);
    blob.set(iv, MAGIC_BYTES.length);
    blob.set(ciphertext, MAGIC_BYTES.length + iv.length);
    return blob;
  });

/** Отдаёт gzip: Docker распаковывает его сам, а в памяти агента лежит только сжатое. */
export const openProfile = (
  blob: Uint8Array,
  key: CryptoKey,
): Effect.Effect<Uint8Array, ProfileCorrupt> =>
  Effect.gen(function* () {
    const headerLength = MAGIC_BYTES.length + IV_LENGTH;
    if (blob.length <= headerLength)
      return yield* Effect.fail(
        new ProfileCorrupt({ reason: "объект короче заголовка" }),
      );
    const magic = blob.subarray(0, MAGIC_BYTES.length);
    const magicOk = MAGIC_BYTES.every((byte, index) => magic[index] === byte);
    if (!magicOk)
      return yield* Effect.fail(
        new ProfileCorrupt({ reason: "неверная сигнатура" }),
      );
    const iv = blob.subarray(MAGIC_BYTES.length, headerLength);
    // Вид без копии (шифротекст до 1 ГиБ): `crypto.subtle.decrypt` уважает
    // byteOffset/byteLength. Приведение только для TS, как в `sealProfile`.
    const ciphertext = blob.subarray(headerLength);
    const gzipped = yield* Effect.tryPromise({
      try: () =>
        crypto.subtle.decrypt(
          { name: "AES-GCM", iv: new Uint8Array(iv) },
          key,
          ciphertext as Uint8Array<ArrayBuffer>,
        ),
      catch: () =>
        new ProfileCorrupt({ reason: "не удалось расшифровать (AES-GCM)" }),
    });
    return new Uint8Array(gzipped);
  });

/** Docker отдаёт файл одной записью ustar; иное — `ProfileCorrupt`. */
export const extractSingleFile = (
  tar: Uint8Array,
  name: string,
): Effect.Effect<Uint8Array, ProfileCorrupt> =>
  Effect.suspend(() => {
    const HEADER_SIZE = 512;
    const NAME_LENGTH = 100;
    const SIZE_FIELD_OFFSET = 124;
    const SIZE_FIELD_LENGTH = 12;
    const TYPEFLAG_OFFSET = 156;
    const corrupt = (reason: string) =>
      Effect.fail(new ProfileCorrupt({ reason: `tar: ${reason}` }));
    if (tar.length < HEADER_SIZE) return corrupt("archive shorter than header");
    const decoder = new TextDecoder();
    const typeflag = tar[TYPEFLAG_OFFSET] ?? 0;
    if (typeflag !== 0 && typeflag !== "0".charCodeAt(0))
      return corrupt(
        `entry is not a regular file (typeflag ${JSON.stringify(String.fromCharCode(typeflag))})`,
      );
    const entry = decoder
      .decode(tar.subarray(0, NAME_LENGTH))
      .replace(/\0.*$/s, "");
    if (entry !== name && !entry.endsWith(`/${name}`))
      return corrupt(
        `unexpected entry ${JSON.stringify(entry)}, want ${JSON.stringify(name)}`,
      );
    const sizeText = decoder
      .decode(
        tar.subarray(SIZE_FIELD_OFFSET, SIZE_FIELD_OFFSET + SIZE_FIELD_LENGTH),
      )
      .replace(/\0/g, "")
      .trim();
    const size = Number.parseInt(sizeText, 8);
    if (!/^[0-7]+$/.test(sizeText) || !Number.isSafeInteger(size))
      return corrupt(`invalid size field ${JSON.stringify(sizeText)}`);
    if (HEADER_SIZE + size > tar.length)
      return corrupt(`truncated: ${size} bytes declared`);
    return Effect.succeed(tar.subarray(HEADER_SIZE, HEADER_SIZE + size));
  });

interface TarOwner {
  readonly uid: number;
  readonly gid: number;
  /** Время изменения, секунды Unix. */
  readonly mtime: number;
}

const tarHeader = (
  name: string,
  typeflag: "0" | "5",
  size: number,
  mode: number,
  owner: TarOwner,
): Uint8Array => {
  const encoder = new TextEncoder();
  const nameBytes = encoder.encode(name);
  if (nameBytes.length > 100 || /[^\x20-\x7e]/.test(name))
    throw new Error(`tar entry name not supported: ${JSON.stringify(name)}`);
  const octal = (value: number, width: number) =>
    encoder.encode(`${value.toString(8).padStart(width - 1, "0")}\0`);
  const header = new Uint8Array(512);
  header.set(nameBytes, 0);
  header.set(octal(mode, 8), 100);
  header.set(octal(owner.uid, 8), 108);
  header.set(octal(owner.gid, 8), 116);
  header.set(octal(size, 12), 124);
  header.set(octal(owner.mtime, 12), 136);
  header.set(encoder.encode("        "), 148);
  header[156] = typeflag.charCodeAt(0);
  header.set(encoder.encode("ustar\0"), 257);
  header.set(encoder.encode("00"), 263);
  let sum = 0;
  for (const byte of header) sum += byte;
  header.set(encoder.encode(`${sum.toString(8).padStart(6, "0")}\0 `), 148);
  return header;
};

/**
 * Для `PUT /containers/{id}/archive`: Docker распаковывает с этими владельцем и
 * правами. Запись без `data` — каталог. Пути — до 100 байт ASCII (предел ustar).
 */
export const filesTar = (
  entries: ReadonlyArray<{
    readonly path: string;
    readonly data?: Uint8Array;
    readonly mode: number;
  }>,
  options: TarOwner,
): Uint8Array => {
  const chunks: Array<Uint8Array> = [];
  for (const entry of entries) {
    const isDir = entry.data === undefined;
    const name =
      isDir && !entry.path.endsWith("/") ? `${entry.path}/` : entry.path;
    const data = entry.data ?? new Uint8Array(0);
    chunks.push(
      tarHeader(name, isDir ? "5" : "0", data.length, entry.mode, options),
    );
    if (!isDir) {
      chunks.push(data);
      const padding = Math.ceil(data.length / 512) * 512 - data.length;
      if (padding > 0) chunks.push(new Uint8Array(padding));
    }
  }
  chunks.push(new Uint8Array(1024));
  const tar = new Uint8Array(
    chunks.reduce((total, chunk) => total + chunk.length, 0),
  );
  let offset = 0;
  for (const chunk of chunks) {
    tar.set(chunk, offset);
    offset += chunk.length;
  }
  return tar;
};

export const singleFileTar = (
  name: string,
  data: Uint8Array,
  options: TarOwner & { readonly mode: number },
): Uint8Array => filesTar([{ path: name, data, mode: options.mode }], options);
