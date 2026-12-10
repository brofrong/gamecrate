// Метки и окружение контейнера сессии: по ним подхваченная после перезапуска
// агента сессия восстанавливает то, что знала начавшая её.
import { OwnGamePackage } from "@cg/rpc";
import { Schema } from "effect";

export const formatBaseVersion = (version: number | null) =>
  version === null ? "" : String(version);

/** Значение метки базовой версии; `undefined` — метки нет или она испорчена. */
export const parseBaseVersion = (
  label: string | undefined,
): number | null | undefined => {
  if (label === undefined) return undefined;
  if (label === "") return null;
  return /^-?\d{1,15}$/.test(label) ? Number(label) : undefined;
};

/** Значение метки `OWN_GAME_LABEL`: `<slug>/<version>`. */
export const formatOwnGame = (pkg: OwnGamePackage) =>
  `${pkg.slug}/${pkg.version}`;

/**
 * Метка `OWN_GAME_LABEL` → пакет: `{ ok: true, pkg: undefined }` — метки нет
 * (Steam-игра), `{ ok: false }` — метка испорчена.
 */
export const parseOwnGame = (
  label: string | undefined,
):
  | { readonly ok: true; readonly pkg: OwnGamePackage | undefined }
  | { readonly ok: false } => {
  if (label === undefined) return { ok: true, pkg: undefined };
  const [slug, version, ...rest] = label.split("/");
  const pkg = { slug, version };
  return rest.length === 0 && Schema.is(OwnGamePackage)(pkg)
    ? { ok: true, pkg }
    : { ok: false };
};

/** Значение `KEY=` в строках окружения контейнера (`ContainerInfo.env`); нет — `undefined`. */
export const envValue = (
  env: ReadonlyArray<string> | undefined,
  key: string,
): string | undefined => {
  const prefix = `${key}=`;
  const entry = env?.find((line) => line.startsWith(prefix));
  return entry?.slice(prefix.length);
};
