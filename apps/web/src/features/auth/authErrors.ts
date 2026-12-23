// Коды — от Better Auth и наших хуков на `/unlink-account` и `sendEmailCode`.
import { MAX_NAME_LENGTH } from "@cg/rpc";
import { currentBrand } from "@/brands";

const messages = (name: string): Record<string, string> => ({
  STEAM_ACCOUNT_ALREADY_LINKED: "Этот Steam уже привязан к другому аккаунту",
  ACCOUNT_ALREADY_LINKED_TO_DIFFERENT_USER: `Этот аккаунт уже привязан к другому пользователю ${name}`,
  LAST_LOGIN_METHOD: "Нельзя отвязать последний способ входа",
  INVALID_NAME: `Имя — от 1 до ${MAX_NAME_LENGTH} символов`,
  INVALID_OTP: "Неверный код",
  OTP_EXPIRED: "Код устарел, отправь новый",
  TOO_MANY_ATTEMPTS: "Слишком много попыток, запроси новый код",
  MAIL_FAILED: "Не удалось отправить письмо, попробуй позже",
  // Better Auth пускает к отвязке только с сессией младше суток (`freshAge`).
  SESSION_NOT_FRESH: "Для этого войди заново: выйди и зайди снова",
  // Вход в приложение через браузер: токен из ссылки gamecrate:// устарел или уже использован.
  DESKTOP_TOKEN: "Ссылка входа устарела — войдите ещё раз",
});

const FALLBACK = "Провайдер не подтвердил вход, попробуй ещё раз";

/** `name` — название витрины; вне React берётся с `data-brand` страницы. */
export const authErrorMessage = (
  code: string | undefined,
  name: string = currentBrand().name,
): string => (code && messages(name)[code]) || FALLBACK;
