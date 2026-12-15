// Device code flow по образцу `SteamQrLogin.tsx`, но без `attemptId` (у игрока не больше одной
// попытки) и без карты «что нажать» (вход идёт на стороне Epic).
import {
  EPIC_ACCOUNT_URL,
  type EpicLoginView,
  epicLoginRetryReason,
  isEpicCorrectiveActionReason,
} from "@cg/rpc";
import { useAtomRefresh, useAtomSet } from "@effect/atom-react";
import { Exit } from "effect";
import { ExternalLink, LoaderCircle, UserRoundCheck } from "lucide-react";
import QRCode from "qrcode";
import type * as React from "react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/shared/ui/button";
import {
  cancelEpicLoginAtom,
  epicLoginStatusAtom,
  epicStatusAtom,
  startEpicLoginAtom,
} from "@/features/account/rpc";
import { libraryAtom } from "@/features/library/rpc";
import { errorTag } from "@/shared/rpc";

const POLL_MS = 1_000;

/** Переживаем отдельные сетевые сбои опроса, но не вечно — см. `SteamQrLogin.tsx`. */
const MAX_CONSECUTIVE_FAILURES = 10;

/** Агент входит теми же библиотеками, что Heroic/Legendary, — Epic может перекрыть путь. */
const UNOFFICIAL_WARNING =
  "Вход идёт неофициальным путём, как в Heroic и Legendary. Epic может его изменить без предупреждения.";

const STEPS_HINT = "Откройте ссылку на телефоне → войдите в Epic → подтвердите";

/** На `done` зовёт `onClose` ровно один раз. */
export function EpicLoginPanel({
  view,
  onRetry,
  onClose,
}: {
  view: EpicLoginView;
  onRetry: () => void;
  onClose: () => void;
}) {
  const [svg, setSvg] = useState<string | null>(null);
  const doneFired = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (view.status !== "waiting" || view.verifyUrl === null) {
      setSvg(null);
      return;
    }
    let cancelled = false;
    void QRCode.toString(view.verifyUrl, { type: "svg" }).then((markup) => {
      if (!cancelled) setSvg(markup);
    });
    return () => {
      cancelled = true;
    };
  }, [view.status, view.verifyUrl]);

  useEffect(() => {
    if (view.status === "done" && !doneFired.current) {
      doneFired.current = true;
      onCloseRef.current();
    }
  }, [view.status]);

  const failed =
    view.status === "expired" ||
    view.status === "failed" ||
    view.status === "cancelled";

  if (
    view.status === "failed" &&
    view.reason !== null &&
    isEpicCorrectiveActionReason(view.reason)
  )
    return <EpicCorrectiveAction reason={view.reason} onRetry={onRetry} />;

  if (failed) {
    // «Время вышло» — только для `expired`: отменённую игроком попытку так не называем.
    const message =
      view.status === "expired"
        ? "Время вышло"
        : (view.reason ?? "Вход не завершён");
    return (
      <div className="flex flex-col items-center gap-4 text-center">
        <p className="text-sm text-destructive">{message}</p>
        <Button onClick={onRetry}>Получить новый код</Button>
      </div>
    );
  }

  if (view.userCode === null || view.verifyUrl === null) {
    return (
      <div className="flex justify-center">
        <LoaderCircle className="size-6 animate-spin" />
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center gap-4 text-center">
      {svg !== null && (
        <div
          className="size-48 [&_svg]:size-full"
          // eslint-disable-next-line react/no-danger -- разметка — доверенный SVG от локальной библиотеки `qrcode`.
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      )}
      <p className="text-3xl font-bold tracking-widest">{view.userCode}</p>
      {view.status === "done" ? (
        <p className="text-sm font-medium">Готово</p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">{STEPS_HINT}</p>
          <p className="text-xs text-muted-foreground">{UNOFFICIAL_WARNING}</p>
        </>
      )}
    </div>
  );
}

/** Epic не пускает аккаунт, пока владелец не сделает что-то на epicgames.com: новый код без этого не поможет. */
function EpicCorrectiveAction({
  reason,
  onRetry,
}: {
  reason: string;
  onRetry: () => void;
}) {
  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-start gap-3">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted">
          <UserRoundCheck className="size-5" />
        </div>
        <div className="flex flex-col gap-1">
          <p className="font-medium">{reason}</p>
          <p className="text-sm text-muted-foreground">
            Без этого Epic не пускает аккаунт в GameCrate. Повторный вход тут не
            поможет.
          </p>
        </div>
      </div>
      <ol className="list-decimal space-y-2 pl-5 text-sm">
        <li>
          Откройте{" "}
          <a
            href={EPIC_ACCOUNT_URL}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-primary underline-offset-4 hover:underline"
          >
            аккаунт на epicgames.com
            <ExternalLink className="size-3.5" />
          </a>{" "}
          и войдите тем же аккаунтом.
        </li>
        <li>Согласитесь с тем, что попросит Epic.</li>
        <li>Вернитесь сюда и нажмите «Подключить снова».</li>
      </ol>
      <Button onClick={onRetry}>Подключить снова</Button>
    </div>
  );
}

