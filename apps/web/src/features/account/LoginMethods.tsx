// Способы входа в профиле: статус привязки по рядам, привязать/отвязать с правилом «последний способ».
// Steam не идёт через общий `onLink` (OpenID убран из интерфейса) — свой экран с QR
// в модальном окне, своя подпись кнопки «Подключить».
import {
  canUnlink,
  type AuthProviders,
  type CurrentUserShape,
  type EpicStatus,
  type LoginProviderId,
} from "@cg/rpc";
import { useState } from "react";
import {
  EpicLoginDialog,
  type EpicLoginDialogComponent,
} from "@/features/account/EpicLogin";
import {
  SteamQrLogin,
  SteamQrLoginDialog,
  type SteamQrLoginComponent,
} from "@/features/account/SteamQrLogin";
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

export interface LinkedAccount {
  /** id ряда `account` в нашей БД — по нему идёт отвязка. */
  readonly id: string;
  readonly providerId: string;
  readonly accountId: string;
}

export const METHOD_LABELS: Record<LoginProviderId, string> = {
  yandex: "Яндекс",
  google: "Google",
  telegram: "Telegram",
  "pocket-id": "Pocket ID",
  steam: "Steam",
};

const ORDER: ReadonlyArray<LoginProviderId> = [
  "yandex",
  "google",
  "telegram",
  "pocket-id",
  "steam",
];

/**
 * Pocket ID и Steam показываются всегда [решение контроллера]; остальные — если включены на сервере
 * и на этом домене. Привязанный способ показывается в любом случае (только «Отвязать»), чтобы его
 * можно было отвязать и с домена витрины, где этот вход выключен.
 */
const isConfigured = (
  providerId: LoginProviderId,
  providers: AuthProviders,
): boolean => {
  if (providerId === "pocket-id" || providerId === "steam") return true;
  if (providerId === "yandex") return providers.yandex;
  if (providerId === "google") return providers.google;
  return providers.telegram;
};

/** Статус Epic по умолчанию — магазин выключен, строка «Epic Games» не показывается. */
const EPIC_STATUS_DISABLED: EpicStatus = { enabled: false, account: null };

export function LoginMethods({
  user,
  accounts,
  providers,
  onLink,
  onUnlink,
  onSteamDone,
  busy,
  QrLogin = SteamQrLogin,
  epicStatus = EPIC_STATUS_DISABLED,
  onEpicUnlink = () => {},
  onEpicRefresh = () => {},
  EpicLogin = EpicLoginDialog,
}: {
  user: CurrentUserShape;
  accounts: ReadonlyArray<LinkedAccount>;
  providers: AuthProviders;
  onLink: (p: LoginProviderId) => void;
  onUnlink: (a: LinkedAccount) => void;
  /** Steam-попытка дошла до «Готово»: обновить список способов входа и `meAtom`. */
  onSteamDone: () => void;
  busy: string | null;
  QrLogin?: SteamQrLoginComponent;
  /** Включён ли магазин Epic Games и привязанный аккаунт игрока (строка «Epic Games»). */
  epicStatus?: EpicStatus | undefined;
  /** «Отключить» после подтверждения. */
  onEpicUnlink?: () => void;
  /** «Обновить библиотеку». */
  onEpicRefresh?: () => void;
  EpicLogin?: EpicLoginDialogComponent;
}) {
  const [steamOpen, setSteamOpen] = useState(false);
  const [epicOpen, setEpicOpen] = useState(false);
  return (
    <div className="grid gap-2">
      {ORDER.filter(
        (providerId) =>
          isConfigured(providerId, providers) ||
          accounts.some((a) => a.providerId === providerId),
      ).map((providerId) => {
        const account = accounts.find((a) => a.providerId === providerId);
        const linked = account !== undefined;
        const allowed = linked && canUnlink(accounts, providerId, user);
        const isSteamLink = providerId === "steam" && !linked;
        return (
          <div
            key={providerId}
            className="flex items-center justify-between gap-3 rounded-lg border px-4 py-3"
          >
            <p className="text-sm">
              {METHOD_LABELS[providerId]} —{" "}
              {linked ? "привязан" : "не привязан"}
              {linked && providerId === "steam"
                ? ` · SteamID ${user.steamId}`
                : ""}
            </p>
            {linked ? (
              <Button
                variant="outline"
                size="sm"
                disabled={!allowed || busy === providerId}
                title={allowed ? undefined : "Это единственный способ входа"}
                onClick={() => account && onUnlink(account)}
              >
                Отвязать
              </Button>
            ) : isSteamLink ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setSteamOpen(true)}
              >
                Подключить
              </Button>
            ) : (
              <Button
                variant="outline"
                size="sm"
                disabled={busy === providerId}
                onClick={() => onLink(providerId)}
              >
                Привязать
              </Button>
            )}
          </div>
        );
      })}
      {epicStatus.enabled && (
        <div className="flex items-center justify-between gap-3 rounded-lg border px-4 py-3">
          <p className="text-sm">
            Epic Games —{" "}
            {epicStatus.account === null
              ? "не привязан"
              : epicStatus.account.state === "relink"
                ? `нужна повторная привязка · ${epicStatus.account.displayName}`
                : `привязан · ${epicStatus.account.displayName}`}
          </p>
          <div className="flex items-center gap-2">
            {epicStatus.account === null ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setEpicOpen(true)}
              >
                Подключить
              </Button>
            ) : epicStatus.account.state === "relink" ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setEpicOpen(true)}
              >
                Переподключить
              </Button>
            ) : (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy === "epic" || epicStatus.account.syncing}
                  onClick={onEpicRefresh}
                >
                  {epicStatus.account.syncing
                    ? "Обновляем…"
                    : "Обновить библиотеку"}
                </Button>
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy === "epic"}
                    >
                      Отключить
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>Отключить Epic Games?</AlertDialogTitle>
                      <AlertDialogDescription>
                        Библиотека Epic перестанет быть доступна в GameCrate,
                        пока вы не подключите аккаунт заново.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>Отмена</AlertDialogCancel>
                      <AlertDialogAction onClick={onEpicUnlink}>
                        Отключить
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </>
            )}
          </div>
        </div>
      )}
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
    </div>
  );
}
