// Общие уточнения чисел для схем админки.
import { Schema } from "effect";

export const NonNegativeInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** Целое в диапазоне, инклюзивно с обеих сторон (как в `tariffs.ts`). */
export const IntBetween = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));
