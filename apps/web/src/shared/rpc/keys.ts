// Ключи реактивности, которые связывают атомы двух фич; ключ одной фичи живёт в её `rpc.ts`.
/** Ключ реактивности библиотеки: `library.refresh` после успеха перезапрашивает `library.list`. */
export const libraryKeys = ["library"] as const;

/** Ключ реактивности сессий: `session.start` перезапрашивает `account.plan` (минуты могли измениться). */
export const sessionKeys = ["session"] as const;
