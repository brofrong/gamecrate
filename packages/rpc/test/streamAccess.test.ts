import { describe, expect, it } from "bun:test";
import {
  isSelkiesAdminPath,
  maskStreamToken,
  normalizeSelkiesPath,
} from "../src/streamAccess";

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
    // Сегменты `.`/`..` после декодирования разрешаются до сравнения.
    "/api/x/%2E%2E/tokens",
    "/api/x/%2e%2e/tokens",
    "/api/x%2F..%2Ftokens",
    "/api/x%2F%2E%2E%2Ftokens",
    "/api/./tokens",
    "/api/%2E/tokens",
    "/api/status/../../api/switch",
    "/../../api/recording",
    "/api/sessions/abc/x/..",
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
    "/api/tokens/..",
    "/api/tokens/../status",
    "/api/tokens%2F..%2Fstatus",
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

describe("normalizeSelkiesPath", () => {
  it("разрешает . и .. после декодирования, не выходит выше корня", () => {
    expect(normalizeSelkiesPath("/api/x/%2E%2E/tokens")).toBe("/api/tokens");
    expect(normalizeSelkiesPath("/api/webrtc/signaling/./")).toBe(
      "/api/webrtc/signaling",
    );
    expect(normalizeSelkiesPath("/api/webrtc/signaling%2F..%2Fws")).toBe(
      "/api/webrtc/ws",
    );
    expect(normalizeSelkiesPath("/../..")).toBe("/");
    expect(normalizeSelkiesPath("/")).toBe("/");
    expect(normalizeSelkiesPath("//API//Ws/")).toBe("/api/ws");
    expect(normalizeSelkiesPath("/%zz")).toBeNull();
  });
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
