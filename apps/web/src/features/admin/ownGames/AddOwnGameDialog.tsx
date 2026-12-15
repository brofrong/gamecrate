// Порядок шагов: `create` → картинки → `saveCard` → требования → `startUpload` → части →
// `completeUpload`. Картинкам нужен appId, а архив — самый долгий шаг, поэтому он последний.
// Сбой посередине не начинает заново: созданная игра и начатая загрузка запоминаются, и
// повторная отправка продолжает с того же места.
import { OwnGameSlug, type Requirements, slugFromName } from "@cg/rpc";
import { useAtomSet } from "@effect/atom-react";
import { Exit, Schema } from "effect";
import { LoaderCircle, Plus } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/shared/ui/dialog";
import {
  adminCreateOwnGameArgs,
  adminCreateOwnGameAtom,
  adminSaveOwnGameCardArgs,
  adminSaveOwnGameCardAtom,
  adminSetGameRequirementsArgs,
  adminSetGameRequirementsAtom,
} from "@/features/admin/rpc";
import {
  ArchiveUpload,
  archiveError,
  CommandField,
  isValidCommand,
} from "./ArchiveUpload";
import {
  failureText,
  SERVER_ERROR,
  Stop,
  useArchiveUpload,
} from "./archiveFlow";
import {
  CardFields,
  type CardValues,
  cardControls,
  cardSource,
  emptyCard,
  Field,
  inputClass,
} from "./CardFields";
import { uploadImage } from "./http";
import {
  ImagePicker,
  noImages,
  type PickedImages,
  saveImages,
} from "./ImagePicker";

const GiB = 1024 ** 3;

type RequirementFields = {
  readonly vramGb: string;
  readonly ramGb: string;
  readonly cpuThreads: string;
};

/** Как у SoH: 1 ГБ видеопамяти, 2 ГБ памяти, 2 потока. */
const SOH_REQUIREMENTS: RequirementFields = {
  vramGb: "1",
  ramGb: "2",
  cpuThreads: "2",
};

const parseRequirements = (
  fields: RequirementFields,
): Requirements | undefined => {
  const gb = (text: string) => {
    const value = Number(text.trim().replace(",", "."));
    return text.trim() !== "" && Number.isFinite(value) && value >= 0
      ? Math.round(value * GiB)
      : undefined;
  };
  const minVramBytes = gb(fields.vramGb);
  const minRamBytes = gb(fields.ramGb);
  const minCpuThreads = Number(fields.cpuThreads.trim());
  if (
    minVramBytes === undefined ||
    minRamBytes === undefined ||
    fields.cpuThreads.trim() === "" ||
    !Number.isInteger(minCpuThreads) ||
    minCpuThreads < 0
  )
    return undefined;
  return { minVramBytes, minRamBytes, minCpuThreads };
};

const isSlug = Schema.is(OwnGameSlug);

