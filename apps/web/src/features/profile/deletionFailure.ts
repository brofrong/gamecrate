import type {
  DeletionBlocked,
  DeletionMailFailed,
  DeletionNotConfirmed,
} from "@cg/rpc";
import { Cause, Option } from "effect";

type KnownFailure = DeletionBlocked | DeletionMailFailed | DeletionNotConfirmed;

const FALLBACK = "Не получилось, попробуйте ещё раз";

const TEXTS = {
  session: "Сначала завершите игру: пока она идёт, сервер пишет сохранения.",
  install: "Сначала дождитесь конца установки игры или отмените её.",
  wrong: "Неверный код",
  expired: "Код больше не действует, отправьте новый",
} as const;

const isKnown = (error: { readonly _tag: string }): error is KnownFailure =>
  error._tag === "DeletionBlocked" ||
  error._tag === "DeletionMailFailed" ||
  error._tag === "DeletionNotConfirmed";

/** `reason` — причина отказа сервера, `null` — письмо или сеть. */
export const deletionFailure = (
  cause: Cause.Cause<{ readonly _tag: string }>,
): { readonly reason: keyof typeof TEXTS | null; readonly text: string } => {
  const error = Option.getOrUndefined(Cause.findErrorOption(cause));
  if (error === undefined || !isKnown(error))
    return { reason: null, text: FALLBACK };
  if (error._tag === "DeletionMailFailed")
    return {
      reason: null,
      text: "Не удалось отправить письмо, попробуйте позже",
    };
  return { reason: error.reason, text: TEXTS[error.reason] };
};
