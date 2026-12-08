import { describe, expect, it } from "bun:test";
import { isSelkiesAdminPath, maskStreamToken } from "../src/streamAccess";

describe("isSelkiesAdminPath", () => {
  const trueCases = [
    // /api/tokens — выдача токенов (стенд, задача 1 п.6: 401 без ключа).
    "/api/tokens",
    "/api/tokens/",
    "/API/Tokens",
    "//api//tokens",
    "/api/%74okens",
    "/api/tokens/x",
    // Не декодируется — считаем служебным (безопасный отказ).
    "/%zz",
    // Решение задачи 1, шаг 8: /api/switch, /api/recording (любой метод),
    // /api/sessions/<id> — тоже принимают главный ключ (is_control_path,
    // stream_server.py:1855–1862).
    "/api/switch",
    "/API/Switch/",
    "/api/recording",
    "/api/recording/x",
    "/api/sessions/abc",
    "//api/sessions//abc",
  ];

  const falseCases = [
    "/",
    "/index.html",
    "/api/status",
    "/api/tokensx",
    "/websocket",
    // Bare /api/sessions (и с одним хвостовым слэшем) — обычный список без
    // ключа (webrtc_engine.py:874–893), не админский путь.
    "/api/sessions",
    "/api/sessions/",
    "/api/switchx",
    "/api/recordings",
    "/api/screenshot",
    "/api/turn",
  ];

  for (const path of trueCases) {
    it(`true для ${JSON.stringify(path)}`, () => {
      expect(isSelkiesAdminPath(path)).toBe(true);
    });
  }

  for (const path of falseCases) {
    it(`false для ${JSON.stringify(path)}`, () => {
      expect(isSelkiesAdminPath(path)).toBe(false);
    });
  }
});

describe("maskStreamToken", () => {
  it("маскирует token= до & # пробела или кавычки", () => {
    expect(maskStreamToken("GET /stream/x/?token=abc&y=1")).toBe(
      "GET /stream/x/?token=***&y=1",
    );
  });

  it("строку без token= не меняет", () => {
    const text = "GET /stream/x/?y=1";
    expect(maskStreamToken(text)).toBe(text);
  });
});
