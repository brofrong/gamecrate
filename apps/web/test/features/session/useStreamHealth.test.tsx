// Сбор замеров для сервера и вывода о причине лага.
import {
  afterEach,
  describe,
  expect,
  it,
  jest,
  mock,
  setSystemTime,
} from "bun:test";
import type { GameFrames, StreamPoint } from "@cg/rpc";
import { act, renderHook } from "@testing-library/react";
import type { SelkiesBridge } from "../../../src/features/session/selkiesBridge";
import { useStreamHealth } from "../../../src/features/session/useStreamHealth";

type Latest = Record<string, number>;

const fakeSelkies = (patch: Latest = {}) => {
  let t = 0;
  const latest: Latest = {
    fps: 60,
    encoded_fps: 60,
    packet_loss_percent: 0,
    rtt_ms: 12,
    jitter_buffer_ms: 4,
    decode_ms: 3,
    frames_dropped: 0,
    mbps: 18,
    gpu_percent: 40,
    cpu_percent: 30,
    ...patch,
  };
  const win = {
    stream_stats: {
      // Каждое чтение — новая выборка, как у живого Selkies раз в секунду.
      get latest() {
        return { ...latest, t: ++t };
      },
    },
  } as unknown as Window;
  const bridge: SelkiesBridge = {
    attach: () => {},
    update: () => {},
    setStatsOpen: mock((_open: boolean) => {}),
    frameWindow: () => win,
    detach: () => {},
  };
  return { latest, bridge };
};

const seconds = async (count: number) => {
  for (let i = 0; i < count; i++)
    await act(async () => {
      jest.advanceTimersByTime(1_000);
      await Promise.resolve();
    });
};

const hidden = (value: boolean) =>
  Object.defineProperty(document, "hidden", {
    configurable: true,
    get: () => value,
  });

afterEach(() => {
  hidden(false);
  jest.useRealTimers();
  setSystemTime();
});

describe("useStreamHealth", () => {
  it("collects nothing until the stream is shown", async () => {
    jest.useFakeTimers();
    const { bridge } = fakeSelkies();
    const report = mock(async () => null);
    const { result } = renderHook(() =>
      useStreamHealth(bridge, 1, false, report),
    );
    await seconds(10);
    expect(bridge.setStatsOpen).toHaveBeenCalledWith(false);
    expect(report).not.toHaveBeenCalled();
    expect(result.current).toBeNull();
  });

  it("sends an averaged point every 5 s", async () => {
    jest.useFakeTimers();
    const { bridge } = fakeSelkies({ packet_loss_percent: 7 });
    const report = mock(async (_points: ReadonlyArray<StreamPoint>) => null);
    const { result } = renderHook(() =>
      useStreamHealth(bridge, 1, true, report),
    );
    await seconds(5);
    expect(report).toHaveBeenCalledTimes(1);
    expect(report.mock.calls[0]![0]).toEqual([
      {
        ageMs: 0,
        fps: 60,
        encodedFps: 60,
        lossPercent: 7,
        rttMs: 12,
        jitterMs: 4,
        decodeMs: 3,
        framesDropped: 0,
        mbps: 18,
        gpuPercent: 40,
        cpuPercent: 30,
      },
    ]);
    expect(result.current?.map(({ text }) => text)).toEqual([
      "Лагает сеть: потери 7 %",
    ]);
    await seconds(5);
    expect(report).toHaveBeenCalledTimes(2);
    expect(report.mock.calls[1]![0]).toHaveLength(1);
  });

  it("blames the game from the server's answer", async () => {
    jest.useFakeTimers();
    const { bridge } = fakeSelkies();
    const report = mock(async (): Promise<GameFrames | null> => ({
      fps: 24,
      maxGapMs: 60,
    }));
    const { result } = renderHook(() =>
      useStreamHealth(bridge, 1, true, report),
    );
    await seconds(4);
    expect(result.current).toEqual([]);
    await seconds(2);
    expect(result.current?.map(({ text }) => text)).toEqual([
      "Лагает игра: 24 FPS",
    ]);
  });

  it("keeps unsent points until the connection is back", async () => {
    jest.useFakeTimers();
    const { bridge } = fakeSelkies();
    let online = false;
    const report = mock(async (_points: ReadonlyArray<StreamPoint>) =>
      online ? null : undefined,
    );
    renderHook(() => useStreamHealth(bridge, 1, true, report));
    await seconds(10);
    online = true;
    await seconds(5);
    expect(report.mock.calls.at(-1)![0].map(({ ageMs }) => ageMs)).toEqual([
      10_000, 5_000, 0,
    ]);
    await seconds(5);
    expect(report.mock.calls.at(-1)![0]).toHaveLength(1);
  });

  it("a hidden tab does not count: the browser stops showing frames itself", async () => {
    jest.useFakeTimers();
    const { bridge } = fakeSelkies({ fps: 1 });
    const report = mock(async () => null);
    hidden(true);
    const { result } = renderHook(() =>
      useStreamHealth(bridge, 1, true, report),
    );
    await seconds(10);
    expect(report).not.toHaveBeenCalled();
    expect(result.current).toBeNull();
  });
});
