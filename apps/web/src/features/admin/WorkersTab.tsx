// Остановку сессии подтверждает `routes/admin.tsx` (`onStop`).
import type { AdminRegion, AdminWorker } from "@cg/rpc";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { Exit } from "effect";
import { AsyncResult } from "effect/reactivity";
import * as React from "react";
import { toast } from "sonner";
import {
  AddWorkerDialog,
  IssueCodeDialog,
} from "@/features/admin/AddWorkerDialog";
import { ClassesCard } from "@/features/admin/ClassesCard";
import { CloudArchive } from "@/features/admin/CloudArchive";
import { CloudPanel } from "@/features/admin/CloudPanel";
import { FailuresCard } from "@/features/admin/FailuresCard";
import { Polled } from "@/features/admin/Polled";
import { RegionsCard } from "@/features/admin/RegionsCard";
import { WorkerCard } from "@/features/admin/WorkerCard";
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
import { Skeleton } from "@/shared/ui/skeleton";
import {
  adminClassesAtom,
  adminCloudAtom,
  adminIssueWorkerCodeArgs,
  adminIssueWorkerCodeAtom,
  adminRegionsAtom,
  adminRevokeWorkerArgs,
  adminRevokeWorkerAtom,
  adminSessionsAtom,
  adminSetDrainingArgs,
  adminSetDrainingAtom,
  adminSetWorkerClassArgs,
  adminSetWorkerClassAtom,
  adminSetWorkerRegionArgs,
  adminSetWorkerRegionAtom,
  adminWorkersAtom,
} from "@/features/admin/rpc";
import { usePolledValue } from "@/shared/lib/usePolling";

function ListSkeleton() {
  return (
    <div className="flex flex-col gap-4">
      <Skeleton className="h-64 w-full" />
      <Skeleton className="h-24 w-full" />
    </div>
  );
}

/**
 * Группы в порядке `position`, «Без региона» — последняя. Туда же идёт сервер, чей
 * `regionId` указывает на уже удалённый регион: он всё равно должен быть виден.
 * Регион без серверов в группы не попадает.
 */
function groupWorkersByRegion(
  workers: ReadonlyArray<AdminWorker>,
  regions: ReadonlyArray<AdminRegion>,
): ReadonlyArray<{ label: string; workers: ReadonlyArray<AdminWorker> }> {
  const sorted = [...regions].sort((a, b) => a.position - b.position);
  const regionIds = new Set(regions.map((region) => region.id));
  const groups = sorted
    .map((region) => ({
      label: region.name,
      workers: workers.filter((worker) => worker.regionId === region.id),
    }))
    .filter((group) => group.workers.length > 0);
  const noRegion = workers.filter(
    (worker) => worker.regionId === null || !regionIds.has(worker.regionId),
  );
  if (noRegion.length > 0)
    groups.push({ label: "Без региона", workers: noRegion });
  return groups;
}

