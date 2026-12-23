import type { LoginDevice } from "@cg/rpc";
import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react";
import { Exit } from "effect";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";
import { toast } from "sonner";
import { useBrand } from "@/brands";
import { DownloadLink } from "@/features/download";
import { isDesktop } from "@/shared/lib/desktop";
import { formatRelativeDate } from "@/shared/lib/formatTime";
import { useStalled } from "@/shared/lib/useStalled";
import {
  Panel,
  PanelRow,
  PanelRows,
  PanelTag,
  PanelTitle,
} from "@/shared/shell/Panel";
import { Button } from "@/shared/ui/button";
import { ServerUnreachable } from "@/shared/ui/ServerUnreachable";
import { Skeleton } from "@/shared/ui/skeleton";
import { deviceName } from "./deviceName";
import {
  profileAtom,
  signOutDeviceArgs,
  signOutDeviceAtom,
  signOutOthersArgs,
  signOutOthersAtom,
} from "./rpc";

const lastSeen = (device: LoginDevice) =>
  [
    device.current
      ? "сейчас"
      : formatRelativeDate(device.lastSeenAt, new Date()),
    device.ipAddress,
  ]
    .filter(Boolean)
    .join(" · ");

function Devices({ devices }: { devices: ReadonlyArray<LoginDevice> }) {
  const signOutDevice = useAtomSet(signOutDeviceAtom, { mode: "promiseExit" });
  const signOutOthers = useAtomSet(signOutOthersAtom, { mode: "promiseExit" });
  const [busy, setBusy] = useState(false);

  const run = async (
    call: Promise<Exit.Exit<unknown, unknown>>,
    done: string,
  ) => {
    setBusy(true);
    const exit = await call;
    setBusy(false);
    if (Exit.isSuccess(exit)) toast.success(done);
    else toast.error("Не получилось, попробуйте ещё раз");
  };

  return (
    <Panel>
      <PanelTitle
        title="Где вы вошли"
        hint="Не узнаёте устройство? Завершите вход на нём."
      />
      <PanelRows>
        {devices.map((device) => {
          const name = deviceName(device.userAgent);
          return (
            <PanelRow
              key={device.id}
              title={name}
              tag={device.current && <PanelTag>это устройство</PanelTag>}
              hint={lastSeen(device)}
            >
              {!device.current && (
                <Button
                  variant="secondary"
                  size="sm"
                  aria-label={`Выйти на устройстве ${name}`}
                  disabled={busy}
                  onClick={() =>
                    void run(
                      signOutDevice(signOutDeviceArgs(device.id)),
                      "Вход завершён",
                    )
                  }
                >
                  Выйти
                </Button>
              )}
            </PanelRow>
          );
        })}
      </PanelRows>
      {devices.some((device) => !device.current) && (
        <Button
          size="sm"
          disabled={busy}
          onClick={() =>
            void run(
              signOutOthers(signOutOthersArgs),
              "Остался только этот вход",
            )
          }
          className="self-end bg-[#3a1b22] text-[#ff9aa6] hover:bg-[#4a222b]"
        >
          Выйти на всех, кроме этого
        </Button>
      )}
    </Panel>
  );
}

export function DevicesSection() {
  const brand = useBrand();
  const result = useAtomValue(profileAtom);
  const reload = useAtomRefresh(profileAtom);
  const [stalled, restartWait] = useStalled(AsyncResult.isInitial(result));

  return (
    <>
      {AsyncResult.isSuccess(result) ? (
        <Devices devices={result.value.devices} />
      ) : AsyncResult.isFailure(result) || stalled ? (
        <ServerUnreachable
          onRetry={() => {
            restartWait();
            reload();
          }}
        />
      ) : (
        <Skeleton className="h-52 rounded-[20px]" />
      )}
      {!isDesktop() && brand.id === "gamecrate" && (
        <Panel>
          <PanelTitle
            title="Приложение"
            hint="Играйте в отдельном окне на Windows, macOS или Linux."
          />
          <DownloadLink className="w-fit text-sm font-medium underline underline-offset-4" />
        </Panel>
      )}
    </>
  );
}
