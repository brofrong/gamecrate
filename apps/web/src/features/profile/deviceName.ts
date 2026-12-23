type Rule = readonly [pattern: RegExp, name: string];

// Порядок важен: Яндекс, Edge и Opera называют себя ещё и Chrome, а Chrome — Safari.
const APPS: ReadonlyArray<Rule> = [
  [/GameCrateDesktop/, "Приложение GameCrate"],
  [/YaBrowser/, "Яндекс Браузер"],
  [/Edg(e|A|iOS)?\//, "Edge"],
  [/OPR\/|Opera/, "Opera"],
  [/SamsungBrowser/, "Samsung Internet"],
  [/Firefox|FxiOS/, "Firefox"],
  [/Chrome|CriOS/, "Chrome"],
  [/Safari/, "Safari"],
];

// Порядок важен: iPhone пишет «like Mac OS X», Android — «Linux».
const SYSTEMS: ReadonlyArray<Rule> = [
  [/iPhone/, "iPhone"],
  [/iPad/, "iPad"],
  [/Android/, "Android"],
  [/Windows/, "Windows"],
  [/Mac OS X|Macintosh/, "macOS"],
  [/CrOS/, "ChromeOS"],
  [/Linux/, "Linux"],
];

const nameOf = (rules: ReadonlyArray<Rule>, userAgent: string) =>
  rules.find(([pattern]) => pattern.test(userAgent))?.[1];

/** «Chrome · macOS», «Приложение GameCrate · Windows». */
export const deviceName = (userAgent: string | null): string => {
  const parts = [APPS, SYSTEMS].flatMap(
    (rules) => nameOf(rules, userAgent ?? "") ?? [],
  );
  return parts.length === 0 ? "Неизвестное устройство" : parts.join(" · ");
};
