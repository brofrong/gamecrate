// Строка — пара (сервер, игра): библиотека своя у каждого сервера. Служебные пакеты
// (Proton, Steam Linux Runtime…) без кнопки удаления: их не удаляют никогда, это не
// `gamestore_apps`.
import {
  type AdminGame,
  type AdminGames,
  type AdminOwnGame,
  type AdminSharedVersion,
  ownGameAssetUrl,
} from "@cg/rpc";
import { useAtomSet } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { Exit, Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import * as React from "react";
import { toast } from "sonner";
import { DeleteCell } from "@/features/admin/DeleteGameCell";
import { EgsGamesTable } from "@/features/admin/EgsGamesTable";
import { GameRequirementsPanel } from "@/features/admin/GameRequirementsPanel";
import { AddOwnGameDialog } from "@/features/admin/ownGames/AddOwnGameDialog";
import { Polled } from "@/features/admin/Polled";
import { SharedLibraryCard } from "@/features/admin/SharedLibraryTable";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/shared/ui/alert-dialog";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/shared/ui/card";
import { Skeleton } from "@/shared/ui/skeleton";
import { Switch } from "@/shared/ui/switch";
import { formatBytes, formatShortDate } from "@/features/admin/adminFormat";
import { pluralize } from "@/shared/lib/plural";
import { usePolledValue } from "@/shared/lib/usePolling";
import { cn } from "@/shared/lib/utils";
import {
  adminDeleteGameArgs,
  adminDeleteGameAtom,
  adminDeleteSharedVersionArgs,
  adminDeleteSharedVersionAtom,
  adminGamesAtom,
  adminSetEgsBlockedArgs,
  adminSetEgsBlockedAtom,
  adminSetOwnGamePublishedArgs,
  adminSetOwnGamePublishedAtom,
} from "@/features/admin/rpc";

/** «5,5 ГБ · 12 шт.» — игры и служебные пакеты вместе, как в заголовке блока. */
function headerSummary(value: AdminGames): string {
  const sizeBytes =
    value.games.reduce((sum, g) => sum + g.sizeBytes, 0) +
    (value.service?.sizeBytes ?? 0);
  const count = value.games.length + (value.service?.count ?? 0);
  return `${formatBytes(sizeBytes)} · ${count} шт.`;
}

/** «3 из 3 мест»: после «из» родительный падеж — «из 1 места», «из 5 мест». */
const placesLabel = (ready: number, total: number) =>
  `${ready} из ${total} ${pluralize(total, "места", "мест", "мест")}`;

/** У своих сборок нет удаления и установки через админку. */
function OwnGamesTable({
  games,
  expandedKey,
  onToggle,
  onSetPublished,
}: {
  games: ReadonlyArray<AdminOwnGame>;
  /** Ключ раскрытой строки — здесь просто `String(appId)` (своя сборка не дублируется по серверам). */
  expandedKey: string | null;
  onToggle: (appId: number) => void;
  onSetPublished: (game: AdminOwnGame, published: boolean) => void;
}) {
  const th = "px-2 py-1.5 text-left font-medium";
  const td = "px-2 py-2";
  const columns = 7;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-xs text-muted-foreground">
          <tr>
            <th className={th}>Игра</th>
            <th className={th}>Версия</th>
            <th className={th}>Где лежит</th>
            <th className={th}>Запусков</th>
            <th className={th}>Играют</th>
            <th className={th}>Открыта игрокам</th>
            <th className={th} aria-label="Действия" />
          </tr>
        </thead>
        <tbody>
          {games.map((game) => {
            const switchId = `own-game-published-${game.appId}`;
            return (
              <React.Fragment key={game.appId}>
                <tr className="border-t">
                  <td className={td}>
                    <div className="flex items-center gap-2">
                      <img
                        src={ownGameAssetUrl(game.appId, "cover.jpg")}
                        alt=""
                        className="h-12 w-8 shrink-0 rounded bg-muted object-cover"
                        onError={(event) => {
                          event.currentTarget.style.visibility = "hidden";
                        }}
                      />
                      <Link
                        to="/admin/own-games/$appId"
                        params={{ appId: String(game.appId) }}
                        className="font-medium hover:underline"
                      >
                        {game.name}
                      </Link>
                      <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                        своя сборка
                      </span>
                      {game.uploading && (
                        <span className="rounded bg-primary/15 px-1.5 py-0.5 text-xs text-primary">
                          Загружается
                        </span>
                      )}
                    </div>
                  </td>
                  <td className={cn(td, "whitespace-nowrap")}>
                    {game.version ?? "—"}
                  </td>
                  <td className={cn(td, "whitespace-nowrap")}>
                    {game.copiesTotal === 0 ? (
                      <span className="text-muted-foreground">нет мест</span>
                    ) : (
                      <div className="flex flex-col">
                        <span
                          className={cn(
                            game.copiesFailed > 0 && "text-destructive",
                          )}
                        >
                          {placesLabel(game.copiesReady, game.copiesTotal)}
                        </span>
                        {game.copiesFailed > 0 && (
                          <span className="text-xs text-destructive">
                            {`ошибка: ${game.copiesFailed}`}
                          </span>
                        )}
                      </div>
                    )}
                  </td>
                  <td className={td}>{game.launches}</td>
                  <td
                    className={cn(
                      td,
                      game.activeSessions === 0 && "text-muted-foreground",
                    )}
                  >
                    {game.activeSessions}
                  </td>
                  <td className={td}>
                    <div className="flex items-center gap-2">
                      <Switch
                        id={switchId}
                        checked={game.published}
                        onCheckedChange={(checked) =>
                          onSetPublished(game, checked)
                        }
                      />
                      <label htmlFor={switchId}>Открыта игрокам</label>
                    </div>
                  </td>
                  <td className={cn(td, "text-right")}>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => onToggle(game.appId)}
                    >
                      Требования
                    </Button>
                  </td>
                </tr>
                {expandedKey === String(game.appId) && (
                  <tr className="border-t bg-muted/30">
                    <td className={td} colSpan={columns}>
                      <GameRequirementsPanel appId={game.appId} />
                    </td>
                  </tr>
                )}
              </React.Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function GamesTable({
  games,
  service,
  onDelete,
  expandedKey,
  onToggle,
}: {
  games: ReadonlyArray<AdminGame>;
  service: AdminGames["service"];
  onDelete: (game: AdminGame) => void;
  /** `${workerId}:${appId}`: та же игра на двух серверах — две строки, раскрытие одной
   * не должно раскрывать требования под обеими. */
  expandedKey: string | null;
  onToggle: (game: AdminGame) => void;
}) {
  const th = "px-2 py-1.5 text-left font-medium";
  const td = "px-2 py-2";
  const columns = 7;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-xs text-muted-foreground">
          <tr>
            <th className={th}>Игра</th>
            <th className={th}>Сервер</th>
            <th className={th}>Размер</th>
            <th className={th}>Поставлена</th>
            <th className={th}>Последний запуск</th>
            <th className={th}>Запусков</th>
            <th className={th} aria-label="Действия" />
          </tr>
        </thead>
        <tbody>
          {games.map((game) => (
            <React.Fragment key={`${game.workerId}:${game.appId}`}>
              <tr
                className="cursor-pointer border-t hover:bg-muted/40"
                aria-expanded={expandedKey === `${game.workerId}:${game.appId}`}
                onClick={() => onToggle(game)}
              >
                <td className={td}>
                  <div className="flex flex-col gap-0.5">
                    <span>{game.name}</span>
                    {!game.deleting && game.deleteError !== null && (
                      <span className="text-xs text-destructive">
                        {`Не удалось удалить: ${game.deleteError}`}
                      </span>
                    )}
                  </div>
                </td>
                <td className={cn(td, "whitespace-nowrap")}>{game.workerId}</td>
                <td className={cn(td, "whitespace-nowrap")}>
                  {formatBytes(game.sizeBytes)}
                </td>
                <td className={cn(td, "whitespace-nowrap")}>
                  {formatShortDate(game.installedAt)}
                </td>
                <td
                  className={cn(
                    td,
                    "whitespace-nowrap",
                    (game.activeSessions > 0 || game.lastLaunchAt === null) &&
                      "text-muted-foreground",
                  )}
                >
                  {game.activeSessions > 0
                    ? "играют сейчас"
                    : game.lastLaunchAt === null
                      ? "—"
                      : formatShortDate(game.lastLaunchAt)}
                </td>
                <td className={td}>{game.launches}</td>
                <td
                  className={cn(td, "text-right")}
                  onClick={(event) => event.stopPropagation()}
                >
                  <DeleteCell game={game} onDelete={onDelete} />
                </td>
              </tr>
              {expandedKey === `${game.workerId}:${game.appId}` && (
                <tr className="border-t bg-muted/30">
                  <td className={td} colSpan={columns}>
                    <GameRequirementsPanel appId={game.appId} />
                  </td>
                </tr>
              )}
            </React.Fragment>
          ))}
          {service !== null && (
            <tr className="border-t">
              <td className={cn(td, "whitespace-normal text-muted-foreground")}>
                {`Служебные: ${service.names.join(", ")}`}
              </td>
              <td className={td} />
              <td className={cn(td, "whitespace-nowrap text-muted-foreground")}>
                {formatBytes(service.sizeBytes)}
              </td>
              <td className={cn(td, "text-muted-foreground")} colSpan={4}>
                нужны играм, удалить нельзя
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

type DeleteTarget =
  | { readonly kind: "game"; readonly game: AdminGame }
  | { readonly kind: "shared"; readonly version: AdminSharedVersion };

function deleteToast(
  kind: DeleteTarget["kind"],
  result: "started" | "inUse" | "notFound",
) {
  if (kind === "shared") {
    if (result === "inUse") toast.error("Нельзя удалить: игра в сессии");
    else if (result === "notFound") toast.error("Версии уже нет");
    else toast.success("Версия удаляется");
  } else if (result === "inUse") toast.error("Игру сейчас используют");
  else if (result === "notFound") toast.error("Игры уже нет");
  else toast.success("Игра удаляется");
}

function deleteTitle(target: DeleteTarget): string {
  return target.kind === "game"
    ? `Удалить ${target.game.name} с сервера ${target.game.workerId}?`
    : `Удалить ${target.version.name} (сборка ${target.version.buildId}) из общей библиотеки?`;
}

function deleteDescription(target: DeleteTarget): string {
  return target.kind === "game"
    ? `${formatBytes(target.game.sizeBytes)} освободится на сервере. Запуск игры потом поставит её заново.`
    : `${formatBytes(target.version.sizeBytes)} освободится в общей библиотеке. Запуск игры потом поставит её заново.`;
}

export function GamesTab() {
  const games = usePolledValue(adminGamesAtom);
  const [toDelete, setToDelete] = React.useState<DeleteTarget | null>(null);
  // Общий на все разделы: диапазоны appId не пересекаются. Ключ — `String(appId)` у своих
  // сборок (дублей по серверам нет) и `${workerId}:${appId}` у игр библиотеки.
  const [expandedKey, setExpandedKey] = React.useState<string | null>(null);
  const deleteGame = useAtomSet(adminDeleteGameAtom, { mode: "promiseExit" });
  const deleteShared = useAtomSet(adminDeleteSharedVersionAtom, {
    mode: "promiseExit",
  });
  const setOwnGamePublished = useAtomSet(adminSetOwnGamePublishedAtom, {
    mode: "promiseExit",
  });
  const setEgsBlocked = useAtomSet(adminSetEgsBlockedAtom, {
    mode: "promiseExit",
  });

  const onConfirm = async () => {
    if (toDelete === null) return;
    const exit =
      toDelete.kind === "game"
        ? await deleteGame(
            adminDeleteGameArgs(toDelete.game.workerId, toDelete.game.appId),
          )
        : await deleteShared(adminDeleteSharedVersionArgs(toDelete.version.id));
    if (Exit.isFailure(exit)) toast.error("Не удалось удалить игру");
    else deleteToast(toDelete.kind, exit.value);
  };

  const onDeleteGame = (game: AdminGame) => setToDelete({ kind: "game", game });

  const onToggleOwn = (appId: number) => {
    const key = String(appId);
    setExpandedKey((current) => (current === key ? null : key));
  };

  const onToggleGame = (game: AdminGame) => {
    const key = `${game.workerId}:${game.appId}`;
    setExpandedKey((current) => (current === key ? null : key));
  };

  const onSetPublished = async (game: AdminOwnGame, published: boolean) => {
    const exit = await setOwnGamePublished(
      adminSetOwnGamePublishedArgs(game.appId, published),
    );
    if (Exit.isFailure(exit)) toast.error("Не удалось переключить игру");
    else if (exit.value === "notFound") toast.error("Игры уже нет");
    else
      toast.success(
        published ? `${game.name}: открыта игрокам` : `${game.name}: скрыта`,
      );
  };

  const onSaveBlocked = async (appId: number, reason: string | null) => {
    const exit = await setEgsBlocked(adminSetEgsBlockedArgs(appId, reason));
    if (Exit.isFailure(exit)) toast.error("Не удалось сохранить блокировку");
    else
      toast.success(
        reason === null ? "Блокировка снята" : "Игра закрыта игрокам",
      );
  };

  const summary = Option.getOrUndefined(AsyncResult.value(games));

  return (
    <>
      <Card>
        <CardHeader className="flex items-center justify-between">
          <CardTitle>Свои сборки</CardTitle>
          <AddOwnGameDialog />
        </CardHeader>
        <CardContent>
          <Polled
            result={games}
            error="Не удалось загрузить свои сборки"
            skeleton={<Skeleton className="h-32 w-full" />}
          >
            {(value) =>
              value.own.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  Своих сборок нет
                </p>
              ) : (
                <OwnGamesTable
                  games={value.own}
                  expandedKey={expandedKey}
                  onToggle={onToggleOwn}
                  onSetPublished={(game, published) =>
                    void onSetPublished(game, published)
                  }
                />
              )
            }
          </Polled>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex items-center justify-between">
          <CardTitle>Игры на хранилище</CardTitle>
          {summary !== undefined && (
            <span className="text-sm text-muted-foreground">
              {headerSummary(summary)}
            </span>
          )}
        </CardHeader>
        <CardContent>
          <Polled
            result={games}
            error="Не удалось загрузить игры"
            skeleton={<Skeleton className="h-48 w-full" />}
          >
            {(value) =>
              value.games.length === 0 && value.service === null ? (
                <p className="text-sm text-muted-foreground">
                  Игр на хранилище нет
                </p>
              ) : (
                <GamesTable
                  games={value.games}
                  service={value.service}
                  onDelete={onDeleteGame}
                  expandedKey={expandedKey}
                  onToggle={onToggleGame}
                />
              )
            }
          </Polled>
        </CardContent>
      </Card>

      {summary !== undefined && summary.shared !== null && (
        <SharedLibraryCard
          shared={summary.shared}
          onDelete={(version) => setToDelete({ kind: "shared", version })}
        />
      )}

      <Card>
        <CardHeader>
          <CardTitle>Epic Games Store</CardTitle>
        </CardHeader>
        <CardContent>
          <Polled
            result={games}
            error="Не удалось загрузить игры Epic Games Store"
            skeleton={<Skeleton className="h-48 w-full" />}
          >
            {(value) =>
              value.egs.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  Игр Epic Games Store нет на серверах
                </p>
              ) : (
                <EgsGamesTable
                  games={value.egs}
                  expandedKey={expandedKey}
                  onToggle={onToggleGame}
                  onDelete={onDeleteGame}
                  onSaveBlocked={(appId, reason) =>
                    void onSaveBlocked(appId, reason)
                  }
                />
              )
            }
          </Polled>
        </CardContent>
      </Card>

      <AlertDialog
        open={toDelete !== null}
        onOpenChange={(open) => {
          if (!open) setToDelete(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {toDelete !== null && deleteTitle(toDelete)}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {toDelete !== null && deleteDescription(toDelete)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Отмена</AlertDialogCancel>
            <AlertDialogAction onClick={() => void onConfirm()}>
              Удалить
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
