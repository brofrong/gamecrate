// Вход фичи auth для других фич и маршрутов. Атомы — в `./rpc` (не реэкспортируются).
export { AppHeader } from "./AppHeader";
export { authErrorMessage } from "./authErrors";
export {
  confirmEmailChange,
  createDesktopToken,
  currentAccount,
  exchangeDesktopToken,
  linkProvider,
  listLinkedAccounts,
  requestEmailChange,
  signInWithProvider,
  signOut,
  unlinkProvider,
  updateName,
  type SocialProvider,
} from "./client";
export type { Level, PROVIDER_TINT } from "./cubeAssembly";
export { CubeScene } from "./CubeScene";
export {
  browserProvider,
  DESKTOP_ERROR_PATH,
  desktopAuthLink,
  desktopDonePath,
  fromHash,
  takeDesktopState,
  validState,
} from "./desktopLogin";
export { authGuard, isUnauthorized, type AuthGuardTarget } from "./guard";
export { LoginPanel } from "./LoginPanel";
export { safeNext } from "./safeNext";
