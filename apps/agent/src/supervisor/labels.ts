import { OwnGamePackage } from "@cg/rpc";
import { Schema } from "effect";

export const formatBaseVersion = (version: number | null) =>
  version === null ? "" : String(version);

/** `null` — профиля не было; `undefined` — метки нет или она испорчена. */
export const parseBaseVersion = (
  label: string | undefined,
): number | null | undefined => {
  if (label === undefined) return undefined;
  if (label === "") return null;
  return /^-?\d{1,15}$/.test(label) ? Number(label) : undefined;
};

export const formatOwnGame = (pkg: OwnGamePackage) =>
  `${pkg.slug}/${pkg.version}`;

/** `{ ok: true, pkg: undefined }` — метки нет (не своя игра), `{ ok: false }` — испорчена. */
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

export const envValue = (
  env: ReadonlyArray<string> | undefined,
  key: string,
): string | undefined => {
  const prefix = `${key}=`;
  const entry = env?.find((line) => line.startsWith(prefix));
  return entry?.slice(prefix.length);
};
