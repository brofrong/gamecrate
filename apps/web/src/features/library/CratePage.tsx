// Свои игры — сборки вне Steam — из `library.list`: игроку api отдаёт только открытые, админу
// ещё и скрытые (`hidden`). В «Мои игры» их нет.
import { isOwnAppId } from "@cg/rpc";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { GameTile } from "@/features/library/GameTile";
import { ServerUnreachable } from "@/shared/ui/ServerUnreachable";
import { Badge } from "@/shared/ui/badge";
import { Skeleton } from "@/shared/ui/skeleton";
import { libraryAtom } from "@/features/library/rpc";

const GRID_CLASS_NAME =
  "grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 wide:grid-cols-5";

function CrateSkeleton() {
  return (
    <div className={GRID_CLASS_NAME}>
      {Array.from({ length: 4 }, (_, i) => (
        <div
          key={`crate-skeleton-${i}`}
          data-testid="crate-skeleton"
          className="flex flex-col gap-2"
        >
          <Skeleton className="aspect-[460/215] rounded-[14px]" />
          <Skeleton className="h-4 w-3/4" />
        </div>
      ))}
    </div>
  );
}

export function CratePage() {
  const library = useAtomValue(libraryAtom);
  const reloadLibrary = useAtomRefresh(libraryAtom);

  const games = AsyncResult.isSuccess(library)
    ? library.value.entries
        .filter((entry) => isOwnAppId(entry.appId))
        .sort((a, b) => a.name.localeCompare(b.name, "ru"))
    : [];

  return (
    <>
      <h1 className="text-2xl font-bold text-[#eef1ff]">Из ящика</h1>
      <p className="text-sm text-[#8a90a8]">
        Игры, в которые можно играть без Steam
      </p>
      {AsyncResult.isFailure(library) ? (
        <ServerUnreachable onRetry={reloadLibrary} />
      ) : !AsyncResult.isSuccess(library) ? (
        <CrateSkeleton />
      ) : games.length === 0 ? (
        <p className="text-sm text-[#8a90a8]">Пока пусто</p>
      ) : (
        <div className={GRID_CLASS_NAME}>
          {games.map((game) =>
            game.hidden === true ? (
              <div key={game.appId} className="relative">
                <GameTile game={game} />
                {/* Поверх обложки, но клик проходит в плитку-ссылку. */}
                <Badge
                  variant="secondary"
                  className="pointer-events-none absolute top-1.5 left-1.5"
                >
                  Скрыта от игроков
                </Badge>
              </div>
            ) : (
              <GameTile key={game.appId} game={game} />
            ),
          )}
        </div>
      )}
    </>
  );
}
