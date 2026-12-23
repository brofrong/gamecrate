// Список окон игры в меню и на панели экрана игры: игра бывает из нескольких окон, а Steam иногда оставляет впереди не то.
// В RPC не ходит — всё через `WindowsController` (`useSessionWindows`).
import type { SessionWindow } from "@cg/rpc";
import { AppWindow, Check } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@/shared/lib/utils";
import type { WindowsController } from "./useSessionWindows";

/** Окна открываются и закрываются сами — пока меню открыто, список перечитываем. */
const REFRESH_MS = 3_000;

const note = "text-xs text-muted-foreground";

export function WindowsPanel({
  windows,
  refreshMs = REFRESH_MS,
  paused = false,
  listClassName,
  itemClassName,
}: {
  windows: WindowsController;
  refreshMs?: number;
  /** На список не смотрят: не опрашиваем, а как посмотрели снова — сразу перечитываем. */
  paused?: boolean;
  listClassName?: string;
  itemClassName?: string;
}) {
  const { list, focus } = windows;
  /** `undefined` — ещё не пришёл, `null` — сервер не ответил. */
  const [items, setItems] = useState<
    ReadonlyArray<SessionWindow> | null | undefined
  >(undefined);
  const [pending, setPending] = useState<string | null>(null);
  // Ответ опроса, отправленного до переключения, вернул бы отметку на прежнее окно.
  const latest = useRef(0);
  const switching = useRef(false);

  const load = useCallback(
    async (request: () => Promise<ReadonlyArray<SessionWindow> | null>) => {
      const id = ++latest.current;
      const next = await request();
      if (id !== latest.current) return;
      setItems(next);
    },
    [],
  );

  useEffect(() => {
    if (paused) return;
    const requests = latest;
    if (!switching.current) void load(list);
    const timer = setInterval(() => {
      if (!switching.current && !document.hidden) void load(list);
    }, refreshMs);
    return () => {
      clearInterval(timer);
      requests.current++;
    };
  }, [load, list, refreshMs, paused]);

  const onPick = async (id: string) => {
    if (switching.current) return;
    switching.current = true;
    setPending(id);
    await load(() => focus(id));
    switching.current = false;
    setPending(null);
  };

  if (items === undefined) return <p className={note}>Загружаем список…</p>;
  if (items === null)
    return <p className={note}>Не удалось получить список окон</p>;
  if (items.length === 0) return <p className={note}>Открытых окон нет</p>;
  return (
    <ul
      className={cn(
        "grid max-h-40 grid-cols-1 gap-1 overflow-y-auto",
        listClassName,
      )}
    >
      {items.map((item) => {
        const title = item.title === "" ? "Окно без названия" : item.title;
        return (
          <li key={item.id}>
            <button
              type="button"
              aria-pressed={item.active}
              aria-busy={pending === item.id || undefined}
              title={title}
              onClick={() => void onPick(item.id)}
              className={cn(
                "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors [&_svg]:size-3.5 [&_svg]:shrink-0",
                itemClassName,
                item.active
                  ? "bg-brand-cyan/20 text-brand-cyan"
                  : "hover:bg-white/5",
                pending === item.id && "opacity-60",
              )}
            >
              <AppWindow aria-hidden />
              <span className="min-w-0 flex-1 truncate">{title}</span>
              {item.active && <Check aria-hidden />}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
