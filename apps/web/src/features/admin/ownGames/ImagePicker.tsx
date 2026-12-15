import { OWN_IMAGE_SIZES, type OwnGameImages } from "@cg/rpc";
import { ImagePlus, X } from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { Button } from "@/shared/ui/button";
import { cropToJpeg } from "./cropImage";

/**
 * Картинка в форме: `jpeg` — новая, уже обрезанная, ещё не в S3; `file` — уже сохранённая
 * (имя из `OwnGameImages`). `preview` — адрес для `<img>`.
 */
export type PickedImage = {
  readonly preview: string;
  readonly jpeg: Blob | null;
  readonly file: string | null;
};

export type PickedImages = {
  readonly cover: PickedImage | null;
  readonly header: PickedImage | null;
  readonly hero: PickedImage | null;
  readonly screenshots: ReadonlyArray<PickedImage>;
};

export const noImages: PickedImages = {
  cover: null,
  header: null,
  hero: null,
  screenshots: [],
};

/** Новые картинки — в S3 по одной (`upload` отдаёт имя файла), сохранённые остаются как есть. */
export const saveImages = async (
  images: PickedImages,
  upload: (jpeg: Blob) => Promise<string>,
): Promise<OwnGameImages> => {
  const save = async (image: PickedImage | null) => {
    if (image === null) return null;
    if (image.jpeg !== null) return upload(image.jpeg);
    return image.file;
  };
  const cover = await save(images.cover);
  const header = await save(images.header);
  const hero = await save(images.hero);
  const screenshots: string[] = [];
  for (const shot of images.screenshots) {
    const file = await save(shot);
    if (file !== null) screenshots.push(file);
  }
  return { cover, header, hero, screenshots };
};

const release = (image: PickedImage | null) => {
  if (image?.jpeg != null) URL.revokeObjectURL(image.preview);
};

const pick = async (
  file: File,
  size: readonly [number, number],
): Promise<PickedImage | null> => {
  try {
    const jpeg = await cropToJpeg(file, size);
    return { preview: URL.createObjectURL(jpeg), jpeg, file: null };
  } catch {
    toast.error(`Не удалось открыть картинку ${file.name}`);
    return null;
  }
};

function Preview({
  image,
  size: [w, h],
  label,
  onRemove,
}: {
  image: PickedImage;
  size: readonly [number, number];
  label: string;
  onRemove: () => void;
}) {
  return (
    <div className="relative w-40">
      <img
        src={image.preview}
        alt={label}
        style={{ aspectRatio: `${w} / ${h}` }}
        className="w-full rounded-md border object-cover"
      />
      <Button
        type="button"
        variant="secondary"
        size="icon"
        aria-label={`Убрать: ${label}`}
        className="absolute top-1 right-1 size-6"
        onClick={onRemove}
      >
        <X />
      </Button>
    </div>
  );
}

function PickButton({
  label,
  multiple,
  onFiles,
}: {
  label: string;
  multiple?: boolean;
  onFiles: (files: ReadonlyArray<File>) => void;
}) {
  const input = React.useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        accept="image/*"
        multiple={multiple}
        aria-label={label}
        className="hidden"
        onChange={(event) => {
          const files = Array.from(event.currentTarget.files ?? []);
          event.currentTarget.value = "";
          onFiles(files);
        }}
      />
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => input.current?.click()}
      >
        <ImagePlus />
        Выбрать
      </Button>
    </>
  );
}

function Slot({
  label,
  size,
  children,
}: {
  label: string;
  size: readonly [number, number];
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-sm font-medium">
        {label}{" "}
        <span className="font-normal text-muted-foreground">
          {size[0]}×{size[1]}
        </span>
      </span>
      <div className="flex flex-wrap items-start gap-2">{children}</div>
    </div>
  );
}

const SINGLE = [
  ["cover", "Обложка"],
  ["header", "Шапка"],
  ["hero", "Большая шапка"],
] as const;

/** Четыре вида картинок карточки; выбранная сразу режется по центру, превью — уже обрезка. */
export function ImagePicker({
  value,
  onChange,
}: {
  value: PickedImages;
  onChange: (update: (images: PickedImages) => PickedImages) => void;
}) {
  return (
    <div className="flex flex-col gap-4">
      {SINGLE.map(([kind, label]) => {
        const image = value[kind];
        const size = OWN_IMAGE_SIZES[kind];
        return (
          <Slot key={kind} label={label} size={size}>
            {image !== null && (
              <Preview
                image={image}
                size={size}
                label={label}
                onRemove={() => {
                  release(image);
                  onChange((images) => ({ ...images, [kind]: null }));
                }}
              />
            )}
            <PickButton
              label={label}
              onFiles={([file]) => {
                if (file === undefined) return;
                void pick(file, size).then((picked) => {
                  if (picked === null) return;
                  onChange((images) => {
                    release(images[kind]);
                    return { ...images, [kind]: picked };
                  });
                });
              }}
            />
          </Slot>
        );
      })}
      <Slot label="Скриншоты" size={OWN_IMAGE_SIZES.screenshot}>
        {value.screenshots.map((shot, index) => (
          <Preview
            key={shot.preview}
            image={shot}
            size={OWN_IMAGE_SIZES.screenshot}
            label={`Скриншот ${index + 1}`}
            onRemove={() => {
              release(shot);
              onChange((images) => ({
                ...images,
                screenshots: images.screenshots.filter((s) => s !== shot),
              }));
            }}
          />
        ))}
        <PickButton
          label="Скриншоты"
          multiple
          onFiles={(files) => {
            // По одной: десяток 4K-кадров разом на холсте съел бы память вкладки.
            void (async () => {
              for (const file of files) {
                const picked = await pick(file, OWN_IMAGE_SIZES.screenshot);
                if (picked === null) continue;
                onChange((images) => ({
                  ...images,
                  screenshots: [...images.screenshots, picked],
                }));
              }
            })();
          }}
        />
      </Slot>
    </div>
  );
}
