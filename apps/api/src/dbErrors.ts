// «Занято», «не найдено», «используется» определяем по нарушению ограничения
// Postgres на запись, а не отдельным предварительным `select`.
import { EffectDrizzleQueryError } from "drizzle-orm/effect-core";
import { Cause, Option } from "effect";

/**
 * Для check-then-act гонок: два параллельных запроса оба проходят
 * предварительную проверку, и только constraint на записи их различает —
 * повторная проверка обходится той же гонкой. `undefined` — не нарушение
 * уникальности или FK, обычно `Effect.die`.
 */
export const violatedConstraint = (error: unknown): string | undefined => {
  if (!(error instanceof EffectDrizzleQueryError)) return undefined;
  const sqlError = Option.getOrUndefined(
    Cause.findErrorOption(error.cause as Cause.Cause<unknown>),
  ) as { reason?: unknown } | undefined;
  const reason = sqlError?.reason as
    | { _tag?: string; constraint?: string; cause?: { constraint?: string } }
    | undefined;
  if (reason?._tag === "UniqueViolation") return reason.constraint;
  if (reason?._tag === "ConstraintError") return reason.cause?.constraint;
  return undefined;
};

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Проверяется до запроса: иначе Postgres отвечает на `uuid`-колонку ошибкой
 * разбора («invalid input syntax for type uuid»), и она ушла бы дефектом.
 */
export const isUuid = (id: string): boolean => uuidPattern.test(id);
