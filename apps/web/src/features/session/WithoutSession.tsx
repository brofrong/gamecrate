import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import type { ReactNode } from "react";
import { meAtom } from "@/features/auth/rpc";
import { activeSessionAtom } from "@/features/session/rpc";

/** Дети видны, пока нет ни игры, ни очереди. Гостю `session.watchActive` не нужен. */
export function WithoutSession({ children }: { children: ReactNode }) {
  const me = useAtomValue(meAtom);
  if (AsyncResult.isFailure(me)) return children;
  if (!AsyncResult.isSuccess(me)) return null;
  return <NoActiveSession>{children}</NoActiveSession>;
}

function NoActiveSession({ children }: { children: ReactNode }) {
  const active = useAtomValue(activeSessionAtom);
  return AsyncResult.isSuccess(active) && active.value === null
    ? children
    : null;
}
