import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react";
import { useRouterState } from "@tanstack/react-router";
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { MessageSquareHeart, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/shared/ui/button";
import { SurveyDialog } from "@/features/feedback/SurveyDialog";
import { feedbackBannerHiddenOn } from "@/features/feedback/bannerPages";
import { meAtom } from "@/features/auth/rpc";
import {
  dismissFeedbackArgs,
  dismissFeedbackAtom,
  feedbackPendingAtom,
} from "@/features/feedback/rpc";

/** Монтируется в корне; гостю и на скрытых страницах ничего не запрашивает. */
export function FeedbackBanner() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  if (feedbackBannerHiddenOn(pathname)) return null;
  return <SignedInBanner pathname={pathname} />;
}

function SignedInBanner({ pathname }: { pathname: string }) {
  const me = useAtomValue(meAtom);
  if (!AsyncResult.isSuccess(me)) return null;
  return <PendingBanner pathname={pathname} />;
}

/** Перезапрос при смене страницы и возврате в окно: сессия могла кончиться в другой вкладке. */
function useRefreshOnNavigation(pathname: string) {
  const refresh = useAtomRefresh(feedbackPendingAtom);
  const first = useRef(true);

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    refresh();
  }, [pathname, refresh]);

  useEffect(() => {
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);
}

function PendingBanner({ pathname }: { pathname: string }) {
  const result = useAtomValue(feedbackPendingAtom);
  const dismiss = useAtomSet(dismissFeedbackAtom, { mode: "promiseExit" });
  const [hiddenId, setHiddenId] = useState<string | null>(null);
  const [surveyOpen, setSurveyOpen] = useState(false);
  useRefreshOnNavigation(pathname);

  const pending = Option.getOrNull(AsyncResult.value(result));
  if (pending === null || pending.sessionId === hiddenId) return null;

  const hide = () => setHiddenId(pending.sessionId);

  return (
    <>
      <div
        role="region"
        aria-label="Отзыв об игре"
        className="animate-in fade-in-0 relative z-30 border-b border-white/10 bg-gradient-to-r from-[#1a1f33] via-[#161a28] to-[#13161d] text-[#eef1ff] duration-500"
      >
        <div className="mx-auto flex max-w-screen-2xl items-center gap-3 px-4 py-2.5 sm:gap-4 sm:px-6">
          <MessageSquareHeart
            aria-hidden
            className="hidden size-5 shrink-0 text-primary sm:block"
          />
          <p className="min-w-0 flex-1 text-sm leading-snug">
            Как поиграли в{" "}
            <span className="font-semibold">{pending.gameName}</span>?{" "}
            <span className="text-[#a9afc4]">
              Расскажите за пару минут — это очень поможет
            </span>
          </p>
          <Button
            size="sm"
            className="shrink-0"
            onClick={() => setSurveyOpen(true)}
          >
            Оставить отзыв
          </Button>
          <button
            type="button"
            aria-label="Скрыть"
            onClick={() => {
              hide();
              void dismiss(dismissFeedbackArgs(pending.sessionId));
            }}
            className="-mr-1 flex size-8 shrink-0 items-center justify-center rounded-md text-[#8a90a8] transition-colors hover:bg-white/5 hover:text-[#eef1ff]"
          >
            <X aria-hidden className="size-4" />
          </button>
        </div>
      </div>
      <SurveyDialog
        key={pending.sessionId}
        pending={pending}
        open={surveyOpen}
        onOpenChange={setSurveyOpen}
        onDone={hide}
      />
    </>
  );
}
