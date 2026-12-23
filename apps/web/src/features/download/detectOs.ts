// Неопознанное (в том числе ChromeOS) — `null`: страница тогда предлагает выбрать из списка.

export type VisitorOs = "windows" | "macos" | "linux" | "android" | "ios";

export type NavigatorLike = {
  readonly userAgent: string;
  /** Client Hints (Chromium): надёжнее User-Agent, который браузеры замораживают. */
  readonly userAgentData?: { readonly platform?: string };
  /** iPadOS Safari притворяется Mac в User-Agent; отличает его сенсорный экран. */
  readonly maxTouchPoints?: number;
};

const fromPlatform = (platform: string): VisitorOs | null => {
  const name = platform.trim().toLowerCase();
  if (name === "windows") return "windows";
  if (name === "macos") return "macos";
  if (name === "linux") return "linux";
  if (name === "android") return "android";
  return null;
};

export const detectOs = (
  nav: NavigatorLike | undefined = typeof navigator === "undefined"
    ? undefined
    : navigator,
): VisitorOs | null => {
  if (nav === undefined) return null;
  const platform = nav.userAgentData?.platform;
  if (typeof platform === "string" && platform !== "")
    return fromPlatform(platform);
  const agent = nav.userAgent;
  // Android и ChromeOS в User-Agent тоже «Linux», а iOS — «like Mac OS X».
  if (/android/i.test(agent)) return "android";
  if (/iphone|ipad|ipod/i.test(agent)) return "ios";
  if (/cros/i.test(agent)) return null;
  if (/windows/i.test(agent)) return "windows";
  if (/macintosh|mac os x/i.test(agent))
    return (nav.maxTouchPoints ?? 0) > 1 ? "ios" : "macos";
  if (/linux/i.test(agent)) return "linux";
  return null;
};
