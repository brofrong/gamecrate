import type { AdminFeedback, FeedbackKind } from "@cg/rpc";
import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react";
import { Exit } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Check, RefreshCw } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Polled } from "@/features/admin/Polled";
import { formatShortDate } from "@/features/admin/adminFormat";
import {
  adminConfirmBugArgs,
  adminConfirmBugAtom,
  adminFeedbackAtom,
} from "@/features/admin/rpc";
import {
  Stars,
  TEXT_QUESTIONS,
  problemLabel,
  storeLabel,
  wouldUseLabel,
} from "@/features/feedback";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Card, CardContent } from "@/shared/ui/card";
import { Skeleton } from "@/shared/ui/skeleton";
import { cn } from "@/shared/lib/utils";

type Filter = FeedbackKind | "all";

const FILTERS: ReadonlyArray<readonly [Filter, string]> = [
  ["all", "Все"],
  ["survey", "Опросы"],
  ["bug", "Баги"],
];

const imageUrl = (id: string) =>
  `/api/admin/feedback-images/${encodeURIComponent(id)}`;

function Thumbs({ images }: { images: AdminFeedback["images"] }) {
  if (images.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {images.map((image) => (
        <a
          key={image.id}
          href={imageUrl(image.id)}
          target="_blank"
          rel="noreferrer"
          className="block size-[120px] overflow-hidden rounded-md ring-1 ring-border transition-opacity hover:opacity-80"
        >
          <img
            src={imageUrl(image.id)}
            alt=""
            loading="lazy"
            className="size-full object-cover"
          />
        </a>
      ))}
    </div>
  );
}

function Answer({ label, text }: { label: string; text: string }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      <p className="whitespace-pre-wrap break-words text-sm">{text}</p>
    </div>
  );
}

function SurveyBody({ item }: { item: AdminFeedback }) {
  const answers = item.answers;
  if (answers === null) return null;
  const surveyImages = (slot: "problems" | "other") =>
    item.images.filter((image) => image.slot === slot);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {answers.rating !== null && <Stars value={answers.rating} />}
        {answers.store !== null && (
          <Badge variant="outline">{storeLabel(answers.store)}</Badge>
        )}
        {answers.wouldUse !== null && (
          <Badge variant="secondary">
            Пользовался бы: {wouldUseLabel(answers.wouldUse)}
          </Badge>
        )}
      </div>
      {answers.problems.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {answers.problems.map((problem) => (
            <Badge key={problem} variant="destructive">
              {problemLabel(problem)}
            </Badge>
          ))}
        </div>
      )}
      {TEXT_QUESTIONS.map(([key, label]) => {
        const text = answers[key];
        const images =
          key === "problemsText" || key === "other"
            ? surveyImages(key === "other" ? "other" : "problems")
            : [];
        if (text === "" && images.length === 0) return null;
        return (
          <div key={key} className="flex flex-col gap-2">
            {text !== "" && <Answer label={label} text={text} />}
            {text === "" && (
              <span className="text-xs font-medium text-muted-foreground">
                {label}
              </span>
            )}
            <Thumbs images={images} />
          </div>
        );
      })}
    </div>
  );
}

function ConfirmBug({ item }: { item: AdminFeedback }) {
  const confirm = useAtomSet(adminConfirmBugAtom, { mode: "promiseExit" });
  const [saving, setSaving] = useState(false);
  const toggle = async () => {
    setSaving(true);
    const exit = await confirm(adminConfirmBugArgs(item.id, !item.confirmed));
    setSaving(false);
    if (Exit.isFailure(exit)) toast.error("Не удалось изменить отметку");
  };
  return (
    <Button
      variant={item.confirmed ? "secondary" : "outline"}
      size="sm"
      className="self-start"
      aria-pressed={item.confirmed}
      disabled={saving}
      onClick={toggle}
    >
      {item.confirmed && <Check />}
      {item.confirmed ? "Ошибка подтверждена" : "Подтвердить ошибку"}
    </Button>
  );
}

function BugBody({ item }: { item: AdminFeedback }) {
  return (
    <div className="flex flex-col gap-3">
      {item.text !== null && (
        <p className="whitespace-pre-wrap break-words text-sm">{item.text}</p>
      )}
      <Thumbs images={item.images} />
      <div className="flex flex-col gap-0.5 text-xs text-muted-foreground">
        {item.page !== null && (
          <span className="break-all">Страница: {item.page}</span>
        )}
        {item.userAgent !== null && (
          <span className="break-all">{item.userAgent}</span>
        )}
      </div>
      <ConfirmBug item={item} />
    </div>
  );
}

function FeedbackCard({ item }: { item: AdminFeedback }) {
  return (
    <Card className="py-4">
      <CardContent className="flex flex-col gap-3 px-4 sm:px-5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Badge variant={item.kind === "bug" ? "destructive" : "default"}>
            {item.kind === "bug" ? "Баг" : "Опрос"}
          </Badge>
          <span className="text-sm text-muted-foreground tabular-nums">
            {formatShortDate(item.createdAt)}
          </span>
          <span className="text-sm font-medium">{item.userName}</span>
          {item.userEmail !== null && (
            <span className="text-sm text-muted-foreground">
              {item.userEmail}
            </span>
          )}
          {item.gameName !== null && (
            <span className="text-sm">· {item.gameName}</span>
          )}
        </div>
        {item.kind === "survey" ? (
          <SurveyBody item={item} />
        ) : (
          <BugBody item={item} />
        )}
      </CardContent>
    </Card>
  );
}

export function FeedbackTab() {
  const [filter, setFilter] = useState<Filter>("all");
  const atom = adminFeedbackAtom(filter);
  const result = useAtomValue(atom);
  const refresh = useAtomRefresh(atom);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <div
          role="group"
          aria-label="Тип отзывов"
          className="flex gap-1 rounded-lg bg-muted p-1"
        >
          {FILTERS.map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
              className={cn(
                "rounded-md px-3 py-1 text-sm font-medium transition-colors",
                filter === value
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <Button
          variant="outline"
          size="sm"
          className="ml-auto"
          disabled={AsyncResult.isWaiting(result)}
          onClick={refresh}
        >
          <RefreshCw
            className={cn(AsyncResult.isWaiting(result) && "animate-spin")}
          />
          Обновить
        </Button>
      </div>
      <Polled
        result={result}
        error="Не удалось загрузить отзывы"
        skeleton={<Skeleton className="h-40 w-full" />}
      >
        {(items) =>
          items.length === 0 ? (
            <p className="text-sm text-muted-foreground">Отзывов пока нет.</p>
          ) : (
            <div className="flex flex-col gap-3">
              {items.map((item) => (
                <FeedbackCard key={item.id} item={item} />
              ))}
            </div>
          )
        }
      </Polled>
    </div>
  );
}
