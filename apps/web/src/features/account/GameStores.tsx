// Steam не идёт через `linkProvider`: OpenID убран из интерфейса, вместо него экран с QR.
import { canUnlink, type CurrentUserShape, type EpicStatus } from "@cg/rpc";
import { useState } from "react";
import {
  EpicLoginDialog,
  type EpicLoginDialogComponent,
} from "@/features/account/EpicLogin";
import type { LinkedAccount } from "@/features/account/LoginMethods";
import {
  SteamQrLogin,
  SteamQrLoginDialog,
  type SteamQrLoginComponent,
} from "@/features/account/SteamQrLogin";
import { PanelRow, PanelRows, PanelTag } from "@/shared/shell/Panel";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/shared/ui/alert-dialog";
import { Button } from "@/shared/ui/button";

const connected = <PanelTag>подключён</PanelTag>;

function EpicRow({
  account,
  busy,
  onConnect,
  onRefresh,
  onUnlink,
}: {
  account: EpicStatus["account"];
  busy: boolean;
  onConnect: () => void;
  onRefresh: () => void;
  onUnlink: () => void;
}) {
  if (account === null) {
    return (
      <PanelRow title="Epic Games">
        <Button
          variant="secondary"
          size="sm"
          aria-label="Подключить Epic Games"
          onClick={onConnect}
        >
          Подключить
        </Button>
      </PanelRow>
    );
  }
  if (account.state === "relink") {
    return (
      <PanelRow
        title="Epic Games"
        tag={<PanelTag tone="warn">нужно подключить заново</PanelTag>}
        hint={account.displayName}
      >
        <Button variant="secondary" size="sm" onClick={onConnect}>
          Переподключить
        </Button>
      </PanelRow>
    );
  }
  return (
    <PanelRow title="Epic Games" tag={connected} hint={account.displayName}>
      <div className="flex gap-2">
        <Button
          variant="secondary"
          size="sm"
          title="Загрузить список игр заново"
          disabled={busy || account.syncing}
          onClick={onRefresh}
        >
          {account.syncing ? "Обновляем…" : "Обновить"}
        </Button>
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button
              variant="secondary"
              size="sm"
              aria-label="Отключить Epic Games"
              disabled={busy}
            >
              Отключить
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Отключить Epic Games?</AlertDialogTitle>
              <AlertDialogDescription>
                Игры из Epic пропадут из библиотеки, пока вы не подключите
                аккаунт заново.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Отмена</AlertDialogCancel>
              <AlertDialogAction onClick={onUnlink}>
                Отключить
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </PanelRow>
  );
}

export function GameStores({
  user,
  accounts,
  busy,
  onSteamUnlink,
  onSteamDone,
  epicStatus,
  onEpicUnlink,
  onEpicRefresh,
  QrLogin = SteamQrLogin,
  EpicLogin = EpicLoginDialog,
}: {
  user: CurrentUserShape;
  accounts: ReadonlyArray<LinkedAccount>;
  busy: string | null;
  onSteamUnlink: (a: LinkedAccount) => void;
  /** Steam-попытка дошла до «Готово»: обновить список аккаунтов и `meAtom`. */
  onSteamDone: () => void;
  /** Не загружен или магазин выключен — строки «Epic Games» нет. */
  epicStatus?: EpicStatus | undefined;
  onEpicUnlink: () => void;
  onEpicRefresh: () => void;
  QrLogin?: SteamQrLoginComponent;
  EpicLogin?: EpicLoginDialogComponent;
}) {
  const [steamOpen, setSteamOpen] = useState(false);
  const [epicOpen, setEpicOpen] = useState(false);
  const steam = accounts.find((a) => a.providerId === "steam");
  const steamIsOnlyLogin = !canUnlink(accounts, "steam", user);
  return (
    <>
      <PanelRows>
        {steam === undefined ? (
          <PanelRow title="Steam">
            <Button
              variant="secondary"
              size="sm"
              aria-label="Подключить Steam"
              onClick={() => setSteamOpen(true)}
            >
              Подключить
            </Button>
          </PanelRow>
        ) : (
          <PanelRow
            title="Steam"
            tag={connected}
            hint={`SteamID ${user.steamId ?? steam.accountId}`}
          >
            <Button
              variant="secondary"
              size="sm"
              aria-label="Отключить Steam"
              title={
                steamIsOnlyLogin ? "Это единственный способ входа" : undefined
              }
              disabled={steamIsOnlyLogin || busy === "steam"}
              onClick={() => onSteamUnlink(steam)}
            >
              Отключить
            </Button>
          </PanelRow>
        )}
        {epicStatus?.enabled === true && (
          <EpicRow
            account={epicStatus.account}
            busy={busy === "epic"}
            onConnect={() => setEpicOpen(true)}
            onRefresh={onEpicRefresh}
            onUnlink={onEpicUnlink}
          />
        )}
      </PanelRows>
      <SteamQrLoginDialog
        open={steamOpen}
        title="Подключите Steam"
        onDone={() => {
          setSteamOpen(false);
          onSteamDone();
        }}
        onClose={() => setSteamOpen(false)}
        QrLogin={QrLogin}
      />
      <EpicLogin open={epicOpen} onClose={() => setEpicOpen(false)} />
    </>
  );
}
