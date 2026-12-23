import { useEffect, useState } from "react";
import { desktopAppInfo } from "./desktop";

/** Версия приложения для Android; `null` — не оно или ответ ещё не пришёл. */
export function useAndroidVersion(): string | null {
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void desktopAppInfo().then((info) => {
      if (active && info?.os === "android") setVersion(info.version);
    });
    return () => {
      active = false;
    };
  }, []);
  return version;
}

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;

/** Непонятная версия (не `X.Y.Z`) не новее ничего. */
export const isNewerVersion = (candidate: string, current: string): boolean => {
  const next = VERSION.exec(candidate);
  const now = VERSION.exec(current);
  if (next === null || now === null) return false;
  for (const part of [1, 2, 3]) {
    const diff = Number(next[part]) - Number(now[part]);
    if (diff !== 0) return diff > 0;
  }
  return false;
};
