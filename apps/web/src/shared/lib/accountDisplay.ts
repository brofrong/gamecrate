// Имя бывает пустым (вход кодом на почту раньше не спрашивал имя), а пустой кружок или подпись
// недопустимы — отсюда общий фолбэк для шапки и профиля.
import type { CurrentUserShape } from "@cg/rpc";

type NameAndEmail = Pick<CurrentUserShape, "name" | "email">;

/** Имя пользователя: `name`, иначе локальная часть почты, иначе «?». */
export const displayName = (user: NameAndEmail): string => {
  const name = user.name.trim();
  if (name) return name;
  const local = user.email?.trim().split("@")[0]?.trim();
  return local && local.length > 0 ? local : "?";
};

export const avatarInitial = (user: NameAndEmail): string =>
  displayName(user).slice(0, 1).toUpperCase();
