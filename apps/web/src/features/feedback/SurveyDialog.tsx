import type { FeedbackImageSlot, PendingSurvey, SurveyAnswers } from "@cg/rpc";
import { useAtomSet } from "@effect/atom-react";
import { Exit } from "effect";
import { Loader2 } from "lucide-react";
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
import {
  ImageAttach,
  useAttachedImages,
} from "@/features/feedback/ImageAttach";
import {
  Chip,
  Question,
  SingleChoice,
  StarRating,
  TextArea,
} from "@/features/feedback/formParts";
import {
  PROBLEM_OPTIONS,
  STORE_OPTIONS,
  WOULD_USE_OPTIONS,
} from "@/features/feedback/labels";
import { submitSurveyArgs, submitSurveyAtom } from "@/features/feedback/rpc";

const emptyAnswers = (pending: PendingSurvey): SurveyAnswers => ({
  rating: null,
  store: pending.store,
  unclear: "",
  problems: [],
  problemsText: "",
  liked: "",
  change: "",
  wouldUse: null,
  wouldUseWhy: "",
  other: "",
});

const trimAnswers = (answers: SurveyAnswers): SurveyAnswers => ({
  ...answers,
  unclear: answers.unclear.trim(),
  problemsText: answers.problemsText.trim(),
  liked: answers.liked.trim(),
  change: answers.change.trim(),
  wouldUseWhy: answers.wouldUseWhy.trim(),
  other: answers.other.trim(),
});

/**
 * Черновик живёт, пока смонтирована карточка опроса: закрыли диалог и открыли снова — ответы на месте.
 * `onDone` — карточку пора убрать (отзыв принят или сервер его уже не ждёт).
 */
export function SurveyDialog({
  pending,
  open,
  onOpenChange,
  onDone,
}: {
  pending: PendingSurvey;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
}) {
  const [answers, setAnswers] = useState(() => emptyAnswers(pending));
  const [pasteSlot, setPasteSlot] = useState<FeedbackImageSlot>("problems");
  const [sending, setSending] = useState(false);
  const images = useAttachedImages();
  const submit = useAtomSet(submitSurveyAtom, { mode: "promiseExit" });

  const set = <K extends keyof SurveyAnswers>(
    key: K,
    value: SurveyAnswers[K],
  ) => setAnswers((prev) => ({ ...prev, [key]: value }));

  const toggleProblem = (problem: SurveyAnswers["problems"][number]) =>
    setAnswers((prev) => ({
      ...prev,
      problems: prev.problems.includes(problem)
        ? prev.problems.filter((p) => p !== problem)
        : [...prev.problems, problem],
    }));

  const onSubmit = async () => {
    setSending(true);
    const exit = await submit(
      submitSurveyArgs(
        pending.sessionId,
        trimAnswers(answers),
        images.uploads(),
      ),
    );
    setSending(false);
    if (Exit.isSuccess(exit)) {
      toast.success("Спасибо за отзыв!");
      images.reset();
      onOpenChange(false);
      onDone();
      return;
    }
    const tag = errorTag(exit.cause);
    if (tag === "FeedbackSessionUnavailable") {
      toast.info("Отзыв по этой игре уже получен");
      onOpenChange(false);
      onDone();
    } else if (tag === "FeedbackImageInvalid") {
      toast.error(
        "Одна из картинок не подошла — уберите её и попробуйте снова",
      );
    } else {
      toast.error("Не удалось отправить отзыв, попробуйте ещё раз");
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[min(92dvh,900px)] flex-col gap-0 overflow-hidden border-white/10 bg-[#13161d] p-0 sm:max-w-2xl">
        <DialogHeader className="border-b border-white/5 px-5 pt-5 pb-4 pr-12 text-left sm:px-7">
          <DialogTitle className="text-xl">
            Отзыв об игре {pending.gameName}
          </DialogTitle>
          <DialogDescription>
            Все вопросы необязательны — ответьте на те, что хочется.
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void onSubmit();
          }}
        >
          <div className="flex min-h-0 flex-1 flex-col gap-7 overflow-y-auto px-5 py-6 sm:px-7">
            <Question title="Как вам в целом?">
              <StarRating
                value={answers.rating}
                onChange={(v) => set("rating", v)}
              />
            </Question>
            <Question title="Какой вариант выбрали?">
              <SingleChoice
                options={STORE_OPTIONS}
                value={answers.store}
                onChange={(v) => set("store", v)}
              />
            </Question>
            <Question title="Что было непонятно? Где пришлось думать или искать?">
              <TextArea
                value={answers.unclear}
                onChange={(v) => set("unclear", v)}
                ariaLabel="Что было непонятно"
              />
            </Question>
            <Question
              title="Что сломалось или работало плохо?"
              onActivate={() => setPasteSlot("problems")}
            >
              <div className="flex flex-wrap gap-2">
                {PROBLEM_OPTIONS.map(([problem, label]) => (
                  <Chip
                    key={problem}
                    selected={answers.problems.includes(problem)}
                    onClick={() => toggleProblem(problem)}
                  >
                    {label}
                  </Chip>
                ))}
              </div>
              <TextArea
                value={answers.problemsText}
                onChange={(v) => set("problemsText", v)}
                placeholder="Расскажите подробнее: когда, в какой момент игры"
                ariaLabel="Что сломалось — подробнее"
              />
              <ImageAttach
                slot="problems"
                state={images}
                pasteActive={open && pasteSlot === "problems"}
              />
            </Question>
            <Question title="Что понравилось?">
              <TextArea
                value={answers.liked}
                onChange={(v) => set("liked", v)}
                ariaLabel="Что понравилось"
              />
            </Question>
            <Question title="Что бы вы поменяли?">
              <TextArea
                value={answers.change}
                onChange={(v) => set("change", v)}
                ariaLabel="Что бы вы поменяли"
              />
            </Question>
            <Question title="Стали бы пользоваться?">
              <SingleChoice
                options={WOULD_USE_OPTIONS}
                value={answers.wouldUse}
                onChange={(v) => set("wouldUse", v)}
              />
              <TextArea
                value={answers.wouldUseWhy}
                onChange={(v) => set("wouldUseWhy", v)}
                placeholder="Почему?"
                ariaLabel="Почему"
                rows={2}
              />
            </Question>
            <Question
              title="Всё остальное — пишите что угодно"
              onActivate={() => setPasteSlot("other")}
            >
              <TextArea
                value={answers.other}
                onChange={(v) => set("other", v)}
                ariaLabel="Всё остальное"
              />
              <ImageAttach
                slot="other"
                state={images}
                pasteActive={open && pasteSlot === "other"}
              />
            </Question>
          </div>
          <div className="flex flex-col-reverse gap-2 border-t border-white/5 px-5 py-4 sm:flex-row sm:justify-end sm:px-7">
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
            >
              Позже
            </Button>
            <Button type="submit" disabled={sending} className="sm:min-w-36">
              {sending && <Loader2 className="animate-spin" />}
              Отправить
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
