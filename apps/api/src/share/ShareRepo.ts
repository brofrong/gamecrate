// Данные «Ссылки на сессию»: входной файл, собирающий сторону владельца
// (`ShareOwner.ts`), сторону гостя (`ShareGuest.ts`) и доступ к стриму
// (`StreamAccess.ts`).
export {
  createLink,
  kick,
  ownerView,
  revoke,
  setGuest,
  takeBackInput,
} from "./ShareOwner";
export {
  type GuestRow,
  guestByCookie,
  guestHeartbeat,
  guestView,
  type JoinResult,
  join,
  type ShareInfo,
  shareInfo,
} from "./ShareGuest";
export { type StreamAccess, streamAccessOf } from "./StreamAccess";
