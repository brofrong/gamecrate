// Хук «Запоминание» настроек стрима: правки до загрузки сохранённого значения не теряются.
import { describe, expect, it, jest, mock } from "bun:test";
import { defaultStreamSettings } from "@cg/rpc";
import { act, renderHook } from "@testing-library/react";
import {
  SAVE_DEBOUNCE_MS,
  useStreamSettingsState,
} from "../../../src/features/session/useStreamSettings";

describe("useStreamSettingsState", () => {
  it("defaults until loaded", () => {
    const save = mock(async () => {});
    const { result } = renderHook(() =>
      useStreamSettingsState(undefined, save),
    );
    expect(result.current.loaded).toBe(false);
    expect(result.current.settings).toEqual(defaultStreamSettings);
  });

  it("loaded value is adopted once; a later change of `loaded` does not overwrite edits", () => {
    const save = mock(async () => {});
    const { result, rerender } = renderHook(
      ({ loaded }) => useStreamSettingsState(loaded, save),
      {
        initialProps: {
          loaded: undefined as typeof defaultStreamSettings | undefined,
        },
      },
    );

    rerender({ loaded: { ...defaultStreamSettings, debug: "short" } });
    expect(result.current.loaded).toBe(true);
    expect(result.current.settings).toEqual({
      ...defaultStreamSettings,
      debug: "short",
    });

    act(() => result.current.update({ menuTourSeen: true }));
    rerender({ loaded: { ...defaultStreamSettings, debug: "detailed" } });
    expect(result.current.settings).toEqual({
      ...defaultStreamSettings,
      debug: "short",
      menuTourSeen: true,
    });
  });

  it("edits before load win over the loaded value", () => {
    const save = mock(async () => {});
    const { result, rerender } = renderHook(
      ({ loaded }) => useStreamSettingsState(loaded, save),
      {
        initialProps: {
          loaded: undefined as typeof defaultStreamSettings | undefined,
        },
      },
    );

    act(() => result.current.update({ debug: "short" }));
    expect(result.current.settings).toEqual({
      ...defaultStreamSettings,
      debug: "short",
    });

    rerender({ loaded: { ...defaultStreamSettings, menuTourSeen: true } });
    expect(result.current.loaded).toBe(true);
    expect(result.current.settings).toEqual({
      ...defaultStreamSettings,
      debug: "short",
      menuTourSeen: true,
    });
  });

  it("edits before load are not saved until the load", () => {
    const save = mock(async () => {});
    jest.useFakeTimers();
    try {
      const { result, rerender } = renderHook(
        ({ loaded }) => useStreamSettingsState(loaded, save),
        {
          initialProps: {
            loaded: undefined as typeof defaultStreamSettings | undefined,
          },
        },
      );

      // Правка уже действует (стрим её видит), но запись из умолчаний перетёрла бы аккаунт.
      act(() => result.current.update({ menuTourSeen: true }));
      act(() => result.current.update({ debug: "short" }));
      expect(result.current.settings.debug).toBe("short");
      act(() => jest.advanceTimersByTime(1000));
      expect(save).not.toHaveBeenCalled();

      rerender({
        loaded: {
          ...defaultStreamSettings,
          resolution: "1440p",
          bitrateMbps: 35,
        },
      });
      act(() => jest.advanceTimersByTime(SAVE_DEBOUNCE_MS));
      expect(save).toHaveBeenCalledTimes(1);
      expect(save).toHaveBeenCalledWith({
        ...defaultStreamSettings,
        resolution: "1440p",
        bitrateMbps: 35,
        menuTourSeen: true,
        debug: "short",
      });

      // Дальше — обычный debounce.
      act(() => result.current.update({ debug: "off" }));
      act(() => jest.advanceTimersByTime(SAVE_DEBOUNCE_MS));
      expect(save).toHaveBeenCalledTimes(2);
      expect(save).toHaveBeenLastCalledWith({
        ...defaultStreamSettings,
        resolution: "1440p",
        bitrateMbps: 35,
        menuTourSeen: true,
        debug: "off",
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it("no save when the load never arrives", () => {
    const save = mock(async () => {});
    jest.useFakeTimers();
    try {
      const { result, unmount } = renderHook(() =>
        useStreamSettingsState(undefined, save),
      );

      act(() => result.current.update({ debug: "detailed" }));
      expect(result.current.settings.debug).toBe("detailed");
      act(() => jest.advanceTimersByTime(10_000));
      unmount();
      expect(save).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it("loading without edits saves nothing", () => {
    const save = mock(async () => {});
    jest.useFakeTimers();
    try {
      const { rerender, unmount } = renderHook(
        ({ loaded }) => useStreamSettingsState(loaded, save),
        {
          initialProps: {
            loaded: undefined as typeof defaultStreamSettings | undefined,
          },
        },
      );
      rerender({ loaded: { ...defaultStreamSettings, debug: "short" } });
      act(() => jest.advanceTimersByTime(1000));
      unmount();
      expect(save).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it("update applies at once and saves once after 500 ms", () => {
    const save = mock(async () => {});
    jest.useFakeTimers();
    try {
      const { result } = renderHook(() =>
        useStreamSettingsState(defaultStreamSettings, save),
      );

      act(() => result.current.update({ debug: "short" }));
      expect(result.current.settings.debug).toBe("short");
      act(() => jest.advanceTimersByTime(50));
      act(() => result.current.update({ menuTourSeen: true }));
      act(() => jest.advanceTimersByTime(50));
      act(() => result.current.update({ quality: "manual", bitrateMbps: 10 }));

      expect(save).not.toHaveBeenCalled();
      act(() => jest.advanceTimersByTime(SAVE_DEBOUNCE_MS - 1));
      expect(save).not.toHaveBeenCalled();
      act(() => jest.advanceTimersByTime(1));

      expect(save).toHaveBeenCalledTimes(1);
      expect(save).toHaveBeenCalledWith({
        ...defaultStreamSettings,
        debug: "short",
        menuTourSeen: true,
        quality: "manual",
        bitrateMbps: 10,
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it("save failure keeps the settings (applied optimistically, no toast)", async () => {
    const save = mock(async () => {
      throw new Error("network down");
    });
    const warn = mock(() => {});
    const originalWarn = console.warn;
    console.warn = warn;
    jest.useFakeTimers();
    try {
      const { result } = renderHook(() =>
        useStreamSettingsState(defaultStreamSettings, save),
      );

      act(() => result.current.update({ debug: "detailed" }));
      await act(async () => {
        jest.advanceTimersByTime(SAVE_DEBOUNCE_MS);
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(save).toHaveBeenCalledTimes(1);
      expect(result.current.settings).toEqual({
        ...defaultStreamSettings,
        debug: "detailed",
      });
      expect(warn).toHaveBeenCalledWith("Stream settings not saved");
    } finally {
      jest.useRealTimers();
      console.warn = originalWarn;
    }
  });

  it("pending save is flushed on unmount", () => {
    const save = mock(async () => {});
    jest.useFakeTimers();
    try {
      const { result, unmount } = renderHook(() =>
        useStreamSettingsState(defaultStreamSettings, save),
      );

      act(() => result.current.update({ debug: "short" }));
      expect(save).not.toHaveBeenCalled();
      unmount();

      expect(save).toHaveBeenCalledTimes(1);
      expect(save).toHaveBeenCalledWith({
        ...defaultStreamSettings,
        debug: "short",
      });
    } finally {
      jest.useRealTimers();
    }
  });
});
