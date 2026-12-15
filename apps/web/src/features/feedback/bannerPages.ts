// В плеере и у гостя (`/w/…`) плашка мешала бы игре, в админке и на входе она не к месту.
const HIDDEN_ON = ["/session/", "/w/", "/admin", "/login"] as const;

export const feedbackBannerHiddenOn = (pathname: string): boolean =>
  HIDDEN_ON.some((prefix) => pathname.startsWith(prefix));
