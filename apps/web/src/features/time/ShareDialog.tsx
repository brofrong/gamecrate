import { Download, Share2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useSiteEvent } from "@/features/achievements";
import {
  CARD_HEIGHT,
  CARD_WIDTH,
  renderShareCard,
  type ShareCard,
} from "@/features/time/shareCard";
import { readBrandPalette } from "@/shared/lib/brandColors";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import { Skeleton } from "@/shared/ui/skeleton";

type Picture =
  | { readonly _tag: "Drawing" }
  | { readonly _tag: "Failed" }
  | { readonly _tag: "Ready"; readonly url: string; readonly file: File };

const canShare = (file: File) =>
  typeof navigator.canShare === "function" &&
  navigator.canShare({ files: [file] });

function CardPicture({
  card,
  fileName,
}: {
  card: ShareCard;
  fileName: string;
}) {
  const done = useSiteEvent();
  const [picture, setPicture] = useState<Picture>({ _tag: "Drawing" });

  // Картинка — снимок на момент открытия: обновление сводки под открытым диалогом её не меняет.
  const [snapshot] = useState(card);
  useEffect(() => {
    let closed = false;
    let url: string | null = null;
    void renderShareCard(snapshot, readBrandPalette())
      .catch(() => null)
      .then((blob) => {
        if (closed) return;
        if (blob === null) {
          setPicture({ _tag: "Failed" });
          return;
        }
        url = URL.createObjectURL(blob);
        setPicture({
          _tag: "Ready",
          url,
          file: new File([blob], fileName, { type: "image/png" }),
        });
      });
    return () => {
      closed = true;
      if (url !== null) URL.revokeObjectURL(url);
    };
  }, [snapshot, fileName]);

  if (picture._tag === "Failed")
    return (
      <p className="text-sm text-[#cfd3e6]">
        Не получилось собрать картинку. Попробуй в другом браузере.
      </p>
    );
  const style = { aspectRatio: `${CARD_WIDTH} / ${CARD_HEIGHT}` };
  if (picture._tag === "Drawing")
    return (
      <Skeleton
        className="mx-auto h-[min(56dvh,520px)] rounded-xl"
        style={style}
      />
    );
  return (
    <>
      <img
        src={picture.url}
        alt={`${snapshot.title}: карточка с итогами`}
        className="mx-auto h-[min(56dvh,520px)] rounded-xl"
        style={style}
      />
      <DialogFooter>
        <Button
          asChild
          variant={canShare(picture.file) ? "secondary" : "default"}
        >
          <a
            href={picture.url}
            download={fileName}
            onClick={() => void done("month-card")}
          >
            <Download />
            Скачать
          </a>
        </Button>
        {canShare(picture.file) && (
          <Button
            onClick={() => {
              void done("month-card");
              // Отказ — это закрытое пользователем системное окно.
              navigator.share({ files: [picture.file] }).catch(() => undefined);
            }}
          >
            <Share2 />
            Отправить
          </Button>
        )}
      </DialogFooter>
    </>
  );
}

export function ShareDialog({
  open,
  onOpenChange,
  card,
  fileName,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  card: ShareCard;
  fileName: string;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{card.title}</DialogTitle>
          <DialogDescription>
            Картинка с итогами: сохрани или отправь друзьям
          </DialogDescription>
        </DialogHeader>
        <CardPicture card={card} fileName={fileName} />
      </DialogContent>
    </Dialog>
  );
}
