// Генераторы секретов «Ссылки на сессию»: токен владельца для защищённого
// стрима, код ссылки, секрет гостя. Секреты никогда не логируются целиком —
// только их sha256 (гостя) хранится в БД, см. комментарии у каждой функции.
import { randomBytes } from "node:crypto";
import { sha256Hex } from "@cg/db";
import { SHARE_CODE_LENGTH } from "@cg/rpc";

export { sha256Hex };

/**
 * Токен владельца для защищённого стрима (`sessions.stream_token`): 24
 * случайных байта base64url без паддинга — как `streamMasterToken()` агента
 * (`apps/agent/src/StreamAccess.ts`), но отдельный секрет на уровне api.
 * api отдаёт его только самому владельцу (`SessionView.streamToken`), и
 * только пока `stream_protected` — Selkies-ключ (master) он никогда не видит.
 */
export const newStreamToken = (): string =>
  randomBytes(24).toString("base64url");

/**
 * Секрет гостя (его cookie, задача 8): 32 случайных байта base64url. В БД
 * хранится только `sha256Hex` этого значения (`session_guests.secret_hash`) —
 * сам секрет существует только в cookie гостя и в ответе api на вход.
 */
export const newGuestSecret = (): string =>
  randomBytes(32).toString("base64url");

const SHARE_CODE_ALPHABET =
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/**
 * Код ссылки (`sessions.share_code`): {@link SHARE_CODE_LENGTH} символов
 * base62 (`isShareCode`, `@cg/rpc`). Отбор без модульного смещения — как
 * `newEnrollCode()` (`packages/db/src/workerTokens.ts`), но со своим
 * алфавитом (62 символа, без исключений — код виден в адресе ссылки, не
 * вводится вручную).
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
