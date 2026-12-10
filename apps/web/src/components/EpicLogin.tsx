// Привязка аккаунта Epic Games по коду с телефона (device code flow, план «Epic Games
// Store», Task 13): «Подключите Epic Games» в профиле открывает `EpicLoginDialog`, тот
// заводит попытку (`epic.linkStart`) и опрашивает её (`epic.linkStatus`) раз в секунду —
// по образцу `SteamQrLogin.tsx`, но без `attemptId` (у игрока не больше одной попытки
// одновременно) и без карты «что нажать» (вход на стороне Epic, а не в клиенте Steam).
// `EpicLoginPanel` — чистая разметка по текущему состоянию попытки, тестируется прямо.
// `EpicLoginScreen` — логика заведения попытки и опроса с `start`/`status`/`cancel` как
// простыми функциями (а не атомами), чтобы тест мог подменить их фейком без настоящего
// сокета — по тому же образцу, что `SteamQrLoginView` в `SteamQrLogin.tsx`. Один эффект
// на «одну попытку» (ключ — `generation`), без отдельного эффекта на `open`: раньше два
// эффекта (один — завести попытку по `[open]`, другой — опрос по `[open, generation]`)
// срабатывали в одном коммите при открытии, и `epic.linkStart` уходил на сервер дважды
// (найдено в код-ревью, round 1). `EpicLoginDialog` теперь только подключает настоящие
// атомы `@/features/account/rpc` к `EpicLoginScreen` и управляет модальным окном
// (монтирование/размонтирование самого экрана при открытии/закрытии — это и
// заводит/отменяет попытку).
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
  startEpicLoginAtom,
} from "@/features/account/rpc";
import { libraryAtom } from "@/features/library/rpc";
import { errorTag } from "@/shared/rpc";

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
    // «Время вышло» — только для настоящего истечения срока (`expired`); для «failed»
    // и «cancelled» показываем причину, если она есть, иначе нейтральную подпись
    // (игрок мог просто закрыть попытку сам — это не «время вышло»).
    const message =
      view.status === "expired"
        ? "Время вышло"
        : view.reason ?? "Вход не завершён";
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

/** Результат одного опроса `epic.linkStatus` — см. `SteamLoginStatusResult` в `SteamQrLogin.tsx`. */
export type EpicLoginStatusResult =
  | { readonly kind: "view"; readonly view: EpicLoginView }
  | { readonly kind: "notFound" }
  | { readonly kind: "error" };

/**
 * Логика заведения попытки и опроса; `start`/`status`/`cancel` — вызовы RPC как простые
 * функции (а не атомы), чтобы тест мог подменить их фейком без настоящего сокета —
 * как `start`/`status` у `SteamQrLoginView`. Заводит попытку при монтировании и по
 * «Получить новый код» (`begin`, ключ — `generation`) — **один** эффект на оба действия,
 * чтобы не повторилась ошибка I1 (второй эффект на `[open]` заводил бы попытку ещё раз
 * в том же коммите). Монтирует/размонтирует эту вьюшку сам `EpicLoginDialog` только пока
 * диалог открыт — так открытие/закрытие диалога и заводит/отменяет попытку без отдельного
 * эффекта на `open`.
 */
export function EpicLoginScreen({
  onDone,
  start,
  status,
  cancel,
  pollMs = POLL_MS,
}: {
  /** Попытка дошла до «Готово» — диалог сам решает, что обновить перед закрытием. */
  onDone: () => void;
  start: () => Promise<EpicLoginView | null>;
  status: () => Promise<EpicLoginStatusResult>;
  /** Отменить попытку на сервере (при размонтировании, если она была pending/waiting). */
  cancel: () => void;
  pollMs?: number;
}) {
  const [view, setView] = useState<EpicLoginView | null>(null);
  const [generation, setGeneration] = useState(0);
  const viewRef = useRef(view);
  viewRef.current = view;
  // В рефах — чтобы эффект не перезапускался из-за новых инлайн-функций от родителя
  // (`EpicLoginDialog` создаёт их каждый рендер) и при этом звал свежую версию.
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

  // Завести попытку и опрашивать её раз в `pollMs`, пока статус не терминальный — строго
  // по очереди, как у Steam. Один эффект на одну попытку (ключ — `generation`).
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
      if (result.view.status === "pending" || result.view.status === "waiting") {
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

  // Отмена на сервере при размонтировании (диалог закрылся), если попытка была
  // pending/waiting — лучшая попытка, результат не ждём.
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
 * Модальное окно «Подключите Epic Games»: подключает настоящие атомы
 * `@/features/account/rpc` к `EpicLoginScreen` и управляет модальным окном.
 * `EpicLoginScreen` монтируется только пока `open` — так открытие диалога заводит
 * попытку, а закрытие (чем бы оно ни было вызвано: «Отмена», Escape или родитель)
 * отменяет её, без отдельного эффекта на `open` в этом компоненте (см. комментарий
 * у `EpicLoginScreen` — там же обнаружилась ошибка I1).
 * «Готово» обновляет статус Epic и библиотеку (`epicStatusAtom`/`libraryAtom`), чтобы
 * профиль и библиотека увидели итог без лишнего клика «Обновить».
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

/** Тип компонента `EpicLoginDialog` — для DI-пропа `EpicLogin` в `LoginMethods`. */
export type EpicLoginDialogComponent = (props: {
  open: boolean;
  onClose: () => void;
}) => React.ReactElement | null;
