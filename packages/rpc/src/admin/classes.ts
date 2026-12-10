import { Schema } from "effect";
import { Rpc } from "effect/rpc";

/** `rank` — сила, больше — сильнее; список отсортирован по нему. Класс с воркерами не удалить. */
export const AdminWorkerClass = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  rank: Schema.Int,
  workers: Schema.Int,
});
export type AdminWorkerClass = typeof AdminWorkerClass.Type;

export const classesRpcs = {
  // По силе, сильнейший сверху.
  list: Rpc.make("admin.classes.list", {
    success: Schema.Array(AdminWorkerClass),
  }),
  // Новый класс становится самым слабым (`rank = min − 1`, первый — `1`).
  create: Rpc.make("admin.classes.create", {
    payload: Schema.Struct({ name: Schema.String }),
    success: Schema.Literals(["ok", "duplicate"]),
  }),
  rename: Rpc.make("admin.classes.rename", {
    payload: Schema.Struct({ id: Schema.String, name: Schema.String }),
    success: Schema.Literals(["ok", "duplicate", "notFound"]),
  }),
  // Обмен `rank` с соседом одной транзакцией (`"up"` — сильнее); нет соседа — `"edge"`.
  move: Rpc.make("admin.classes.move", {
    payload: Schema.Struct({
      id: Schema.String,
      direction: Schema.Literals(["up", "down"]),
    }),
    success: Schema.Literals(["ok", "edge", "notFound"]),
  }),
  // У класса есть воркеры — `"inUse"`.
  delete: Rpc.make("admin.classes.delete", {
    payload: Schema.Struct({ id: Schema.String }),
    success: Schema.Literals(["ok", "inUse", "notFound"]),
  }),
};
