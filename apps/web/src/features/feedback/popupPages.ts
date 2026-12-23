// В плеере, на загрузке игры и у гостя (`/w/…`) карточка мешала бы игре, в админке и на входе она не к месту.
const HIDDEN_ON = ["/session/", "/launch/", "/w/", "/admin", "/login"] as const;

export const feedbackPopupHiddenOn = (pathname: string): boolean =>
  HIDDEN_ON.some((prefix) => pathname.startsWith(prefix));
