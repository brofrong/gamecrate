// Окно ачивки. Запечатанная открывается нажатием на значок: только тогда сервер отдаёт её
// название, поэтому ошибка связи оставляет её запечатанной.
import type { AchievementView, OpenedAchievement } from "@cg/rpc";
import { useAtomSet } from "@effect/atom-react";
import { Exit } from "effect";
import { useMemo, useRef, useState } from "react";
import {
  openAchievementArgs,
  openAchievementAtom,
} from "@/features/achievements/rpc";
import { formatRelativeDate } from "@/shared/lib/formatTime";
import { usePrefersReducedMotion } from "@/shared/lib/usePrefersReducedMotion";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/shared/ui/dialog";
import { Badge } from "./Badge";
import { ProgressBar } from "./ProgressBar";
import { progressText, RARITIES, shareText } from "./text";

const PIECES = 26;
const COLORS = [
  "var(--brand-accent)",
  "#ffd166",
  "#ff5a6e",
  "var(--brand-accent-3)",
  "#ffffff",
];

function Confetti() {
  const pieces = useMemo(
    () =>
      Array.from({ length: PIECES }, (_, index) => {
        const angle = (index / PIECES) * 2 * Math.PI;
        const distance = 170 + Math.random() * 190;
        return {
          x: Math.cos(angle) * distance,
          y: Math.sin(angle) * distance,
          color: COLORS[index % COLORS.length],
        };
      }),
    [],
  );
  return pieces.map(({ x, y, color }, index) => (
    <i
      key={index}
      data-confetti
      aria-hidden
      className="ach-confetti"
      style={{
        background: color,
        ["--x" as string]: `${x}px`,
        ["--y" as string]: `${y}px`,
      }}
    />
  ));
}

const badgeSize = "w-[min(290px,66vw)]";

function Caption({
  title,
  text,
  details,
  children,
}: {
  title: string;
  text: string;
  details: ReadonlyArray<string>;
  children?: React.ReactNode;
}) {
  return (
    <>
      <DialogTitle className="mt-3 text-[32px] leading-tight font-bold tracking-[-0.03em] text-balance">
        {title}
      </DialogTitle>
      <DialogDescription className="max-w-[36ch] text-base text-[#c3c9e2]">
        {text}
      </DialogDescription>
      {children}
      <p className="text-sm text-[#9aa1bb]">{details.join(" · ")}</p>
    </>
  );
}

const openedDetails = ({ rarity, share, earnedAt }: OpenedAchievement) => [
  RARITIES[rarity],
  ...(share === null ? [] : [shareText(share)]),
  `Получена ${formatRelativeDate(earnedAt, new Date())}`,
];

function SealedCard({
  item,
  onOpened,
  onNext,
  onClose,
}: {
  item: Extract<AchievementView, { _tag: "Sealed" }>;
  onOpened: (id: string) => void;
  onNext: (() => void) | undefined;
  onClose: () => void;
}) {
  const open = useAtomSet(openAchievementAtom, { mode: "promiseExit" });
  const calm = usePrefersReducedMotion();
  const busy = useRef(false);
  const [opened, setOpened] = useState<OpenedAchievement | null>(null);
  const [failed, setFailed] = useState(false);

  const unseal = async () => {
    if (busy.current) return;
    busy.current = true;
    setFailed(false);
    const exit = await open(openAchievementArgs(item.id));
    busy.current = false;
    if (Exit.isFailure(exit)) {
      setFailed(true);
      return;
    }
    onOpened(item.id);
    setOpened(exit.value);
  };

  return (
    <>
      <button
        type="button"
        autoFocus
        disabled={opened !== null}
        aria-label={opened === null ? "Распечатать" : opened.name}
        onClick={() => void unseal()}
        className={`${badgeSize} rounded-3xl outline-none focus-visible:ring-4 focus-visible:ring-ring/60`}
      >
        <Badge
          id={item.id}
          rarity={item.rarity}
          state={opened === null ? "sealed" : "revealed"}
        />
      </button>
      {opened === null ? (
        <>
          <DialogTitle className="mt-3 text-xl">Новая ачивка</DialogTitle>
          <DialogDescription
            role={failed ? "alert" : undefined}
            className="text-base text-[#c3c9e2]"
          >
            {failed
              ? "Не получилось открыть. Проверь интернет и нажми ещё раз."
              : "Нажми на значок"}
          </DialogDescription>
        </>
      ) : (
        <div className="ach-caption flex flex-col items-center gap-2">
          <Caption
            title={opened.name}
            text={opened.how}
            details={openedDetails(opened)}
          />
          <Button
            autoFocus
            size="lg"
            className="mt-3"
            onClick={onNext ?? onClose}
          >
            {onNext === undefined ? "Забрать" : "Следующая"}
          </Button>
        </div>
      )}
      {opened !== null && !calm && <Confetti />}
    </>
  );
}

function Card({
  item,
  onClose,
}: {
  item: Exclude<AchievementView, { _tag: "Sealed" }>;
  onClose: () => void;
}) {
  return (
    <>
      <div className={badgeSize}>
        {item._tag === "Hidden" ? (
          <Badge rarity={item.rarity} state="secret" />
        ) : (
          <Badge
            id={item.id}
            rarity={item.rarity}
            state={item._tag === "Opened" ? "open" : "locked"}
          />
        )}
      </div>
      {item._tag === "Hidden" && (
        <Caption
          title="Секретная"
          text="Условие узнаешь, когда получишь."
          details={[RARITIES[item.rarity]]}
        />
      )}
      {item._tag === "Opened" && (
        <Caption
          title={item.name}
          text={item.how}
          details={openedDetails(item)}
        />
      )}
      {item._tag === "Locked" && (
        <Caption
          title={item.name}
          text={item.how}
          details={[
            RARITIES[item.rarity],
            ...(item.share === null ? [] : [shareText(item.share)]),
          ]}
        >
          {item.progress !== null && (
            <div className="my-1 flex w-56 flex-col gap-1.5 text-sm">
              <ProgressBar progress={item.progress} />
              <span>{progressText(item.progress)}</span>
            </div>
          )}
        </Caption>
      )}
      <Button
        autoFocus
        size="lg"
        variant="secondary"
        className="mt-3"
        onClick={onClose}
      >
        Понятно
      </Button>
    </>
  );
}

export function AchievementDialog({
  item,
  onOpened,
  onNext,
  onClose,
}: {
  item: AchievementView | null;
  onOpened: (id: string) => void;
  /** Нет — запечатанных больше не осталось. */
  onNext: (() => void) | undefined;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={item !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {item !== null && (
        <DialogContent
          // Окно во весь экран, поэтому нажатие «мимо» — это нажатие на само окно.
          onClick={(event) => {
            if (event.target === event.currentTarget) onClose();
          }}
          className="inset-0 flex h-dvh max-w-none translate-x-0 translate-y-0 flex-col items-center justify-center gap-2 overflow-x-hidden overflow-y-auto rounded-none border-0 bg-[#07080d]/95 p-5 text-center text-[#eef1ff] sm:max-w-none"
        >
          {item._tag === "Sealed" ? (
            <SealedCard
              key={item.id}
              item={item}
              onOpened={onOpened}
              onNext={onNext}
              onClose={onClose}
            />
          ) : (
            <Card item={item} onClose={onClose} />
          )}
        </DialogContent>
      )}
    </Dialog>
  );
}
