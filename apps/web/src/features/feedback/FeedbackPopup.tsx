import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react";
import { useRouterState } from "@tanstack/react-router";
import { Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import { MessageSquareHeart, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/shared/ui/button";
import { SurveyDialog } from "@/features/feedback/SurveyDialog";
import { feedbackPopupHiddenOn } from "@/features/feedback/popupPages";
import { meAtom } from "@/features/auth/rpc";
import {
  dismissFeedbackArgs,
  dismissFeedbackAtom,
  feedbackPendingAtom,
} from "@/features/feedback/rpc";

/** Монтируется в корне; гостю и на скрытых страницах ничего не запрашивает. */
export function FeedbackPopup() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  if (feedbackPopupHiddenOn(pathname)) return null;
  return <SignedInPopup pathname={pathname} />;
}

function SignedInPopup({ pathname }: { pathname: string }) {
  const me = useAtomValue(meAtom);
  if (!AsyncResult.isSuccess(me)) return null;
  return <PendingPopup pathname={pathname} />;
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

function PendingPopup({ pathname }: { pathname: string }) {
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
      {/* `fixed`: в потоке карточка сдвигала бы страницы, которые считают высоту от экрана. */}
      <div
        role="region"
        aria-label="Отзыв об игре"
        className="animate-in fade-in-0 slide-in-from-bottom-8 fixed inset-x-3 bottom-[calc(var(--bottom-bar,0px)+0.75rem)] z-40 rounded-2xl border border-white/10 bg-[#1b1f2b] p-4 text-[#eef1ff] shadow-[0_16px_40px_rgba(0,0,0,0.5)] duration-500 motion-reduce:animate-none sm:left-auto sm:w-[340px] md:right-6 md:bottom-6"
      >
        <button
          type="button"
          aria-label="Скрыть"
          onClick={() => {
            hide();
            void dismiss(dismissFeedbackArgs(pending.sessionId));
          }}
          className="absolute top-2 right-2 flex size-8 items-center justify-center rounded-md text-[#8a90a8] transition-colors hover:bg-white/5 hover:text-[#eef1ff]"
        >
          <X aria-hidden className="size-4" />
        </button>
        <div className="flex items-start gap-3 pr-7">
          <MessageSquareHeart
            aria-hidden
            className="mt-0.5 size-5 shrink-0 text-primary"
          />
          <div className="min-w-0 text-sm leading-snug">
            <p className="line-clamp-2 break-words">
              Как поиграли в{" "}
              <span className="font-semibold">{pending.gameName}</span>?
            </p>
            <p className="mt-1 text-[#a9afc4]">
              Расскажите за пару минут — это очень поможет
            </p>
          </div>
        </div>
        <Button
          size="sm"
          className="mt-3 w-full"
          onClick={() => setSurveyOpen(true)}
        >
          Оставить отзыв
        </Button>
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
