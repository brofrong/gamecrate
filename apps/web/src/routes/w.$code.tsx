// `/w/$code`: страница гостя по ссылке на сессию (спека «Ссылка на сессию» §4, §8). Публичная,
// без входа на сайт. Сначала `GET /api/share/<код>` — состояние ссылки и игра; гость вводит имя,
// «Смотреть» → `POST /api/share/<код>/join {name}` (ответ ставит cookie `cg_guest`). Вошёл (или
// уже входил — `joined`) — `GuestStream` со своим сокетом `GuestApi`: он монтируется только
// теперь, поэтому сокет открывается уже с cookie. Владелец, открывший свою ссылку, уходит на
// `/session/<id>`.
import { GUEST_NAME_MAX } from "@cg/rpc";
import { createRoute, Navigate, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { FullscreenLoader } from "@/components/FullscreenLoader";
import { Button } from "@/components/ui/button";
import { GuestNotice, GuestStream } from "@/guest/GuestStream";
import { rootRoute } from "./__root";

/** Ответ `GET /api/share/:code` (`apps/api/src/share/routes.ts`). */
type ShareInfo = {
  readonly state: "ok" | "ended" | "revoked" | "kicked";
  readonly game: { readonly title: string; readonly cover: string } | null;
  readonly joined: boolean;
  readonly ownerSessionId?: string;
};

/**
 * Отказ во входе по ссылке (`state` ответов `GET` и `POST /join`). `busy` —
 * только у `POST /join` (429, F1): адрес исчерпал лимит новых гостей за
 * окно, в `ShareInfo.state` (`GET`) такого значения не бывает.
 */
type Refusal = Exclude<ShareInfo["state"], "ok"> | "busy";

const refusalText: Readonly<Record<Refusal, string>> = {
  revoked: "Ссылка больше не действует",
  ended: "Сессия завершена",
  kicked: "Владелец отключил вас от сессии",
  busy: "Слишком много входов с вашего адреса — попробуйте через несколько минут",
};

const isRefusal = (value: unknown): value is Refusal =>
  typeof value === "string" && Object.hasOwn(refusalText, value);

type Step =
  | { readonly kind: "loading" }
  | { readonly kind: "failed" }
  | { readonly kind: "refused"; readonly reason: Refusal }
  | { readonly kind: "owner"; readonly sessionId: string }
  | { readonly kind: "form"; readonly info: ShareInfo }
  | { readonly kind: "joined" };

/** Не удалось связаться с сервером (сеть, 5xx). */
const FAILED_TEXT = "Не удалось открыть ссылку. Попробуйте ещё раз.";

const shareUrl = (code: string) => `/api/share/${encodeURIComponent(code)}`;

/** Шаг страницы по ответу `GET /api/share/:code`. */
const stepFor = (info: ShareInfo): Step => {
  if (info.ownerSessionId !== undefined)
    return { kind: "owner", sessionId: info.ownerSessionId };
  if (info.state !== "ok") return { kind: "refused", reason: info.state };
  if (info.joined) return { kind: "joined" };
  return { kind: "form", info };
};

function JoinForm({
  code,
  info,
  onResult,
}: {
  code: string;
  info: ShareInfo;
  onResult: (step: Step) => void;
}) {
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setPending(true);
    setError(null);
    try {
      const response = await fetch(`${shareUrl(code)}/join`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name }),
      });
      if (response.ok) {
        onResult({ kind: "joined" });
        return;
      }
      const body = (await response.json().catch(() => null)) as {
        state?: unknown;
      } | null;
      if (isRefusal(body?.state)) {
        onResult({ kind: "refused", reason: body.state });
        return;
      }
      setError(FAILED_TEXT);
    } catch {
      setError(FAILED_TEXT);
    }
    setPending(false);
  };

  const title = info.game?.title ?? "";
  return (
    <main className="flex min-h-dvh items-center justify-center px-6 py-10">
      <form
        className="flex w-full max-w-sm flex-col items-center gap-4 text-center"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        {info.game !== null && (
          <img
            src={info.game.cover}
            alt={title}
            className="aspect-[3/4] w-40 rounded-xl object-cover shadow-lg"
          />
        )}
        <h1 className="text-xl font-semibold">{`Вас пригласили в игру ${title}`}</h1>
        <input
          type="text"
          placeholder="Ваше имя"
          aria-label="Ваше имя"
          maxLength={GUEST_NAME_MAX}
          autoComplete="nickname"
          value={name}
          disabled={pending}
          onChange={(event) => setName(event.target.value)}
          className="h-11 w-full rounded-xl border border-white/12 bg-white/6 px-4 text-sm text-brand-text outline-none placeholder:text-brand-muted focus-visible:border-brand-cyan"
        />
        {error !== null && <p className="text-sm text-red-400">{error}</p>}
        <Button
          type="submit"
          disabled={pending}
          className="h-11 w-full rounded-xl bg-brand-gradient text-sm font-semibold text-brand-on-accent"
        >
          Смотреть
        </Button>
        <p className="text-sm text-muted-foreground">
          Без регистрации. Играть дадут, если владелец выдаст геймпад или
          клавиатуру
        </p>
      </form>
    </main>
  );
}

function GuestPage() {
  const { code } = guestRoute.useParams();
  const navigate = useNavigate();
  const [step, setStep] = useState<Step>({ kind: "loading" });

  useEffect(() => {
    const abort = new AbortController();
    setStep({ kind: "loading" });
    fetch(shareUrl(code), { signal: abort.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        setStep(stepFor((await response.json()) as ShareInfo));
      })
      .catch(() => {
        if (!abort.signal.aborted) setStep({ kind: "failed" });
      });
    return () => abort.abort();
  }, [code]);

  switch (step.kind) {
    case "loading":
      return <FullscreenLoader />;
    case "failed":
      return <GuestNotice text={FAILED_TEXT} />;
    case "refused":
      return <GuestNotice text={refusalText[step.reason]} />;
    case "owner":
      return (
        <Navigate to="/session/$id" params={{ id: step.sessionId }} replace />
      );
    case "form":
      return <JoinForm code={code} info={step.info} onResult={setStep} />;
    case "joined":
      return <GuestStream onExit={() => void navigate({ to: "/" })} />;
  }
}

export const guestRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/w/$code",
  component: GuestPage,
});
