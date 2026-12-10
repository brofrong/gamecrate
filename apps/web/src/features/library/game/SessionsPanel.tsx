// Сервер отдаёт до 10 последних сессий в этой игре; полный список — на `/app/time`.
import type { GameView } from "@cg/rpc";
import { Link } from "@tanstack/react-router";
import { History } from "lucide-react";
import { Panel, PanelHeader } from "@/shared/shell/Panel";
import { KeyValueList } from "@/features/library/game/KeyValueList";
import { formatMinutes, formatRelativeDate } from "@/shared/lib/formatTime";

export function SessionsPanel({ game, now }: { game: GameView; now: Date }) {
  return (
    <Panel>
      <PanelHeader
        icon={<History className="size-4" />}
        title="Мои сессии"
        pill={
          <Link
            to="/app/time"
            className="text-sm font-medium text-[#8a90a8] hover:text-[#eef1ff]"
          >
            все сессии →
          </Link>
        }
      />
      {game.sessions.length === 0 ? (
        <p className="text-sm text-[#8a90a8]">
          Ты ещё не запускал эту игру в облаке
        </p>
      ) : (
        <KeyValueList
          mono
          rows={game.sessions.map((session) => ({
            label: formatRelativeDate(session.startedAt, now),
            value: formatMinutes(session.minutes),
          }))}
        />
      )}
    </Panel>
  );
}
