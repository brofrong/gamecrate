// Манифест `latest.json` отдаёт API; нет его (первый релиз ещё не выложен) — у версий «Скоро».
import { createRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import {
  detectOs,
  DownloadContent,
  type DownloadState,
  parseRelease,
} from "@/features/download";
import { Logo } from "@/shared/brand/Logo";
import { homePath } from "@/shared/lib/desktop";
import { streamPoster } from "@/shared/ui/StreamVideo";
import { rootRoute } from "./__root";

const manifestUrl = "/download/desktop/latest.json";

const loadRelease = async (): Promise<DownloadState> => {
  try {
    const response = await fetch(manifestUrl);
    if (!response.ok) return { kind: "missing" };
    const release = parseRelease(await response.json());
    return release === null ? { kind: "missing" } : { kind: "ready", release };
  } catch {
    // сеть, не JSON (SPA отдала index.html): для посетителя это «сборки ещё нет»
    return { kind: "missing" };
  }
};

export function DownloadPage() {
  const [state, setState] = useState<DownloadState>({ kind: "loading" });
  const [os] = useState(() => detectOs());

  useEffect(() => {
    let active = true;
    void loadRelease().then((next) => {
      if (active) setState(next);
    });
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="relative min-h-dvh overflow-hidden bg-brand-bg font-sans text-brand-text">
      {/* Отсвет игры на фоне: тот же кадр, что на экране устройства. */}
      <img
        src={streamPoster(false)}
        alt=""
        aria-hidden="true"
        className="pointer-events-none absolute -top-36 -right-[12%] h-[860px] w-[90%] [mask-image:radial-gradient(closest-side,#000,transparent)] object-cover opacity-45 blur-[90px] saturate-[1.3]"
      />
      <div className="relative mx-auto max-w-[1180px] px-[18px] sm:px-7">
        <header className="flex h-[72px] items-center justify-between">
          <Link to={homePath()} aria-label="GameCrate">
            <Logo height={34} />
          </Link>
          <Link
            to="/app"
            className="text-[15px] font-semibold text-brand-muted transition-colors hover:text-brand-text"
          >
            Играть в браузере
          </Link>
        </header>
        <main>
          <DownloadContent state={state} os={os} />
        </main>
      </div>
    </div>
  );
}

export const downloadRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/download",
  component: DownloadPage,
});
