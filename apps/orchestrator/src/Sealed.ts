// Шифрование секретов оркестратора в Postgres: посевы входа Steam (`SteamLoginSeeds`) и
// refresh-токены Epic (`epic_accounts.sealed`). `sealed` — base64 от `iv ‖ tag ‖ шифротекст`,
// `iv` 12 байт (рекомендация NIST для GCM), `tag` 16 байт. `aad` — открытая, но проверяемая
// привязка к строке (например `JSON.stringify([userId, steamId])`): шифротекст, скопированный в
// чужую строку, не расшифруется.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/** Длина IV и тега GCM — часть формата `sealed`, не меняются без миграции данных. */
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

/** Зашифровать `plaintext` под `key` (32 байта, AES-256) с привязкой `aad`. */
export const seal = (
  key: Uint8Array,
  aad: string,
  plaintext: string,
): string => {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv("aes-256-gcm", key, iv, {
    authTagLength: TAG_LENGTH,
  });
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString(
    "base64",
  );
};

/**
 * Другой `key`/`aad`, чужая строка или порча данных — `undefined` без исключения:
 * что делать с нерасшифровываемым значением, решает вызывающий.
 */
export const open = (
  key: Uint8Array,
  aad: string,
  sealed: string,
): string | undefined => {
  try {
    const raw = Buffer.from(sealed, "base64");
    if (raw.length <= IV_LENGTH + TAG_LENGTH) return undefined;
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key,
      raw.subarray(0, IV_LENGTH),
      { authTagLength: TAG_LENGTH },
    );
    decipher.setAAD(Buffer.from(aad, "utf8"));
    decipher.setAuthTag(raw.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH));
    return Buffer.concat([
      decipher.update(raw.subarray(IV_LENGTH + TAG_LENGTH)),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    return undefined;
  }
};
