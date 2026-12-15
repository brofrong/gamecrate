import {
  type AdminOwnGameCopy,
  type AdminOwnGameDetail,
  type AdminOwnGameVersion,
  type OwnGameImages,
  ownGameAssetUrl,
} from "@cg/rpc";
import { useAtomRefresh, useAtomSet } from "@effect/atom-react";
import { Exit } from "effect";
import { LoaderCircle, Plus } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { formatBytes } from "@/features/admin/adminFormat";
import { Polled } from "@/features/admin/Polled";
import {
  adminCancelOwnUploadArgs,
  adminCancelOwnUploadAtom,
  adminDeleteOwnGameArgs,
  adminDeleteOwnGameAtom,
  adminOwnGameAtom,
  adminRetryOwnCopyArgs,
  adminRetryOwnCopyAtom,
  adminSaveOwnGameCardArgs,
  adminSaveOwnGameCardAtom,
  adminSetOwnGamePublishedArgs,
  adminSetOwnGamePublishedAtom,
} from "@/features/admin/rpc";
import { usePolledValue } from "@/shared/lib/usePolling";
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
import { Card, CardContent, CardHeader, CardTitle } from "@/shared/ui/card";
import { Skeleton } from "@/shared/ui/skeleton";
import { Switch } from "@/shared/ui/switch";
import {
  ArchiveUpload,
  archiveError,
  CommandField,
  isValidCommand,
} from "./ArchiveUpload";
import {
  failureText,
  type SendOptions,
  SERVER_ERROR,
  Stop,
  useArchiveUpload,
} from "./archiveFlow";
import {
  CardFields,
  type CardValues,
  cardControls,
  cardSource,
} from "./CardFields";
import { CopiesTable } from "./CopiesTable";
import { uploadImage } from "./http";
import {
  ImagePicker,
  type PickedImage,
  type PickedImages,
  saveImages,
} from "./ImagePicker";
import { type ActiveUpload, VersionsList } from "./VersionsList";

const cardValuesOf = (game: AdminOwnGameDetail): CardValues => ({
  name: game.name,
  description: game.description,
  controls: game.controls,
  sourceLabel: game.source?.label ?? "",
  sourceUrl: game.source?.url ?? "",
});

const savedImage = (appId: number, file: string | null): PickedImage | null =>
  file === null
    ? null
    : { preview: ownGameAssetUrl(appId, file), jpeg: null, file };

const pickedImagesOf = (
  appId: number,
  images: OwnGameImages,
): PickedImages => ({
  cover: savedImage(appId, images.cover),
  header: savedImage(appId, images.header),
  hero: savedImage(appId, images.hero),
  screenshots: images.screenshots.flatMap((file) => {
    const image = savedImage(appId, file);
    return image === null ? [] : [image];
  }),
});

const releaseNew = (images: PickedImages) => {
  for (const image of [
    images.cover,
    images.header,
    images.hero,
    ...images.screenshots,
  ])
    if (image?.jpeg != null) URL.revokeObjectURL(image.preview);
};

