import { describe, expect, it } from "bun:test";
import { lagCauses, type LagMeasures } from "../../../src/shared/lib/lag";

const fine: LagMeasures = {
  fps: 60,
  encodedFps: 60,
  lossPercent: 0.2,
  rttMs: 12,
  jitterMs: 8,
  decodeMs: 3,
  framesDropped: 0,
  gpuPercent: 40,
  cpuPercent: 30,
};
const smooth = { fps: 60, maxGapMs: 18 };

const texts = (
  patch: Partial<LagMeasures>,
  game: { fps: number; maxGapMs: number } | null = smooth,
) => lagCauses({ ...fine, ...patch }, game).map(({ text }) => text);

describe("lagCauses", () => {
  it("nothing to blame when everything is fine or unknown", () => {
    expect(texts({})).toEqual([]);
    expect(texts({}, null)).toEqual([]);
    expect(
      texts(
        {
          fps: null,
          encodedFps: null,
          lossPercent: null,
          rttMs: null,
          jitterMs: null,
          decodeMs: null,
          framesDropped: null,
          gpuPercent: null,
          cpuPercent: null,
        },
        null,
      ),
    ).toEqual([]);
  });

  it("network: loss, ping, jitter, missing frames", () => {
    expect(texts({ lossPercent: 7.1, fps: 38 })).toEqual([
      "Лагает сеть: потери 7,1 %",
    ]);
    expect(texts({ rttMs: 140 })).toEqual(["Лагает сеть: пинг 140 мс"]);
    expect(texts({ jitterMs: 120 })).toEqual([
      "Лагает сеть: кадры приходят неровно",
    ]);
    expect(texts({ fps: 38 })).toEqual([
      "Лагает сеть: доходит 38 кадров из 60",
    ]);
  });

  it("the player's computer explains missing frames before the network", () => {
    expect(texts({ decodeMs: 22, fps: 38 })).toEqual([
      "Не успевает компьютер: 22 мс на кадр",
    ]);
    expect(texts({ framesDropped: 12, fps: 48 })).toEqual([
      "Не успевает компьютер: пропускает 12 кадров в секунду",
    ]);
  });

  it("game: low FPS even though the server still sends 60", () => {
    expect(texts({}, { fps: 24, maxGapMs: 60 })).toEqual([
      "Лагает игра: 24 FPS",
    ]);
    expect(texts({}, { fps: 52, maxGapMs: 480 })).toEqual([
      "Лагает игра: замерла на 0,5 с",
    ]);
    // Игра с потолком 30 FPS не лагает; тот же FPS на забитой видеокарте — лагает.
    expect(texts({}, { fps: 30, maxGapMs: 34 })).toEqual([]);
    expect(texts({ gpuPercent: 99 }, { fps: 38, maxGapMs: 40 })).toEqual([
      "Лагает игра: 38 FPS, видеокарта занята на 99 %",
    ]);
    expect(texts({ cpuPercent: 97 }, { fps: 38, maxGapMs: 40 })).toEqual([
      "Лагает игра: 38 FPS, процессор занят на 97 %",
    ]);
  });

  it("server: sends fewer frames than it should", () => {
    expect(texts({ encodedFps: 35, fps: 35 })).toEqual([
      "Не успевает сервер: отправляет 35 кадров из 60",
    ]);
  });

  it("several causes at once are all named, network first", () => {
    expect(
      lagCauses({ ...fine, lossPercent: 5 }, { fps: 20, maxGapMs: 60 }).map(
        ({ kind }) => kind,
      ),
    ).toEqual(["network", "game"]);
  });
});
