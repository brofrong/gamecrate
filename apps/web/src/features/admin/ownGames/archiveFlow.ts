import { useAtomSet } from "@effect/atom-react";
import { Exit } from "effect";
import * as React from "react";
import {
  adminCancelOwnUploadArgs,
  adminCancelOwnUploadAtom,
  adminCompleteOwnUploadArgs,
  adminCompleteOwnUploadAtom,
  adminOwnUploadStatusAtom,
  adminStartOwnUploadArgs,
  adminStartOwnUploadAtom,
} from "@/features/admin/rpc";
import { RequestRejected } from "./http";
import { uploadArchive } from "./upload";

export const SERVER_ERROR = "Сервер не ответил. Попробуйте ещё раз.";
const CLOSED = "Загрузка уже закрыта или отменена";

/** Ожидаемый отказ: `message` показывается админу как есть; пустой — текст уже у поля. */
export class Stop extends Error {}

/** Сбой загрузки — текстом для админа, без голых кодов ответа там, где причина известна. */
export const failureText = (cause: unknown): string => {
  if (cause instanceof Stop) return cause.message;
  if (cause instanceof RequestRejected) {
    if (cause.status === 404 || cause.status === 409) return CLOSED;
    if (cause.status === 403) return "Нет доступа: войдите заново";
    if (cause.status === 400)
      return "Часть архива не совпала с начатой загрузкой";
  }
  return `Не удалось: ${cause instanceof Error ? cause.message : String(cause)}`;
};

const START_REFUSED = {
  notFound: "Игры уже нет",
  tooLarge: "Архив слишком большой",
  badFormat: "Нужен архив .tar.gz, .tar.zst или .zip",
} as const;

type Target = {
  readonly versionId: string;
  readonly partBytes: number;
  readonly done: ReadonlySet<number>;
};

export type SendOptions = {
  readonly signal: AbortSignal;
  /** `false` — отправка устарела: после каждого await она молча выходит. */
  readonly isCurrent: () => boolean;
  readonly onStep: (step: string) => void;
  readonly onProgress: (sentBytes: number) => void;
  readonly onVersion?: (versionId: string) => void;
};

/**
 * Загрузка архива версии для «Добавить игру» и «Новая версия». Версия, заведённая под файл
 * и команду, запоминается: повтор после сбоя досылает в неё части, которых api не видит, а
 * не заводит ещё одну `uploading`-версию со своей загрузкой в S3.
 */
export function useArchiveUpload() {
  const started = React.useRef<{
    readonly file: File;
    readonly command: string;
    readonly versionId: string;
  } | null>(null);
  const startUpload = useAtomSet(adminStartOwnUploadAtom, {
    mode: "promiseExit",
  });
  const uploadStatus = useAtomSet(adminOwnUploadStatusAtom, {
    mode: "promiseExit",
  });
  const completeUpload = useAtomSet(adminCompleteOwnUploadAtom, {
    mode: "promiseExit",
  });
  const cancelUpload = useAtomSet(adminCancelOwnUploadAtom, {
    mode: "promiseExit",
  });

  /** Части, которые уже в S3; `"notFound"` — загрузка собрана (ждёт проверки) или отменена. */
  const partsOf = async (versionId: string): Promise<Target | "notFound"> => {
    const exit = await uploadStatus({ payload: { versionId } });
    if (Exit.isFailure(exit)) throw new Stop(SERVER_ERROR);
    if (exit.value === "notFound") return "notFound";
    return {
      versionId,
      partBytes: exit.value.partBytes,
      done: new Set(exit.value.parts),
    };
  };

  /** Части не из `done`, затем закрытие загрузки; `false` — отправка устарела. */
  const sendParts = async (
    file: File,
    target: Target,
    { signal, isCurrent, onStep, onProgress }: SendOptions,
  ): Promise<boolean> => {
    onStep("Загружаем архив…");
    await uploadArchive(file, target, {
      onProgress: (bytes) => {
        if (isCurrent()) onProgress(bytes);
      },
      signal,
    });
    if (!isCurrent()) return false;
    onStep("Закрываем загрузку…");
    const exit = await completeUpload(
      adminCompleteOwnUploadArgs(target.versionId),
    );
    if (!isCurrent()) return false;
    if (Exit.isFailure(exit)) throw new Stop(SERVER_ERROR);
    // Повтор перечитает части через `uploadStatus` и дошлёт только недостающие.
    if (exit.value === "missingParts")
      throw new Stop("Не все части архива дошли. Попробуйте ещё раз.");
    if (exit.value === "notFound") throw new Stop(CLOSED);
    return true;
  };

  /** Архив `file` с командой `command` в новую версию игры или в уже заведённую под них. */
  const send = async (
    appId: number,
    file: File,
    command: string,
    options: SendOptions,
  ): Promise<boolean> => {
    const { isCurrent, onStep, onVersion } = options;
    const previous = started.current;
    let target: Target;
    if (
      previous !== null &&
      previous.file === file &&
      previous.command === command
    ) {
      onVersion?.(previous.versionId);
      onStep("Проверяем, что уже загружено…");
      const parts = await partsOf(previous.versionId);
      if (!isCurrent()) return false;
      if (parts === "notFound") {
        // Собранную загрузку не отличить от отменённой: мог потеряться ответ `completeUpload`.
        // Повтор закрытия на собранной отвечает "ok", на отменённой — "notFound".
        onStep("Закрываем загрузку…");
        const exit = await completeUpload(
          adminCompleteOwnUploadArgs(previous.versionId),
        );
        if (!isCurrent()) return false;
        if (Exit.isFailure(exit)) throw new Stop(SERVER_ERROR);
        started.current = null;
        if (exit.value === "ok") return true;
        throw new Stop(CLOSED);
      }
      target = parts;
    } else {
      // Иначе старая версия висит в `uploading`, а её части — в S3. Исход не важен: на уже
      // закрытую загрузку api тоже отвечает "ok", а сбой отмены не мешает начать новую.
      if (previous !== null) {
        await cancelUpload(adminCancelOwnUploadArgs(previous.versionId));
        if (!isCurrent()) return false;
        started.current = null;
      }
      onStep("Начинаем загрузку…");
      const exit = await startUpload(
        adminStartOwnUploadArgs({
          appId,
          fileName: file.name,
          sizeBytes: file.size,
          command,
        }),
      );
      if (!isCurrent()) return false;
      if (Exit.isFailure(exit)) throw new Stop(SERVER_ERROR);
      const result = exit.value;
      if (typeof result === "string") throw new Stop(START_REFUSED[result]);
      started.current = { file, command, versionId: result.versionId };
      onVersion?.(result.versionId);
      target = { ...result, done: new Set() };
    }
    const sent = await sendParts(file, target, options);
    if (sent) started.current = null;
    return sent;
  };

  /** Забыть заведённую версию (всю или только `versionId`): следующая отправка заведёт новую. */
  const forget = (versionId?: string) => {
    if (versionId === undefined || started.current?.versionId === versionId)
      started.current = null;
  };

  return { send, partsOf, sendParts, forget };
}
