import { useAtomSet } from "@effect/atom-react";
import { useLocation } from "@tanstack/react-router";
import { Exit } from "effect";
import { Bug, Loader2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { errorTag } from "@/shared/rpc";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/shared/ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import {
  ImageAttach,
  useAttachedImages,
} from "@/features/feedback/ImageAttach";
import { Question, TextArea } from "@/features/feedback/formParts";
import { reportBugAtom } from "@/features/feedback/rpc";

const MAX_PAGE = 500;

export const BUG_REPORT_LABEL = "Сообщить о проблеме";

const currentPage = (pathname: string, searchStr: string) =>
  `${pathname}${searchStr}`.slice(0, MAX_PAGE);

export function BugReportDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const location = useLocation();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const images = useAttachedImages();
  const report = useAtomSet(reportBugAtom, { mode: "promiseExit" });

  const onSubmit = async () => {
    if (text.trim() === "") return;
    setSending(true);
    const exit = await report({
      payload: {
        text: text.trim(),
        page: currentPage(location.pathname, location.searchStr),
        images: images.uploads(),
      },
    });
    setSending(false);
    if (Exit.isSuccess(exit)) {
      toast.success("Спасибо! Мы разберёмся");
      setText("");
      images.reset();
      onOpenChange(false);
    } else if (errorTag(exit.cause) === "FeedbackImageInvalid") {
      toast.error(
        "Одна из картинок не подошла — уберите её и попробуйте снова",
      );
    } else {
      toast.error("Не удалось отправить, попробуйте ещё раз");
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto border-white/10 bg-[#13161d] p-5 sm:max-w-lg sm:p-7">
        <DialogHeader className="pr-8 text-left">
          <DialogTitle className="text-xl">{BUG_REPORT_LABEL}</DialogTitle>
          <DialogDescription>
            Опишите, что пошло не так. Скриншот очень поможет разобраться.
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-5"
          onSubmit={(event) => {
            event.preventDefault();
            void onSubmit();
          }}
        >
          <Question title="Что случилось?">
            <TextArea
              value={text}
              onChange={setText}
              rows={5}
              ariaLabel="Что случилось"
              placeholder="Например: нажал «Играть», экран загрузки висит дольше 10 минут"
              autoFocus
            />
            <ImageAttach slot="bug" state={images} pasteActive={open} />
          </Question>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
            >
              Отмена
            </Button>
            <Button
              type="submit"
              disabled={sending || text.trim() === ""}
              className="sm:min-w-36"
            >
              {sending && <Loader2 className="animate-spin" />}
              Отправить
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Жучок для шапки `AppHeader`: кнопка и свой диалог. */
export function BugReportButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            aria-label={BUG_REPORT_LABEL}
            onClick={() => setOpen(true)}
            className="text-muted-foreground hover:text-foreground"
          >
            <Bug className="size-5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">{BUG_REPORT_LABEL}</TooltipContent>
      </Tooltip>
      <BugReportDialog open={open} onOpenChange={setOpen} />
    </>
  );
}
