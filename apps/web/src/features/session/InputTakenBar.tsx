// Постоянная плашка поверх стрима владельца (спека «Ссылка на сессию» §7), пока мышь у гостя:
// «Мышь у гостя {имя} · Вернуть себе» (имя не склоняем — «у гостя Маша»); на старом сервере
// (`keyboardShare: "old_server"`, мышь выдаёт клавиатуру через старый механизм без неё самой) —
// «Клавиатура и мышь у гостя {имя}». Слева сверху: по центру — предупреждение о лимите, справа —
// «Меню». Esc-меню владельца не меняется — плашка только напоминает, почему ввод не доходит до
// игры. После «Вернуть себе» фокус — снова в iframe стрима (`frameRef`), иначе он остаётся на
// кнопке и клавиши владельца не доходят до игры.
import { Keyboard, Mouse } from "lucide-react";
import type { RefObject } from "react";
import { Button } from "@/shared/ui/button";
import { focusStream } from "@/features/session/fullscreen";
import type { ShareController } from "@/features/share";

export function InputTakenBar({
  share,
  frameRef,
}: {
  share: ShareController;
  frameRef: RefObject<HTMLIFrameElement | null>;
}) {
  const holder = share.view?.guests.find((guest) => guest.mouse);
  if (holder === undefined) return null;
  // На новом сервере мышь не тащит за собой клавиатуру (её может держать
  // сразу несколько гостей отдельно) — значок клавиатуры здесь был бы
  // враньём (находка F4); его показываем только там, где он правда есть.
  const oldServer = share.view?.keyboardShare === "old_server";
  const label = oldServer ? "Клавиатура и мышь" : "Мышь";
  const takeBack = () => {
    share.takeBack();
    focusStream(frameRef.current);
  };
  return (
    // Сквозной контейнер: клики берёт только сама плашка, а не полоса над игрой.
    <div className="pointer-events-none absolute top-3 left-3 z-30 max-w-[calc(100%-5rem)]">
      <div
        data-testid="input-taken-bar"
        className="pointer-events-auto flex items-center gap-2 rounded-lg border border-white/15 bg-black/75 py-1 pr-1 pl-3 text-sm text-brand-text shadow-lg"
      >
        {oldServer && <Keyboard aria-hidden className="size-4 shrink-0" />}
        <Mouse
          aria-hidden
          className={oldServer ? "-ml-1 size-4 shrink-0" : "size-4 shrink-0"}
        />
        <span className="min-w-0 truncate">
          {label} у гостя {holder.name}
        </span>
        <span aria-hidden className="text-muted-foreground">
          ·
        </span>
        <Button
          size="sm"
          variant="secondary"
          className="h-7 shrink-0"
          onClick={takeBack}
        >
          Вернуть себе
        </Button>
      </div>
    </div>
  );
}
