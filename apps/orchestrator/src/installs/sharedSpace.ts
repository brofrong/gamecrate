// План места под копию в общей библиотеке: чистая функция, решает `SharedLibrary.tick`.
import type { EvictionCandidate } from "@cg/db";

/** Запас свободного места, который копирование не занимает. */
export const SHARED_RESERVE_BYTES = 20 * 1024 ** 3;

export type SpacePlan =
  | { readonly _tag: "Grant" }
  | {
      readonly _tag: "Evict";
      readonly versions: ReadonlyArray<EvictionCandidate>;
      readonly deficitBytes: number;
    }
  | { readonly _tag: "Wait"; readonly reason: "deleting" | "full" };

/**
 * Копия `needBytes` помещается, если свободного за вычетом уже разрешённых копий хватает на неё
 * с запасом. `freeBytes` бывает отрицательным (оценка без замера) — тогда дефицит просто больше.
 * Пока что-то удаляется, ждём: место скоро освободится, лишнего не вытесняем. Кандидатов берём по
 * порядку `evictionCandidates`; если всех не хватает, не удаляем ничего.
 */
export const planSpace = (input: {
  readonly freeBytes: number;
  readonly inFlightBytes: number;
  readonly needBytes: number;
  readonly deletingCount: number;
  readonly candidates: ReadonlyArray<EvictionCandidate>;
}): SpacePlan => {
  const deficitBytes =
    input.needBytes +
    SHARED_RESERVE_BYTES -
    (input.freeBytes - input.inFlightBytes);
  if (deficitBytes <= 0) return { _tag: "Grant" };
  if (input.deletingCount > 0) return { _tag: "Wait", reason: "deleting" };
  const versions: Array<EvictionCandidate> = [];
  let freed = 0;
  for (const candidate of input.candidates) {
    if (freed >= deficitBytes) break;
    versions.push(candidate);
    freed += candidate.sizeBytes;
  }
  if (freed < deficitBytes) return { _tag: "Wait", reason: "full" };
  return { _tag: "Evict", versions, deficitBytes };
};