/** Карточка сохраняется сразу, без новой версии. Опрос страницы форму не перезаписывает. */
function CardEditor({ game }: { game: AdminOwnGameDetail }) {
  const appId = game.appId;
  const [card, setCard] = React.useState(() => cardValuesOf(game));
  const [images, setImages] = React.useState(() =>
    pickedImagesOf(appId, game.images),
  );
  const [saving, setSaving] = React.useState(false);
  const saveCard = useAtomSet(adminSaveOwnGameCardAtom, {
    mode: "promiseExit",
  });

  const onSave = async (event: React.FormEvent) => {
    event.preventDefault();
    const name = card.name.trim();
    if (name === "" || saving) return;
    setSaving(true);
    try {
      const saved = await saveImages(images, (jpeg) =>
        uploadImage(appId, jpeg),
      );
      // Новые картинки уже в S3: повторное сохранение не грузит их снова.
      releaseNew(images);
      setImages(pickedImagesOf(appId, saved));
      const exit = await saveCard(
        adminSaveOwnGameCardArgs({
          appId,
          name,
          description: card.description.trim(),
          controls: cardControls(card),
          source: cardSource(card),
          images: saved,
        }),
      );
      if (Exit.isFailure(exit)) toast.error(SERVER_ERROR);
      else if (exit.value === "notFound") toast.error("Игры уже нет");
      else toast.success("Карточка сохранена");
    } catch (cause) {
      toast.error(`Не удалось сохранить картинки: ${failureText(cause)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form noValidate className="flex flex-col gap-4" onSubmit={onSave}>
      <fieldset disabled={saving} className="flex flex-col gap-4">
        <CardFields values={card} onChange={setCard} />
        <ImagePicker value={images} onChange={setImages} />
      </fieldset>
      <Button
        type="submit"
        className="self-start"
        disabled={saving || card.name.trim() === ""}
      >
        {saving && <LoaderCircle className="animate-spin" />}
        Сохранить
      </Button>
    </form>
  );
}

/**
 * Загрузки страницы: новая версия и «Продолжить». Идёт одна за раз; уход со страницы её
 * обрывает. Как в «Добавить игру», после каждого await устаревший запуск молча выходит.
 */
function useUploads(appId: number) {
  const abort = React.useRef<AbortController | null>(null);
  const [active, setActive] = React.useState<ActiveUpload | null>(null);
  const [cancelling, setCancelling] = React.useState(false);
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const refresh = useAtomRefresh(adminOwnGameAtom(appId));

  const archive = useArchiveUpload();
  const cancelUpload = useAtomSet(adminCancelOwnUploadAtom, {
    mode: "promiseExit",
  });

  React.useEffect(
    () => () => {
      if (abort.current === null) return;
      abort.current.abort();
      abort.current = null;
      toast.info("Загрузка прервана — её можно продолжить на странице игры");
    },
    [],
  );

  const setError = (versionId: string, text: string | null) =>
    setErrors((current) => {
      const next = { ...current };
      if (text === null) delete next[versionId];
      else next[versionId] = text;
      return next;
    });

  const begin = (upload: ActiveUpload) => {
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setActive(upload);
    const isCurrent = () => abort.current === controller;
    const finish = () => {
      if (!isCurrent()) return;
      abort.current = null;
      setActive(null);
    };
    return { controller, isCurrent, finish };
  };

  const sendOptions = (
    controller: AbortController,
    isCurrent: () => boolean,
  ): SendOptions => ({
    signal: controller.signal,
    isCurrent,
    onStep: (step) => setActive((upload) => upload && { ...upload, step }),
    onProgress: (sentBytes) =>
      setActive((upload) => upload && { ...upload, sentBytes }),
    onVersion: (versionId) =>
      setActive((upload) => upload && { ...upload, versionId }),
  });

  /** `true` — версия загружена и закрыта; сбой — `Stop` с текстом для формы. */
  const startNew = async (file: File, command: string): Promise<boolean> => {
    const { controller, isCurrent, finish } = begin({
      kind: "new",
      versionId: null,
      step: "Начинаем загрузку…",
      sentBytes: null,
      sizeBytes: file.size,
    });
    try {
      const sent = await archive.send(
        appId,
        file,
        command,
        sendOptions(controller, isCurrent),
      );
      if (sent) toast.success("Архив загружен, идёт проверка");
      return sent;
    } catch (cause) {
      // Заведённая версия запомнена: повторное «Загрузить» досылает в неё, а не заводит новую.
      if (!isCurrent()) return false;
      throw new Stop(failureText(cause));
    } finally {
      finish();
    }
  };

  const resume = async (version: AdminOwnGameVersion, file: File) => {
    if (file.name !== version.fileName || file.size !== version.sizeBytes) {
      setError(version.id, "Это другой файл");
      return;
    }
    setError(version.id, null);
    const { controller, isCurrent, finish } = begin({
      kind: "resume",
      versionId: version.id,
      step: "Проверяем, что уже загружено…",
      sentBytes: null,
      sizeBytes: file.size,
    });
    try {
      const target = await archive.partsOf(version.id);
      if (!isCurrent()) return;
      // Так api отвечает и на собранную загрузку, которая ждёт проверки, — это не потеря:
      // свежая страница покажет, что с версией на самом деле.
      if (target === "notFound") {
        refresh();
        return;
      }
      const sent = await archive.sendParts(
        file,
        target,
        sendOptions(controller, isCurrent),
      );
      if (sent) toast.success("Архив загружен, идёт проверка");
    } catch (cause) {
      if (isCurrent()) setError(version.id, failureText(cause));
    } finally {
      finish();
    }
  };

  const cancel = async (version: AdminOwnGameVersion) => {
    // Сначала обрываем свою отправку частей, иначе она пошлёт часть в отменённую загрузку.
    if (active?.versionId === version.id) {
      abort.current?.abort();
      abort.current = null;
      setActive(null);
    }
    archive.forget(version.id);
    setCancelling(true);
    const exit = await cancelUpload(adminCancelOwnUploadArgs(version.id));
    setCancelling(false);
    if (Exit.isFailure(exit)) setError(version.id, SERVER_ERROR);
    else setError(version.id, null);
  };

  return {
    active,
    busy: active !== null || cancelling,
    errors,
    startNew,
    /** Форма закрыта: заведённая ею версия остаётся в списке с «Продолжить». */
    forgetNew: () => archive.forget(),
    resume: (version: AdminOwnGameVersion, file: File) =>
      void resume(version, file),
    cancel: (version: AdminOwnGameVersion) => void cancel(version),
  };
}

function NewVersionForm({
  uploads,
}: {
  uploads: ReturnType<typeof useUploads>;
}) {
  const [open, setOpen] = React.useState(false);
  const [command, setCommand] = React.useState("");
  const [file, setFile] = React.useState<File | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const mine = uploads.active?.kind === "new" ? uploads.active : null;
  const commandValid = isValidCommand(command);
  const canSubmit =
    !uploads.busy &&
    commandValid &&
    file !== null &&
    archiveError(file) === null;

  if (!open)
    return (
      <Button
        size="sm"
        className="self-start"
        disabled={uploads.busy}
        onClick={() => setOpen(true)}
      >
        <Plus />
        Новая версия
      </Button>
    );

  const onSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSubmit || file === null) return;
    setError(null);
    uploads.startNew(file, command.trim()).then(
      (done) => {
        if (!done) return;
        setFile(null);
        setCommand("");
        setOpen(false);
      },
      (cause: unknown) =>
        setError(cause instanceof Error ? cause.message : String(cause)),
    );
  };

  return (
    <form
      noValidate
      className="flex flex-col gap-4 rounded-md border p-4"
      onSubmit={onSubmit}
    >
      <CommandField
        value={command}
        onChange={setCommand}
        disabled={uploads.busy}
      />
      <ArchiveUpload
        file={file}
        onFile={(next) => {
          setFile(next);
          setError(null);
        }}
        sentBytes={mine?.sentBytes ?? null}
        disabled={uploads.busy}
      />
      {mine !== null && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <LoaderCircle className="size-4 animate-spin" />
          {mine.step}
        </p>
      )}
      {error !== null && <p className="text-sm text-destructive">{error}</p>}
      <div className="flex gap-2">
        <Button type="submit" disabled={!canSubmit}>
          Загрузить
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={uploads.busy}
          onClick={() => {
            uploads.forgetNew();
            setOpen(false);
            setFile(null);
            setError(null);
          }}
        >
          Отмена
        </Button>
      </div>
    </form>
  );
}

function PublishedSwitch({ game }: { game: AdminOwnGameDetail }) {
  const setPublished = useAtomSet(adminSetOwnGamePublishedAtom, {
    mode: "promiseExit",
  });
  const id = React.useId();
  const onChange = async (published: boolean) => {
    const exit = await setPublished(
      adminSetOwnGamePublishedArgs(game.appId, published),
    );
    if (Exit.isFailure(exit)) toast.error("Не удалось переключить игру");
    else if (exit.value === "notFound") toast.error("Игры уже нет");
  };
  return (
    <div className="flex items-center gap-2 text-sm">
      <Switch
        id={id}
        checked={game.published}
        // Без готовой версии игрокам нечего запускать.
        disabled={!game.published && game.version === null}
        onCheckedChange={(checked) => void onChange(checked)}
      />
      <label htmlFor={id}>
        {game.published ? "Открыта игрокам" : "Скрыта от игроков"}
      </label>
    </div>
  );
}

function DeleteGameButton({
  game,
  onDeleted,
}: {
  game: AdminOwnGameDetail;
  onDeleted: () => void;
}) {
  const remove = useAtomSet(adminDeleteOwnGameAtom, { mode: "promiseExit" });
  const onConfirm = async () => {
    const exit = await remove(adminDeleteOwnGameArgs(game.appId));
    if (Exit.isFailure(exit)) {
      toast.error("Не удалось удалить игру");
      return;
    }
    toast.success(`${game.name}: удаляется`);
    onDeleted();
  };
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="destructive" size="sm">
          Удалить игру
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Удалить «{game.name}»?</AlertDialogTitle>
          <AlertDialogDescription>
            Игроки сразу перестанут её видеть. Копии на серверах и архивы
            удалятся, когда закончатся идущие сессии.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Отмена</AlertDialogCancel>
          <AlertDialogAction onClick={() => void onConfirm()}>
            Удалить
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function GameView({
  game,
  onDeleted,
}: {
  game: AdminOwnGameDetail;
  onDeleted: () => void;
}) {
  const uploads = useUploads(game.appId);
  const retry = useAtomSet(adminRetryOwnCopyAtom, { mode: "promiseExit" });
  const [retrying, setRetrying] = React.useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const onRetry = async (copy: AdminOwnGameCopy) => {
    setRetrying((ids) => new Set(ids).add(copy.id));
    const exit = await retry(adminRetryOwnCopyArgs(copy.id));
    setRetrying((ids) => {
      const next = new Set(ids);
      next.delete(copy.id);
      return next;
    });
    if (Exit.isFailure(exit)) toast.error("Не удалось повторить раскладку");
    else if (exit.value === "notFound") toast.error("Копии уже нет");
  };

  const readySize = game.versions.find(
    (v) => v.version === game.version,
  )?.sizeBytes;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        <h1 className="text-2xl font-semibold">{game.name}</h1>
        <span className="text-sm text-muted-foreground">
          {game.version === null
            ? "Готовой версии нет"
            : `Версия ${game.version}${readySize === undefined ? "" : ` · ${formatBytes(readySize)}`}`}
        </span>
        <PublishedSwitch game={game} />
        <div className="ml-auto">
          <DeleteGameButton game={game} onDeleted={onDeleted} />
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Копии</CardTitle>
        </CardHeader>
        <CardContent>
          <CopiesTable
            copies={game.copies}
            retrying={retrying}
            onRetry={(copy) => void onRetry(copy)}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Версии</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <NewVersionForm uploads={uploads} />
          <VersionsList
            versions={game.versions}
            current={game.version}
            active={uploads.active}
            busy={uploads.busy}
            errors={uploads.errors}
            onResume={uploads.resume}
            onCancel={uploads.cancel}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Карточка</CardTitle>
        </CardHeader>
        <CardContent>
          <CardEditor game={game} />
        </CardContent>
      </Card>
    </div>
  );
}

/** Страница игры «Из ящика» в админке; `onDeleted` — после «Удалить игру». */
export function OwnGamePage({
  appId,
  onDeleted,
}: {
  appId: number;
  onDeleted: () => void;
}) {
  const result = usePolledValue(adminOwnGameAtom(appId));
  return (
    <Polled
      result={result}
      error="Не удалось загрузить игру"
      skeleton={<Skeleton className="h-64 w-full" />}
    >
      {(game) =>
        game === "notFound" ? (
          <p className="text-sm text-muted-foreground">Такой игры нет</p>
        ) : (
          <GameView key={game.appId} game={game} onDeleted={onDeleted} />
        )
      }
    </Polled>
  );
}
