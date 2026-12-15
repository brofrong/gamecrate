import {
  FEEDBACK_MAX_IMAGES,
  type FeedbackImageSlot,
  type FeedbackImageUpload,
} from "@cg/rpc";
import { ImagePlus, Loader2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { cn } from "@/shared/lib/utils";
import { compressImage } from "@/features/feedback/imageCompress";

export type AttachedImage = {
  readonly id: string;
  readonly slot: FeedbackImageSlot;
  readonly base64: string;
  readonly url: string;
};

let nextId = 0;

/** Картинки всех вопросов одной формы: лимит `FEEDBACK_MAX_IMAGES` общий на отправку. */
export function useAttachedImages() {
  const [images, setImages] = useState<ReadonlyArray<AttachedImage>>([]);
  const imagesRef = useRef(images);
  useEffect(() => {
    imagesRef.current = images;
  });

  useEffect(
    () => () => {
      for (const image of imagesRef.current) URL.revokeObjectURL(image.url);
    },
    [],
  );

  // Сжатие асинхронное: две пачки могут закончиться одновременно, лимит режем здесь.
  const add = useCallback(
    (slot: FeedbackImageSlot, blob: Blob, base64: string) => {
      setImages((prev) => {
        if (prev.length >= FEEDBACK_MAX_IMAGES) return prev;
        nextId += 1;
        const url = URL.createObjectURL(blob);
        return [...prev, { id: `img-${nextId}`, slot, base64, url }];
      });
    },
    [],
  );

  const remove = useCallback((id: string) => {
    setImages((prev) => {
      const gone = prev.find((image) => image.id === id);
      if (gone) URL.revokeObjectURL(gone.url);
      return prev.filter((image) => image.id !== id);
    });
  }, []);

  const reset = useCallback(() => {
    setImages((prev) => {
      for (const image of prev) URL.revokeObjectURL(image.url);
      return [];
    });
  }, []);

  const uploads = (): ReadonlyArray<FeedbackImageUpload> =>
    images.map(({ slot, base64 }) => ({ slot, base64 }));

  return { images, add, remove, reset, uploads };
}

export type AttachedImages = ReturnType<typeof useAttachedImages>;

const imageFiles = (list: FileList | null | undefined): File[] =>
  [...(list ?? [])].filter((file) => file.type.startsWith("image/"));

/**
 * Выбор файлов, перетаскивание и вставка из буфера. `pasteActive` — только у одного поля
 * формы: иначе Ctrl+V положил бы скриншот сразу в несколько вопросов.
 */
export function ImageAttach({
  slot,
  state,
  pasteActive,
}: {
  slot: FeedbackImageSlot;
  state: AttachedImages;
  pasteActive: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(0);
  const [dragOver, setDragOver] = useState(false);
  const own = state.images.filter((image) => image.slot === slot);
  const remaining = FEEDBACK_MAX_IMAGES - state.images.length - busy;
  const { add } = state;

  const handleFiles = useCallback(
    (files: File[]) => {
      if (files.length === 0) return;
      const taken = files.slice(0, Math.max(0, remaining));
      if (taken.length < files.length) {
        toast.error(`Можно приложить до ${FEEDBACK_MAX_IMAGES} картинок`);
      }
      for (const file of taken) {
        setBusy((n) => n + 1);
        void compressImage(file)
          .then(({ blob, base64 }) => add(slot, blob, base64))
          .catch(() => toast.error(`Не удалось прочитать «${file.name}»`))
          .finally(() => setBusy((n) => n - 1));
      }
    },
    [add, remaining, slot],
  );

  useEffect(() => {
    if (!pasteActive) return;
    const onPaste = (event: ClipboardEvent) => {
      const files = imageFiles(event.clipboardData?.files);
      if (files.length === 0) return;
      event.preventDefault();
      handleFiles(files);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [pasteActive, handleFiles]);

  const full = remaining <= 0;

  return (
    <div className="flex flex-col gap-2">
      <div
        onDragOver={(event) => {
          event.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragOver(false);
          handleFiles(imageFiles(event.dataTransfer.files));
        }}
        className={cn(
          "flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-white/15 bg-white/[0.02] p-3 transition-colors",
          dragOver && "border-primary bg-primary/10",
        )}
      >
        <button
          type="button"
          disabled={full}
          onClick={() => inputRef.current?.click()}
          className="inline-flex items-center gap-2 rounded-lg bg-white/5 px-3 py-2 text-sm font-medium text-[#eef1ff] transition-colors hover:bg-white/10 disabled:pointer-events-none disabled:opacity-50"
        >
          <ImagePlus aria-hidden className="size-4" />
          Добавить скриншот
        </button>
        <span className="text-xs text-muted-foreground">
          {pasteActive
            ? "перетащите сюда или вставьте Ctrl+V"
            : "или перетащите сюда"}
          {` · до ${FEEDBACK_MAX_IMAGES} картинок`}
        </span>
        <input
          ref={inputRef}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(event) => {
            handleFiles(imageFiles(event.target.files));
            event.target.value = "";
          }}
        />
      </div>
      {(own.length > 0 || busy > 0) && (
        <ul className="flex flex-wrap gap-2">
          {own.map((image) => (
            <li
              key={image.id}
              className="relative size-20 overflow-hidden rounded-lg ring-1 ring-white/10"
            >
              <img src={image.url} alt="" className="size-full object-cover" />
              <button
                type="button"
                aria-label="Убрать картинку"
                onClick={() => state.remove(image.id)}
                className="absolute top-1 right-1 flex size-6 items-center justify-center rounded-full bg-black/70 text-white transition-colors hover:bg-black"
              >
                <X aria-hidden className="size-3.5" />
              </button>
            </li>
          ))}
          {busy > 0 && (
            <li className="flex size-20 items-center justify-center rounded-lg bg-white/5 ring-1 ring-white/10">
              <Loader2
                aria-label="Сжимаем"
                className="size-5 animate-spin text-muted-foreground"
              />
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
