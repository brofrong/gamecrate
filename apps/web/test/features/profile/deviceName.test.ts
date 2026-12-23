import { describe, expect, it } from "bun:test";
import { deviceName } from "../../../src/features/profile/deviceName";

const chrome = "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0";

describe("deviceName", () => {
  it.each([
    [
      `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${chrome} Safari/537.36`,
      "Chrome · macOS",
    ],
    [
      `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${chrome} YaBrowser/26.10 Safari/537.36`,
      "Яндекс Браузер · Windows",
    ],
    [
      `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${chrome} Safari/537.36 Edg/149.0`,
      "Edge · Windows",
    ],
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1",
      "Safari · iPhone",
    ],
    [
      `Mozilla/5.0 (Linux; Android 16; K) ${chrome} Mobile Safari/537.36`,
      "Chrome · Android",
    ],
    [
      `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${chrome} Safari/537.36 Edg/149.0 GameCrateDesktop`,
      "Приложение GameCrate · Windows",
    ],
    [
      "Mozilla/5.0 (X11; Linux x86_64; rv:150.0) Gecko/20100101 Firefox/150.0",
      "Firefox · Linux",
    ],
    ["curl/8", "Неизвестное устройство"],
    [null, "Неизвестное устройство"],
  ])("%s", (userAgent, name) => {
    expect(deviceName(userAgent)).toBe(name);
  });
});
