import type { LoginProviderId } from "@cg/rpc";
import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react";
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { useEffect, useState } from "react";
import { pageProviders } from "@/brands";
import {
  AccountSummary,
  EmailSection,
  GameStores,
  handleLink,
  handleUnlink,
  type LinkedAccount,
  LoginMethods,
  reportEpicFailure,
} from "@/features/account";
import {
  epicStatusAtom,
  refreshEpicArgs,
  refreshEpicAtom,
  unlinkEpicArgs,
  unlinkEpicAtom,
} from "@/features/account/rpc";
import { listLinkedAccounts } from "@/features/auth";
import { meAtom, providersAtom } from "@/features/auth/rpc";
import { useStalled } from "@/shared/lib/useStalled";
import { Panel, PanelRows, PanelTitle } from "@/shared/shell/Panel";
import { ServerUnreachable } from "@/shared/ui/ServerUnreachable";
import { Skeleton } from "@/shared/ui/skeleton";
import { profileAtom } from "./rpc";

export function AccountSection() {
  const user = Option.getOrUndefined(AsyncResult.value(useAtomValue(meAtom)));
  const reloadMe = useAtomRefresh(meAtom);
  const providersResult = useAtomValue(providersAtom);
  const reloadProviders = useAtomRefresh(providersAtom);
  const profile = Option.getOrUndefined(
    AsyncResult.value(useAtomValue(profileAtom)),
  );
  const epicStatus = Option.getOrUndefined(
    AsyncResult.value(useAtomValue(epicStatusAtom)),
  );
  const unlinkEpic = useAtomSet(unlinkEpicAtom, { mode: "promiseExit" });
  const refreshEpic = useAtomSet(refreshEpicAtom, { mode: "promiseExit" });
  const [accounts, setAccounts] = useState<ReadonlyArray<LinkedAccount> | null>(
    null,
  );
  const [busy, setBusy] = useState<string | null>(null);

  const reloadAccounts = () => {
    void listLinkedAccounts().then(setAccounts);
  };
  useEffect(reloadAccounts, []);

  const providers = Option.getOrUndefined(AsyncResult.value(providersResult));
  const loading = providers === undefined || accounts === null;
  const [stalled, restartWait] = useStalled(loading);

  if (user === undefined) return null;

  const whileBusy = (what: string, work: Promise<unknown>) => {
    setBusy(what);
    void work.finally(() => setBusy(null));
  };
  const onUnlink = (account: LinkedAccount) =>
    whileBusy(
      account.providerId,
      handleUnlink(account, { reloadAccounts, reloadMe }),
    );

  return (
    <>
      <Panel>
        <PanelRows>
          <AccountSummary
            user={user}
            memberSince={profile?.memberSince}
            onChanged={reloadMe}
          />
          <EmailSection user={user} onChanged={reloadMe} />
        </PanelRows>
      </Panel>
      {!loading ? (
        <>
          <Panel>
            <PanelTitle
              title="Вход на сайт"
              hint="Чем можно войти в этот аккаунт"
            />
            <LoginMethods
              user={user}
              accounts={accounts}
              providers={pageProviders(providers)}
              onLink={(id: LoginProviderId) => whileBusy(id, handleLink(id))}
              onUnlink={onUnlink}
              busy={busy}
            />
          </Panel>
          <Panel>
            <PanelTitle
              title="Магазины игр"
              hint="Откуда берётся ваша библиотека"
            />
            <GameStores
              user={user}
              accounts={accounts}
              busy={busy}
              onSteamUnlink={onUnlink}
              onSteamDone={() => {
                reloadAccounts();
                reloadMe();
              }}
              epicStatus={epicStatus}
              onEpicUnlink={() =>
                whileBusy(
                  "epic",
                  unlinkEpic(unlinkEpicArgs).then((exit) =>
                    reportEpicFailure(exit, "Не удалось отключить Epic Games"),
                  ),
                )
              }
              onEpicRefresh={() =>
                whileBusy(
                  "epic",
                  refreshEpic(refreshEpicArgs).then((exit) =>
                    reportEpicFailure(
                      exit,
                      "Не удалось обновить библиотеку Epic",
                    ),
                  ),
                )
              }
            />
          </Panel>
        </>
      ) : AsyncResult.isFailure(providersResult) || stalled ? (
        <ServerUnreachable
          onRetry={() => {
            restartWait();
            reloadProviders();
            reloadAccounts();
          }}
        />
      ) : (
        <>
          <Skeleton className="h-48 rounded-[20px]" />
          <Skeleton className="h-36 rounded-[20px]" />
        </>
      )}
    </>
  );
}
