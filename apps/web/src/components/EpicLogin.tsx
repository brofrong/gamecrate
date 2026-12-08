// Привязка аккаунта Epic Games по коду с телефона (device code flow, план «Epic Games
// Store», Task 13): «Подключите Epic Games» в профиле открывает `EpicLoginDialog`, тот
// заводит попытку (`epic.linkStart`) и опрашивает её (`epic.linkStatus`) раз в секунду —
// по образцу `SteamQrLogin.tsx`, но без `attemptId` (у игрока не больше одной попытки
// одновременно) и без карты «что нажать» (вход на стороне Epic, а не в клиенте Steam).
// `EpicLoginPanel` — чистая разметка по текущему состоянию попытки, тестируется прямо.
import { type EpicLoginView, epicLoginRetryReason } from "@cg/rpc";
import { useAtomRefresh, useAtomSet } from "@effect/atom-react";
import { Exit } from "effect";
import { LoaderCircle } from "lucide-react";
import QRCode from "qrcode";
import type * as React from "react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  cancelEpicLoginAtom,
  epicLoginStatusAtom,
  epicStatusAtom,
  errorTag,
  libraryAtom,
  startEpicLoginAtom,
} from "@/rpc";

/** Между опросами попытки привязки («раз в 1 с», как у Steam). */
const POLL_MS = 1_000;

/** Переживаем отдельные сетевые сбои опроса, но не вечно — см. `SteamQrLogin.tsx`. */
const MAX_CONSECUTIVE_FAILURES = 10;

/**
 * Предупреждение о неофициальном пути входа (как у Heroic/Legendary — тех же
 * библиотек, которыми логинится агент; Epic может перекрыть его без предупреждения).
 */
const UNOFFICIAL_WARNING =
  "Вход идёт неофициальным путём, как в Heroic и Legendary. Epic может его изменить без предупреждения.";

const STEPS_HINT =
  "Откройте ссылку на телефоне → войдите в Epic → подтвердите";

/**
 * Разметка экрана «Подключите Epic Games» по текущему состоянию попытки (`view`):
 * `pending` — код ещё не пришёл (спиннер); `waiting` — QR из `verifyUrl`, крупный
 * `userCode`, шаги и предупреждение; `expired`/`failed`/`cancelled` — причина и кнопка
 * «Получить новый код»; `done` — зовёт `onClose` один раз (диалог решает, что делать
 * дальше — обновить статус/библиотеку и закрыться).
 */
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

  // QR рисуем, только когда код готов и ждём подтверждения на телефоне.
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

  // «Готово» — зовём `onClose` один раз; диалог сам решает, что обновить перед закрытием.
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

  if (failed) {
    return (
      <div className="flex flex-col items-center gap-4 text-center">
        <p className="text-sm text-destructive">
          {view.reason ?? "Время вышло"}
        </p>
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

/**
 * Модальное окно «Подключите Epic Games»: заводит попытку при открытии, опрашивает её
 * раз в секунду до терминального статуса (по образцу `SteamQrLoginView`/`...Dialog`, но
 * без `attemptId` — методы `epic.*` работают с единственной активной попыткой игрока).
 * Закрытие пока попытка `pending`/`waiting` отменяет её на сервере (`epic.linkCancel`,
 * лучшая попытка — результат не ждём); `done` вместо этого обновляет статус Epic и
 * библиотеку (`epicStatusAtom`/`libraryAtom`), чтобы профиль и библиотека увидели итог
 * без лишнего клика «Обновить».
 */
export function EpicLoginDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const [view, setView] = useState<EpicLoginView | null>(null);
  const [generation, setGeneration] = useState(0);
  const viewRef = useRef(view);
  viewRef.current = view;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const startCall = useAtomSet(startEpicLoginAtom, { mode: "promiseExit" });
  const statusCall = useAtomSet(epicLoginStatusAtom, { mode: "promiseExit" });
  const cancelCall = useAtomSet(cancelEpicLoginAtom, { mode: "promiseExit" });
  const refreshStatus = useAtomRefresh(epicStatusAtom);
  const refreshLibrary = useAtomRefresh(libraryAtom);

  const begin = () => {
    setView(null);
    setGeneration((g) => g + 1);
  };

  // Завести новую попытку при открытии диалога и по «Получить новый код».
  useEffect(() => {
    if (open) begin();
  }, [open]);

  // Опрос раз в `POLL_MS`, пока статус не терминальный — строго по очереди, как у Steam.
  useEffect(() => {
    if (!open) return;
    let stopped = false;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = (fn: () => void) => {
      if (!stopped) timer = setTimeout(fn, POLL_MS);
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
      const exit = await statusCall({ payload: undefined });
      if (stopped) return;
      if (Exit.isSuccess(exit)) {
        failures = 0;
        setView(exit.value);
        if (exit.value.status === "pending" || exit.value.status === "waiting") {
          schedule(() => void poll());
        }
        return;
      }
      if (errorTag(exit.cause) === "EpicLoginNotFound") {
        giveUp();
        return;
      }
      failures += 1;
      if (failures >= MAX_CONSECUTIVE_FAILURES) giveUp();
      else schedule(() => void poll());
    };
    const start = async () => {
      const exit = await startCall({ payload: undefined });
      if (stopped) return;
      if (!Exit.isSuccess(exit)) {
        giveUp();
        return;
      }
      setView(exit.value);
      if (exit.value.status === "pending" || exit.value.status === "waiting") {
        schedule(() => void poll());
      }
    };
    void start();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react/exhaustive-deps
  }, [open, generation]);

  const handleClose = () => {
    const current = viewRef.current;
    if (current !== null && (current.status === "pending" || current.status === "waiting")) {
      void cancelCall({ payload: undefined });
    }
    if (current !== null && current.status === "done") {
      refreshStatus();
      refreshLibrary();
    }
    onCloseRef.current();
  };

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") handleClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
    // eslint-disable-next-line react/exhaustive-deps
  }, [open]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="flex max-h-full w-full max-w-md flex-col gap-4 overflow-y-auto rounded-lg border bg-background p-6 shadow-lg">
        <p className="text-lg font-medium text-center">Подключите Epic Games</p>
        {view === null ? (
          <div className="flex justify-center">
            <LoaderCircle className="size-6 animate-spin" />
          </div>
        ) : (
          <EpicLoginPanel view={view} onRetry={begin} onClose={handleClose} />
        )}
        <Button variant="ghost" className="self-center" onClick={handleClose}>
          Отмена
        </Button>
      </div>
    </div>
  );
}

/** Тип компонента `EpicLoginDialog` — для DI-пропа `EpicLogin` в `LoginMethods`. */
export type EpicLoginDialogComponent = (props: {
  open: boolean;
  onClose: () => void;
}) => React.ReactElement | null;
