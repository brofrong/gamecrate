// Права гостя для меню и нижней полосы экрана игры. Мышь всегда даёт клавиатуру; на старом
// сервере клавиатура выдаётся только вместе с мышью, поэтому там кнопка мыши подписана явно.
import type { ShareGuestRow, ShareOwnerView } from "@cg/rpc";
import { Eye, Gamepad2, Keyboard, type LucideIcon, Mouse } from "lucide-react";

/** Мест на геймпаде у гостей: 2–4 (первое — владельца). */
export const GAMEPAD_SLOTS = 3;

export const unavailableText = {
  old_session: "Для этой сессии недоступно: запустите игру заново",
  old_server: "Сервер ещё не обновлён",
} as const;

export type GuestRight = {
  readonly kind: "watch" | "gamepad" | "keyboard" | "mouse";
  readonly label: string;
  readonly icon: LucideIcon;
  readonly pressed: boolean;
  readonly disabled: boolean;
  /** Почему нельзя нажать. */
  readonly reason?: string;
  /** Права целиком после нажатия: геймпад, клавиатура, мышь. */
  readonly next: readonly [boolean, boolean, boolean];
};

export function guestRights(
  guest: ShareGuestRow,
  padsFull: boolean,
  keyboardShare: ShareOwnerView["keyboardShare"],
): ReadonlyArray<GuestRight> {
  const gamepad = guest.slot !== null;
  const { keyboard, mouse } = guest;
  const padLocked = !gamepad && padsFull;
  const keyboardReason =
    keyboardShare === "old_server"
      ? unavailableText.old_server
      : mouse && keyboardShare === "ok"
        ? "С мышью клавиатура включена всегда"
        : undefined;
  return [
    {
      kind: "watch",
      label: "Только смотреть",
      icon: Eye,
      pressed: !gamepad && !keyboard && !mouse,
      disabled: false,
      next: [false, false, false],
    },
    {
      kind: "gamepad",
      label: "Геймпад",
      icon: Gamepad2,
      pressed: gamepad,
      disabled: padLocked,
      ...(padLocked ? { reason: "Все геймпады заняты" } : {}),
      next: [!gamepad, keyboard, mouse],
    },
    {
      kind: "keyboard",
      label: "Клавиатура",
      icon: Keyboard,
      pressed: keyboard || mouse,
      disabled: keyboardShare !== "ok" || mouse,
      ...(keyboardReason !== undefined ? { reason: keyboardReason } : {}),
      next: [gamepad, !keyboard, mouse],
    },
    {
      kind: "mouse",
      label: keyboardShare === "old_server" ? "Клавиатура и мышь" : "Мышь",
      icon: Mouse,
      pressed: mouse,
      disabled: false,
      next: [gamepad, keyboard, !mouse],
    },
  ];
}