/** «Отозвать доступ» с подтверждением: `worker` — какой сервер спрашиваем, `null` — диалог закрыт. */
function RevokeWorkerDialog({
  worker,
  onClose,
}: {
  worker: AdminWorker | null;
  onClose: () => void;
}) {
  const revoke = useAtomSet(adminRevokeWorkerAtom, { mode: "promiseExit" });

  const onConfirm = async () => {
    if (worker === null) return;
    const exit = await revoke(adminRevokeWorkerArgs(worker.id));
    if (Exit.isFailure(exit)) toast.error("Не удалось отозвать доступ");
    else if (!exit.value) toast.error("У сервера нет кода или токена");
    else toast.success(`${worker.id}: доступ отозван`);
  };

  return (
    <AlertDialog
      open={worker !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{`Отозвать доступ сервера ${worker?.id ?? ""}?`}</AlertDialogTitle>
          <AlertDialogDescription>
            Сервер отключится и не сможет подключиться, пока не получит новый
            код.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Отмена</AlertDialogCancel>
          <AlertDialogAction onClick={() => void onConfirm()}>
            Отозвать доступ
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function WorkersTab({
  onStop,
}: {
  onStop: (sessionId: string) => void;
}) {
  const workers = usePolledValue(adminWorkersAtom);
  const failuresAtom = adminSessionsAtom(true);
  const failures = usePolledValue(failuresAtom);
  const classesResult = usePolledValue(adminClassesAtom);
  const regionsResult = usePolledValue(adminRegionsAtom);
  // Без опроса: `adminCloudAtom` уже опрашивает `CloudPanel` на этой же вкладке.
  const cloudResult = useAtomValue(adminCloudAtom);
  const archivedCount = AsyncResult.isSuccess(cloudResult)
    ? cloudResult.value.archivedCount
    : 0;
  // Пока список не пришёл (или упал) — пустой: карточка всё равно покажет текущее значение.
  const classes = AsyncResult.isSuccess(classesResult)
    ? classesResult.value
    : [];
  const regions = AsyncResult.isSuccess(regionsResult)
    ? regionsResult.value
    : [];
  const setDraining = useAtomSet(adminSetDrainingAtom, {
    mode: "promiseExit",
  });
  const setWorkerClass = useAtomSet(adminSetWorkerClassAtom, {
    mode: "promiseExit",
  });
  const setWorkerRegion = useAtomSet(adminSetWorkerRegionAtom, {
    mode: "promiseExit",
  });
  const issueCode = useAtomSet(adminIssueWorkerCodeAtom, {
    mode: "promiseExit",
  });
  // Опрос перерисовывает вкладку раз в 5 с — «сигнал … назад» и «Идёт» считаются от этого.
  const now = Date.now();
  const [issuedCode, setIssuedCode] = React.useState<{
    readonly workerId: string;
    readonly code: string;
    readonly expiresAt: string;
  } | null>(null);
  const [revokeTarget, setRevokeTarget] = React.useState<AdminWorker | null>(
    null,
  );

  const onDraining = async (worker: AdminWorker, draining: boolean) => {
    const exit = await setDraining(adminSetDrainingArgs(worker.id, draining));
    if (Exit.isFailure(exit))
      toast.error("Не удалось переключить обслуживание");
    else if (!exit.value) toast.error("Воркер не найден");
    else
      toast.success(
        draining
          ? `${worker.id} на обслуживании: новые сессии и установки туда не пойдут`
          : `${worker.id} снова в работе`,
      );
  };

  const onSetClass = async (worker: AdminWorker, classId: string | null) => {
    const exit = await setWorkerClass(
      adminSetWorkerClassArgs(worker.id, classId),
    );
    if (Exit.isFailure(exit)) toast.error("Не удалось назначить класс");
    else if (!exit.value) toast.error("Воркер не найден");
    else toast.success(`${worker.id}: класс обновлён`);
  };

  const onSetRegion = async (worker: AdminWorker, regionId: string | null) => {
    const exit = await setWorkerRegion(
      adminSetWorkerRegionArgs(worker.id, regionId),
    );
    if (Exit.isFailure(exit)) toast.error("Не удалось назначить регион");
    else if (!exit.value) toast.error("Сервер или регион не найден");
    else toast.success(`${worker.id}: регион обновлён`);
  };

  const onIssueCode = async (worker: AdminWorker) => {
    const exit = await issueCode(adminIssueWorkerCodeArgs(worker.id));
    if (Exit.isFailure(exit)) toast.error("Не удалось выпустить код");
    else if (exit.value === "notFound") toast.error("Сервер не найден");
    else setIssuedCode({ workerId: worker.id, ...exit.value });
  };

  return (
    <div className="flex flex-col gap-6">
      <ClassesCard />
      <RegionsCard />
      <CloudPanel classes={classes} regions={regions} />
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold">Серверы</h2>
        <AddWorkerDialog regions={regions} />
      </div>
      <Polled
        result={workers}
        error="Не удалось загрузить воркеры"
        skeleton={<ListSkeleton />}
      >
        {(value) =>
          value.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Воркеров нет: ни один агент ещё не подключался.
            </p>
          ) : (
            groupWorkersByRegion(value, regions).map((group) => (
              <div key={group.label} className="flex flex-col gap-4">
                <h3 className="text-base font-semibold text-muted-foreground">
                  {group.label}
                </h3>
                {group.workers.map((worker) => (
                  <WorkerCard
                    key={worker.id}
                    worker={worker}
                    now={now}
                    classes={classes}
                    regions={regions}
                    onStop={onStop}
                    onDraining={(draining) => void onDraining(worker, draining)}
                    onSetClass={(classId) => void onSetClass(worker, classId)}
                    onSetRegion={(regionId) =>
                      void onSetRegion(worker, regionId)
                    }
                    onIssueCode={() => void onIssueCode(worker)}
                    onRevoke={() => setRevokeTarget(worker)}
                  />
                ))}
              </div>
            ))
          )
        }
      </Polled>
      <CloudArchive count={archivedCount} />
      <Polled
        result={failures}
        error="Не удалось загрузить сбои"
        skeleton={<Skeleton className="h-24 w-full" />}
      >
        {(value) => <FailuresCard sessions={value.recent} />}
      </Polled>
      <IssueCodeDialog
        worker={issuedCode}
        onClose={() => setIssuedCode(null)}
      />
      <RevokeWorkerDialog
        worker={revokeTarget}
        onClose={() => setRevokeTarget(null)}
      />
    </div>
  );
}