export function AddOwnGameDialog() {
  const [open, setOpen] = React.useState(false);
  const [card, setCard] = React.useState<CardValues>(emptyCard);
  const [slugInput, setSlugInput] = React.useState("");
  const [images, setImages] = React.useState<PickedImages>(noImages);
  const [requirements, setRequirements] =
    React.useState<RequirementFields>(SOH_REQUIREMENTS);
  const [command, setCommand] = React.useState("");
  const [file, setFile] = React.useState<File | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [step, setStep] = React.useState<string | null>(null);
  const [sentBytes, setSentBytes] = React.useState<number | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [slugError, setSlugError] = React.useState<string | null>(null);
  const [createdAppId, setCreatedAppId] = React.useState<number | null>(null);
  const upload = useArchiveUpload();
  const abort = React.useRef<AbortController | null>(null);

  const create = useAtomSet(adminCreateOwnGameAtom, { mode: "promiseExit" });
  const saveCard = useAtomSet(adminSaveOwnGameCardAtom, {
    mode: "promiseExit",
  });
  const saveRequirements = useAtomSet(adminSetGameRequirementsAtom, {
    mode: "promiseExit",
  });

  // Пустое поле slug — значит, его ведёт название; правка поля отвязывает его.
  const slug =
    slugInput !== ""
      ? slugInput
      : card.name.trim() === ""
        ? ""
        : slugFromName(card.name);
  const parsedRequirements = parseRequirements(requirements);
  const slugValid = isSlug(slug);
  const commandValid = isValidCommand(command);
  const canSubmit =
    !busy &&
    card.name.trim() !== "" &&
    slugValid &&
    commandValid &&
    parsedRequirements !== undefined &&
    file !== null &&
    archiveError(file) === null;

  const reset = () => {
    abort.current?.abort();
    abort.current = null;
    upload.forget();
    setCard(emptyCard);
    setSlugInput("");
    setImages(noImages);
    setRequirements(SOH_REQUIREMENTS);
    setCommand("");
    setFile(null);
    setBusy(false);
    setStep(null);
    setSentBytes(null);
    setError(null);
    setSlugError(null);
    setCreatedAppId(null);
  };

  const onOpenChange = (next: boolean) => {
    if (!next && createdAppId !== null && busy)
      toast.info("Загрузка прервана — её можно продолжить на странице игры");
    if (!next) reset();
    setOpen(next);
  };

  const submit = async (
    archive: File,
    reqs: Requirements,
    controller: AbortController,
  ) => {
    // Закрытие диалога (`reset`) или новая отправка делают эту отправку устаревшей: после
    // каждого await она молча выходит, не трогая форму, тосты и RPC новой сессии.
    const isCurrent = () => abort.current === controller;

    const name = card.name.trim();
    let appId = createdAppId;
    if (appId === null) {
      setStep("Создаём игру…");
      const created = await create(adminCreateOwnGameArgs(name, slug));
      if (!isCurrent()) return;
      if (Exit.isFailure(created)) throw new Stop(SERVER_ERROR);
      if (created.value === "slugTaken") {
        setSlugError("Такой slug уже занят");
        throw new Stop();
      }
      appId = created.value.appId;
      setCreatedAppId(appId);
    }
    const id = appId;

    setStep("Загружаем картинки…");
    const saved = await saveImages(images, (jpeg) => uploadImage(id, jpeg));
    if (!isCurrent()) return;
    // Повтор не грузит те же картинки снова: они уже в S3 под этими именами.
    setImages((current) => ({
      cover: current.cover && {
        ...current.cover,
        jpeg: null,
        file: saved.cover,
      },
      header: current.header && {
        ...current.header,
        jpeg: null,
        file: saved.header,
      },
      hero: current.hero && { ...current.hero, jpeg: null, file: saved.hero },
      screenshots: current.screenshots.map((shot, i) => ({
        ...shot,
        jpeg: null,
        file: saved.screenshots[i] ?? null,
      })),
    }));

    setStep("Сохраняем карточку…");
    const cardExit = await saveCard(
      adminSaveOwnGameCardArgs({
        appId: id,
        name,
        description: card.description.trim(),
        controls: cardControls(card),
        source: cardSource(card),
        images: saved,
      }),
    );
    if (!isCurrent()) return;
    if (Exit.isFailure(cardExit)) throw new Stop(SERVER_ERROR);
    if (cardExit.value === "notFound") throw new Stop("Игры уже нет");
    const reqExit = await saveRequirements(
      adminSetGameRequirementsArgs(id, reqs),
    );
    if (!isCurrent()) return;
    if (Exit.isFailure(reqExit)) throw new Stop(SERVER_ERROR);

    const sent = await upload.send(id, archive, command.trim(), {
      signal: controller.signal,
      isCurrent,
      onStep: setStep,
      onProgress: setSentBytes,
    });
    if (!sent) return;
    toast.success(`${name}: архив загружен, идёт проверка`);
    reset();
    setOpen(false);
  };

  const onSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSubmit || file === null || parsedRequirements === undefined) return;
    const controller = new AbortController();
    abort.current = controller;
    setBusy(true);
    setError(null);
    setSlugError(null);
    submit(file, parsedRequirements, controller).catch((cause: unknown) => {
      // Сюда же попадает обрыв загрузки при закрытии диалога: форма уже не этой отправки.
      if (abort.current !== controller) return;
      setBusy(false);
      setStep(null);
      setError(failureText(cause) || null);
    });
  };

  const setRequirement =
    (key: keyof RequirementFields) =>
    (event: React.ChangeEvent<HTMLInputElement>) => {
      const value = event.currentTarget.value;
      setRequirements((prev) => ({ ...prev, [key]: value }));
    };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button size="sm">
          <Plus />
          Добавить игру
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Новая игра «Из ящика»</DialogTitle>
          <DialogDescription>
            Игра создаётся скрытой от игроков; открыть её можно после проверки
            архива.
          </DialogDescription>
        </DialogHeader>
        <form noValidate className="flex flex-col gap-4" onSubmit={onSubmit}>
          <fieldset disabled={busy} className="flex flex-col gap-4">
            <CardFields
              values={card}
              onChange={setCard}
              afterName={
                <Field
                  label="Slug"
                  hint="Имя папки пакета на серверах, потом не меняется."
                  error={
                    slugError ??
                    (slug !== "" && !slugValid
                      ? "Латиница в нижнем регистре, цифры и «-», до 32 символов"
                      : null)
                  }
                >
                  {(id) => (
                    <input
                      id={id}
                      value={slug}
                      disabled={createdAppId !== null}
                      onChange={(event) => {
                        setSlugInput(event.currentTarget.value);
                        setSlugError(null);
                      }}
                      className={inputClass}
                    />
                  )}
                </Field>
              }
            />
            <fieldset className="flex flex-col gap-1.5">
              <legend className="mb-1.5 text-sm font-medium">
                Требования к железу
              </legend>
              <div className="flex flex-wrap gap-3">
                {(
                  [
                    ["vramGb", "Видеопамять, ГБ"],
                    ["ramGb", "Память, ГБ"],
                    ["cpuThreads", "Потоки CPU"],
                  ] as const
                ).map(([key, label]) => (
                  <Field key={key} label={label}>
                    {(id) => (
                      <input
                        id={id}
                        inputMode="decimal"
                        value={requirements[key]}
                        onChange={setRequirement(key)}
                        className={`${inputClass} w-28`}
                      />
                    )}
                  </Field>
                ))}
              </div>
              {parsedRequirements === undefined && (
                <p className="text-xs text-destructive">
                  Нужны неотрицательные числа, потоки — целым
                </p>
              )}
            </fieldset>
            <ImagePicker value={images} onChange={setImages} />
            <CommandField value={command} onChange={setCommand} />
          </fieldset>
          <ArchiveUpload
            file={file}
            onFile={setFile}
            sentBytes={sentBytes}
            disabled={busy}
          />
          {step !== null && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <LoaderCircle className="size-4 animate-spin" />
              {step}
            </p>
          )}
          {error !== null && (
            <p className="text-sm text-destructive">{error}</p>
          )}
          <DialogFooter>
            <Button type="submit" disabled={!canSubmit}>
              {busy && <LoaderCircle className="animate-spin" />}
              Создать игру
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
