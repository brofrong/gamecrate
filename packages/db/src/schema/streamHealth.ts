import {
  index,
  integer,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { sessions } from "./sessions";

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

const sessionId = () =>
  text("session_id")
    .notNull()
    .references(() => sessions.id, { onDelete: "cascade" });

/** Замеры браузера игрока, поля — `StreamPoint` из `@cg/rpc`. `at` — время сервера. */
export const sessionStreamPoints = pgTable(
  "session_stream_points",
  {
    sessionId: sessionId(),
    at: timestamptz("at").notNull(),
    fps: real("fps"),
    encodedFps: real("encoded_fps"),
    lossPercent: real("loss_percent"),
    rttMs: real("rtt_ms"),
    jitterMs: real("jitter_ms"),
    decodeMs: real("decode_ms"),
    framesDropped: real("frames_dropped"),
    mbps: real("mbps"),
    gpuPercent: real("gpu_percent"),
    cpuPercent: real("cpu_percent"),
  },
  (t) => [
    primaryKey({ columns: [t.sessionId, t.at] }),
    index("session_stream_points_at_idx").on(t.at),
  ],
);

/** Кадры, показанные игрой, — отчёты агента `GameFrames`. */
export const sessionGameFrames = pgTable(
  "session_game_frames",
  {
    sessionId: sessionId(),
    at: timestamptz("at").notNull(),
    fps: real("fps").notNull(),
    maxGapMs: integer("max_gap_ms").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.sessionId, t.at] }),
    index("session_game_frames_at_idx").on(t.at),
  ],
);
