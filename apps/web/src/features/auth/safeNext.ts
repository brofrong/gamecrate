// Защита от open redirect: `next`/`callbackURL` из query может прийти от злоумышленника
// (`//evil.com`, `https://evil.com`, `/\evil.com`) — пропускаем только относительный путь.
export const safeNext = (value: unknown, fallback = "/app"): string => {
  if (typeof value !== "string") return fallback;
  if (!value.startsWith("/")) return fallback;
  if (value.startsWith("//")) return fallback;
  if (value.includes("\\")) return fallback;
  return value;
};
