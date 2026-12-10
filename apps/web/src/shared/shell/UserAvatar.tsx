// Декоративный: подпись даёт ссылка-родитель («Профиль»), поэтому `alt` пустой.
import type { CurrentUserShape } from "@cg/rpc";
import { avatarInitial } from "@/shared/lib/accountDisplay";
import { cn } from "@/shared/lib/utils";

export function UserAvatar({
  user,
  className,
}: {
  user: Pick<CurrentUserShape, "name" | "email" | "image">;
  className?: string;
}) {
  if (user.image !== null && user.image !== "") {
    return (
      <img
        src={user.image}
        alt=""
        className={cn(
          "rounded-full object-cover ring-1 ring-white/10",
          className,
        )}
      />
    );
  }
  return (
    <span
      aria-hidden
      className={cn(
        "flex items-center justify-center rounded-full bg-gradient-to-br from-brand-accent via-brand-accent-2 to-brand-accent-3 text-sm font-semibold text-brand-on-accent-soft",
        className,
      )}
    >
      {avatarInitial(user)}
    </span>
  );
}
