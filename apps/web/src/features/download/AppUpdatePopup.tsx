// Приложение на Android само не обновляется: updater Tauri есть только на компьютере.
import { Download, X } from "lucide-react";
import { useEffect, useState } from "react";
import { isNewerVersion, useAndroidVersion } from "@/shared/lib/androidApp";
import { desktopOpenExternal } from "@/shared/lib/desktop";
import { Button } from "@/shared/ui/button";
import { loadRelease } from "./loadRelease";

const HIDDEN_KEY = "gamecrate.appUpdateHidden";
const HIDE_MS = 24 * 60 * 60 * 1000;
/** На телефоне приложение неделями не закрывают, а только сворачивают. */
const RECHECK_MS = 6 * 60 * 60 * 1000;

type Update = { readonly version: string; readonly url: string };

const hiddenNow = (version: string): boolean => {
  try {
    const [hidden, until] = (localStorage.getItem(HIDDEN_KEY) ?? "").split("|");
    return hidden === version && Date.now() < Number(until);
  } catch {
    return false;
  }
};

const rememberHidden = (version: string): void => {
  try {
    localStorage.setItem(HIDDEN_KEY, `${version}|${Date.now() + HIDE_MS}`);
  } catch {
    // без хранилища плашка вернётся при следующем запуске
  }
};

function useAppUpdate(): Update | null {
  const installed = useAndroidVersion();
  const [update, setUpdate] = useState<Update | null>(null);

  useEffect(() => {
    if (installed === null) return;
    let active = true;
    let checkedAt = 0;
    const check = async () => {
      checkedAt = Date.now();
      const release = await loadRelease();
      const file = release?.downloads.android;
      if (!active || release === null || file === undefined) return;
      setUpdate(
        isNewerVersion(release.version, installed)
          ? {
              version: release.version,
              url: new URL(file.url, window.location.origin).href,
            }
          : null,
      );
    };
    const onVisible = () => {
      if (!document.hidden && Date.now() - checkedAt > RECHECK_MS) void check();
    };
    void check();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [installed]);

  return update;
}

/** Показывать только вне игры и очереди: установка закрывает приложение. */
export function AppUpdatePopup() {
  const update = useAppUpdate();
  const [closed, setClosed] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  if (
    update === null ||
    closed === update.version ||
    hiddenNow(update.version)
  ) {
    return null;
  }
  return (
    <div
      role="region"
      aria-label="Новая версия приложения"
      className="animate-in fade-in-0 slide-in-from-top-8 fixed inset-x-3 top-3 z-50 mx-auto max-w-[420px] rounded-2xl border border-white/10 bg-[#1b1f2b] p-4 text-[#eef1ff] shadow-[0_16px_40px_rgba(0,0,0,0.5)] duration-500 motion-reduce:animate-none"
    >
      <button
        type="button"
        aria-label="Скрыть"
        onClick={() => {
          rememberHidden(update.version);
          setClosed(update.version);
        }}
        className="absolute top-2 right-2 flex size-10 items-center justify-center rounded-md text-[#8a90a8] transition-colors hover:bg-white/5 hover:text-[#eef1ff]"
      >
        <X aria-hidden className="size-4" />
      </button>
      <div className="flex items-start gap-3 pr-9">
        <Download aria-hidden className="mt-0.5 size-5 shrink-0 text-primary" />
        <div className="min-w-0 text-sm leading-snug">
          <p className="font-semibold">Вышла новая версия {update.version}</p>
          <p className="mt-1 text-[#a9afc4]">
            Скачайте файл и откройте его. Входить заново не нужно.
          </p>
          {failed && (
            <p role="alert" className="mt-1 text-red-400">
              Не удалось открыть браузер. Попробуйте ещё раз.
            </p>
          )}
        </div>
      </div>
      <Button
        className="mt-3 h-11 w-full"
        onClick={() =>
          void desktopOpenExternal(update.url).then((ok) => setFailed(!ok))
        }
      >
        Скачать
      </Button>
    </div>
  );
}
