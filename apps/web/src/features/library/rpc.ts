// Атомы RPC библиотеки: список игр, «Запускал недавно», «В тренде», страница игры.
import { Atom } from "effect/reactivity";
import { Api, libraryKeys } from "@/shared/rpc";

/** Библиотека из БД (сервер сам синхронизирует её при первом обращении). */
export const libraryAtom = Api.query("library.list", undefined, {
  reactivityKeys: libraryKeys,
});

/** Синхронизировать библиотеку со Steam сейчас. */
export const refreshLibraryAtom = Api.mutation("library.refresh");
export const refreshLibraryArgs = {
  payload: undefined,
  reactivityKeys: libraryKeys,
} as const;

/** Блок «Запускал недавно» на главной `/app`. */
export const recentAtom = Api.query("library.recent", undefined, {
  reactivityKeys: libraryKeys,
});

/** Блок «В тренде» на главной `/app`: сейчас и за неделю. */
export const trendingAtom = Api.query("library.trending", undefined);

/** Страница игры `/app/game/<appId>` (`library.game`); обновляется вместе с библиотекой. */
export const gameAtom = Atom.family((appId: number) =>
  Api.query("library.game", { appId }, { reactivityKeys: libraryKeys }),
);
