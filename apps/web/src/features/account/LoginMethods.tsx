import {
  canUnlink,
  type AuthProviders,
  type CurrentUserShape,
  type LoginProviderId,
} from "@cg/rpc";
import { PanelRow, PanelRows, PanelTag } from "@/shared/shell/Panel";
import { Button } from "@/shared/ui/button";

export interface LinkedAccount {
  /** id ряда `account` в нашей БД — по нему идёт отвязка. */
  readonly id: string;
  readonly providerId: string;
  readonly accountId: string;
}

type LoginMethodId = Exclude<LoginProviderId, "steam">;

const METHOD_LABELS: Record<LoginMethodId, string> = {
  yandex: "Яндекс",
  google: "Google",
  telegram: "Telegram",
  "pocket-id": "Pocket ID",
};

const ORDER: ReadonlyArray<LoginMethodId> = [
  "yandex",
  "google",
  "telegram",
  "pocket-id",
];

/**
 * Pocket ID показывается всегда — так решено. Привязанный способ виден в любом случае,
 * чтобы его можно было отвязать и с домена витрины, где этот вход выключен.
 */
const isConfigured = (
  providerId: LoginMethodId,
  providers: AuthProviders,
): boolean => {
  if (providerId === "pocket-id") return true;
  if (providerId === "yandex") return providers.yandex;
  if (providerId === "google") return providers.google;
  return providers.telegram;
};

export function LoginMethods({
  user,
  accounts,
  providers,
  onLink,
  onUnlink,
  busy,
}: {
  user: CurrentUserShape;
  accounts: ReadonlyArray<LinkedAccount>;
  providers: AuthProviders;
  onLink: (p: LoginProviderId) => void;
  onUnlink: (a: LinkedAccount) => void;
  busy: string | null;
}) {
  return (
    <PanelRows>
      {ORDER.map((providerId) => {
        const account = accounts.find((a) => a.providerId === providerId);
        if (account === undefined && !isConfigured(providerId, providers))
          return null;
        const label = METHOD_LABELS[providerId];
        if (account === undefined) {
          return (
            <PanelRow key={providerId} title={label}>
              <Button
                variant="secondary"
                size="sm"
                aria-label={`Привязать ${label}`}
                disabled={busy === providerId}
                onClick={() => onLink(providerId)}
              >
                Привязать
              </Button>
            </PanelRow>
          );
        }
        const allowed = canUnlink(accounts, providerId, user);
        return (
          <PanelRow
            key={providerId}
            title={label}
            tag={<PanelTag>привязан</PanelTag>}
            hint={allowed ? undefined : "Это единственный способ входа"}
          >
            <Button
              variant="secondary"
              size="sm"
              aria-label={`Отвязать ${label}`}
              disabled={!allowed || busy === providerId}
              onClick={() => onUnlink(account)}
            >
              Отвязать
            </Button>
          </PanelRow>
        );
      })}
    </PanelRows>
  );
}
