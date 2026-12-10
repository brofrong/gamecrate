// Секреты «Ссылки на сессию» не логируются.
import { randomBytes } from "node:crypto";
import { sha256Hex } from "@cg/db";
import { SHARE_CODE_ALPHABET, SHARE_CODE_LENGTH } from "@cg/rpc";

export { sha256Hex };

/**
 * `sessions.stream_token`: формат как у `streamMasterToken()` агента, но секрет свой.
 * Отдаётся только владельцу и только при `stream_protected`; главный ключ Selkies api не видит.
 */
export const newStreamToken = (): string =>
  randomBytes(24).toString("base64url");

/** В БД — только `sha256Hex` (`session_guests.secret_hash`). */
export const newGuestSecret = (): string =>
  randomBytes(32).toString("base64url");

/**
 * `sessions.share_code`; отбор без модульного смещения, как `newEnrollCode()`
 * (`packages/db/src/workerTokens.ts`). Подбор кода сдерживает `ShareMissLimiter`.
 */
export const newShareCode = (): string => {
  const limit =
    Math.floor(256 / SHARE_CODE_ALPHABET.length) * SHARE_CODE_ALPHABET.length;
  let code = "";
  while (code.length < SHARE_CODE_LENGTH) {
    for (const byte of randomBytes(SHARE_CODE_LENGTH - code.length)) {
      if (byte >= limit) continue;
      code += SHARE_CODE_ALPHABET[byte % SHARE_CODE_ALPHABET.length];
      if (code.length === SHARE_CODE_LENGTH) break;
    }
  }
  return code;
};
