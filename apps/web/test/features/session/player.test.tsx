// У защищённой сессии владелец открывает стрим с `?token=`, гость-зритель — ещё с `#shared`;
// повтор после 5xx от прокси (Selkies ещё не поднялся) и перезагрузка не теряют ни токен,
// ни `#shared`.
import { afterEach, describe, expect, it, jest, mock } from "bun:test";
import { defaultStreamSettings, type SessionView } from "@cg/rpc";
import { act, fireEvent, render } from "@testing-library/react";
import { createRef } from "react";
import { Player, StreamFrame } from "../../../src/features/session/Player";

const sessionId = "0b5c1a52-7f4e-4f1e-9a43-3c1d2e5f6a7b";

const view = (patch: Partial<SessionView> = {}) =>
  ({
    id: sessionId,
    appId: 620,
    gameName: "Portal 2",
    state: "playing",
    streamReady: true,
    failReason: null,
    idleDeadline: null,
    installPercent: null,
    stage: null,
    installStage: null,
    hadInstall: false,
    timing: null,
    playedSeconds: 0,
    previousPlayedAt: null,
    createdAt: "2026-10-17T10:00:00.000Z",
    queue: null,
    limit: null,
    stopRequested: false,
    installExpected: false,
    streamToken: null,
    steamDialog: null,
    ...patch,
  }) satisfies SessionView;

const noop = () => {};

const fakeBridge = () => ({
  attach: mock((_frame: HTMLIFrameElement) => {}),
  update: mock(() => {}),
  setStatsOpen: mock((_open: boolean) => {}),
  frameWindow: mock((): Window | null => null),
  detach: mock(() => {}),
});

/**
 * Документ iframe ответил `status`: Navigation Timing отдаёт его в `responseStatus`.
 * `reload` — `location.reload()` окна iframe; бросает — как браузер, запретивший доступ.
 */
const frameAnswered = (
  frame: HTMLIFrameElement,
  status: number,
  reload: () => void,
) => {
  Object.defineProperty(frame, "contentWindow", {
    configurable: true,
    value: Object.assign(new EventTarget(), {
      focus: noop,
      performance: {
        getEntriesByType: () => [{ responseStatus: status }],
      },
      location: { reload },
    }),
  });
};

afterEach(() => {
  jest.useRealTimers();
});

describe("iframe стрима", () => {
  it("iframe защищённой сессии — src с ?token=; после 5xx повтор сохраняет ?token=", () => {
    jest.useFakeTimers();
    const { container } = render(
      <Player
        view={view({ streamToken: "tok/en+1" })}
        onExit={noop}
        onHere={noop}
        onLibrary={noop}
        onPlayAgain={noop}
        streamSettings={{
          settings: { ...defaultStreamSettings, menuTourSeen: true },
          loaded: true,
          update: noop,
        }}
        bridge={fakeBridge()}
      />,
    );
    const frame = container.querySelector("iframe") as HTMLIFrameElement;
    const src = `/stream/${sessionId}/?token=tok%2Fen%2B1`;
    expect(frame.getAttribute("src")).toBe(src);

    // Окно iframe недоступно — повтор через about:blank (тот же адрес не перезагрузил бы
    // документ), затем тот же адрес с токеном.
    frameAnswered(frame, 502, () => {
      throw new Error("blocked");
    });
    fireEvent.load(frame);
    act(() => jest.advanceTimersByTime(3_000));
    expect(frame.getAttribute("src")).toBe("about:blank");
    fireEvent.load(frame);
    expect(frame.getAttribute("src")).toBe(src);
  });

  it("после 5xx — перезагрузка документа iframe (адрес документа с ?token= не меняется)", () => {
    jest.useFakeTimers();
    const reload = mock(() => {});
    const ref = createRef<HTMLIFrameElement>();
    const { container } = render(
      <StreamFrame
        ref={ref}
        sessionId={sessionId}
        token="abc"
        viewer={false}
        hidden={false}
        onLoad={noop}
      />,
    );
    const frame = container.querySelector("iframe") as HTMLIFrameElement;
    frameAnswered(frame, 503, reload);
    fireEvent.load(frame);
    act(() => jest.advanceTimersByTime(3_000));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(frame.getAttribute("src")).toBe(`/stream/${sessionId}/?token=abc`);
  });

  it("зритель — src с #shared; повтор после 5xx сохраняет #shared", () => {
    jest.useFakeTimers();
    const ref = createRef<HTMLIFrameElement>();
    const onLoad = mock((_frame: HTMLIFrameElement) => {});
    const { container } = render(
      <StreamFrame
        ref={ref}
        sessionId={sessionId}
        token="guest"
        viewer
        hidden={false}
        onLoad={onLoad}
      />,
    );
    const frame = container.querySelector("iframe") as HTMLIFrameElement;
    const src = `/stream/${sessionId}/?token=guest#shared`;
    expect(frame.getAttribute("src")).toBe(src);
    // Повтор не присваивает тот же адрес с `#shared` напрямую: при совпадении с текущим это
    // переход по якорю без перезагрузки. Сначала about:blank, после его загрузки — адрес;
    // загрузка about:blank — служебная, наружу (`onLoad`) не уходит.
    frameAnswered(frame, 500, () => {
      throw new Error("blocked");
    });
    fireEvent.load(frame);
    act(() => jest.advanceTimersByTime(3_000));
    expect(frame.getAttribute("src")).toBe("about:blank");
    fireEvent.load(frame);
    expect(frame.getAttribute("src")).toBe(src);
    expect(onLoad).toHaveBeenCalledTimes(1);
  });

  it("2xx — без повтора", () => {
    jest.useFakeTimers();
    const reload = mock(() => {});
    const ref = createRef<HTMLIFrameElement>();
    const { container } = render(
      <StreamFrame
        ref={ref}
        sessionId={sessionId}
        token={null}
        viewer={false}
        hidden={false}
        onLoad={noop}
      />,
    );
    const frame = container.querySelector("iframe") as HTMLIFrameElement;
    expect(frame.getAttribute("src")).toBe(`/stream/${sessionId}/`);
    frameAnswered(frame, 200, reload);
    fireEvent.load(frame);
    act(() => jest.advanceTimersByTime(3_000));
    expect(reload).not.toHaveBeenCalled();
  });
});

describe("плашка поверх игры", () => {
  const shown = (state: SessionView["state"]) => {
    const { container } = render(
      <Player
        view={view({ state })}
        onExit={noop}
        onHere={noop}
        onLibrary={noop}
        onPlayAgain={noop}
        bridge={fakeBridge()}
        toast={<p id="toast">Новая ачивка</p>}
      />,
    );
    return container.querySelector("main #toast") !== null;
  };

  it("внутри <main>, на котором запрашивается полный экран", () => {
    expect(shown("playing")).toBe(true);
  });

  it("на экране загрузки её нет", () => {
    expect(shown("starting")).toBe(false);
  });
});
