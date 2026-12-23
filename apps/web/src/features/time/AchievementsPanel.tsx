// Steam отвечает секундами, а без него страница полноценна: пока ответа нет или он не пришёл —
// панели нет.
import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { Trophy } from "lucide-react";
import { useState } from "react";
import { monthAchievementsAtom } from "@/features/time/rpc";
import { formatRelativeDate } from "@/shared/lib/formatTime";
import { Panel, PanelHeader } from "@/shared/shell/Panel";
import { Button } from "@/shared/ui/button";

const VISIBLE = 8;

export function AchievementsPanel({
  month,
  now,
}: {
  month: string;
  now: Date;
}) {
  const result = useAtomValue(monthAchievementsAtom(month));
  const [expanded, setExpanded] = useState(false);
  if (!AsyncResult.isSuccess(result)) return null;
  const achievements = result.value;

  if (achievements._tag === "Private")
    return (
      <Panel>
        <PanelHeader
          icon={<Trophy className="size-4" />}
          title="Достижения месяца"
        />
        <p className="text-sm text-[#aab0c6]">
          Steam скрывает твои достижения. Открой «Сведения об играх» в{" "}
          <a
            href="https://steamcommunity.com/my/edit/settings"
            target="_blank"
            rel="noreferrer"
            className="text-brand-accent hover:underline"
          >
            настройках приватности
          </a>
          , и они появятся здесь.
        </p>
      </Panel>
    );
  if (achievements._tag === "Unlinked" || achievements.unlocked.length === 0)
    return null;

  const { unlocked } = achievements;
  const visible = expanded ? unlocked : unlocked.slice(0, VISIBLE);
  const hidden = unlocked.length - visible.length;
  return (
    <Panel>
      <PanelHeader
        icon={<Trophy className="size-4" />}
        title={`Достижения месяца · ${unlocked.length}`}
      />
      <ul className="flex flex-col gap-3">
        {visible.map((item) => (
          <li
            key={`${item.appId}-${item.apiName}`}
            className="flex items-center gap-3"
          >
            <img
              src={item.icon}
              alt=""
              loading="lazy"
              className="size-11 shrink-0 rounded-lg bg-[#1a1d26] object-cover"
            />
            <div className="flex min-w-0 flex-col">
              <span className="truncate text-sm font-semibold text-[#eef1ff]">
                {item.name}
              </span>
              {item.description !== "" && (
                <span className="line-clamp-2 text-xs text-[#aab0c6]">
                  {item.description}
                </span>
              )}
              <span className="truncate text-xs text-[#8a90a8]">
                {item.gameName} · {formatRelativeDate(item.unlockedAt, now)}
              </span>
            </div>
          </li>
        ))}
      </ul>
      {hidden > 0 && (
        <Button
          variant="outline"
          className="self-center"
          onClick={() => setExpanded(true)}
        >
          ещё {hidden}
        </Button>
      )}
    </Panel>
  );
}