/** Результат одного опроса `epic.linkStatus` — см. `SteamLoginStatusResult` в `SteamQrLogin.tsx`. */
export type EpicLoginStatusResult =
  | { readonly kind: "view"; readonly view: EpicLoginView }
  | { readonly kind: "notFound" }
  | { readonly kind: "error" };

/**
 * RPC — простыми функциями, а не атомами: тест подменяет их без сокета. Заведение попытки при
 * монтировании и по «Получить новый код» — **один** эффект (ключ `generation`): отдельный эффект
 * на `open` в том же коммите заводил бы попытку второй раз.
 */
export function EpicLoginScreen({
  onDone,
  start,
  status,
  cancel,
  pollMs = POLL_MS,
}: {
  onDone: () => void;
  start: () => Promise<EpicLoginView | null>;
  status: () => Promise<EpicLoginStatusResult>;
  cancel: () => void;
  pollMs?: number;
}) {
  const [view, setView] = useState<EpicLoginView | null>(null);
  const [generation, setGeneration] = useState(0);
  const viewRef = useRef(view);
  viewRef.current = view;
  // Родитель создаёт функции каждый рендер — ref, чтобы эффект не перезапускался.
  const startRef = useRef(start);
  startRef.current = start;
  const statusRef = useRef(status);
  statusRef.current = status;
  const cancelRef = useRef(cancel);
  cancelRef.current = cancel;

  const begin = () => {
    setView(null);
    setGeneration((g) => g + 1);
  };

  // Опросы строго по очереди, как у Steam.
  useEffect(() => {
    let stopped = false;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = (fn: () => void) => {
      if (!stopped) timer = setTimeout(fn, pollMs);
    };
    const giveUp = () => {
      stopped = true;
      setView({
        status: "failed",
        userCode: null,
        verifyUrl: null,
        expiresAt: null,
        reason: epicLoginRetryReason,
      });
    };
    const poll = async () => {
      const result = await statusRef.current();
      if (stopped) return;
      if (result.kind === "notFound") {
        giveUp();
        return;
      }
      if (result.kind === "error") {
        failures += 1;
        if (failures >= MAX_CONSECUTIVE_FAILURES) giveUp();
        else schedule(() => void poll());
        return;
      }
      failures = 0;
      setView(result.view);
      if (
        result.view.status === "pending" ||
        result.view.status === "waiting"
      ) {
        schedule(() => void poll());
      }
    };
    const run = async () => {
      const first = await startRef.current();
      if (stopped) return;
      if (first === null) {
        giveUp();
        return;
      }
      setView(first);
      if (first.status === "pending" || first.status === "waiting") {
        schedule(() => void poll());
      }
    };
    void run();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [generation, pollMs]);

  // Отмена при размонтировании — без ожидания результата.
  useEffect(() => {
    return () => {
      const current = viewRef.current;
      if (
        current !== null &&
        (current.status === "pending" || current.status === "waiting")
      ) {
        cancelRef.current();
      }
    };
  }, []);

  if (view === null) {
    return (
      <div className="flex justify-center">
        <LoaderCircle className="size-6 animate-spin" />
      </div>
    );
  }
  return <EpicLoginPanel view={view} onRetry={begin} onClose={onDone} />;
}

/**
 * `EpicLoginScreen` смонтирован только пока `open`: открытие заводит попытку, любое закрытие
 * отменяет — без эффекта на `open`. «Готово» обновляет статус Epic и библиотеку.
 */
export function EpicLoginDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const startCall = useAtomSet(startEpicLoginAtom, { mode: "promiseExit" });
  const statusCall = useAtomSet(epicLoginStatusAtom, { mode: "promiseExit" });
  const cancelCall = useAtomSet(cancelEpicLoginAtom, { mode: "promiseExit" });
  const refreshStatus = useAtomRefresh(epicStatusAtom);
  const refreshLibrary = useAtomRefresh(libraryAtom);

  const handleDone = () => {
    refreshStatus();
    refreshLibrary();
    onCloseRef.current();
  };

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCloseRef.current();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="flex max-h-full w-full max-w-md flex-col gap-4 overflow-y-auto rounded-lg border bg-background p-6 shadow-lg">
        <p className="text-lg font-medium text-center">Подключите Epic Games</p>
        <EpicLoginScreen
          onDone={handleDone}
          start={async () => {
            const exit = await startCall({ payload: undefined });
            return Exit.isSuccess(exit) ? exit.value : null;
          }}
          status={async () => {
            const exit = await statusCall({ payload: undefined });
            if (Exit.isSuccess(exit)) return { kind: "view", view: exit.value };
            return errorTag(exit.cause) === "EpicLoginNotFound"
              ? { kind: "notFound" }
              : { kind: "error" };
          }}
          cancel={() => void cancelCall({ payload: undefined })}
        />
        <Button
          variant="ghost"
          className="self-center"
          onClick={() => onCloseRef.current()}
        >
          Отмена
        </Button>
      </div>
    </div>
  );
}

/** Для DI-пропа `EpicLogin` в `LoginMethods`. */
export type EpicLoginDialogComponent = (props: {
  open: boolean;
  onClose: () => void;
}) => React.ReactElement | null;
