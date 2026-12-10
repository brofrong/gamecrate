// Адрес iframe стрима (спека «Ссылка на сессию» §5): без токена — как раньше, у защищённой
// сессии — `?token=`, у гостя-зрителя ещё `#shared` (иначе Selkies выбивает остальных).
import { describe, expect, it } from "bun:test";
import { streamFrameSrc } from "../../../src/features/session/streamSrc";

const id = "0b5c1a52-7f4e-4f1e-9a43-3c1d2e5f6a7b";

describe("streamFrameSrc", () => {
  it("без токена — голый адрес стрима", () => {
    expect(streamFrameSrc(id, null, false)).toBe(`/stream/${id}/`);
  });

  it("с токеном — ?token=", () => {
    expect(streamFrameSrc(id, "abc123", false)).toBe(
      `/stream/${id}/?token=abc123`,
    );
  });

  it("зритель — ещё #shared", () => {
    expect(streamFrameSrc(id, "abc123", true)).toBe(
      `/stream/${id}/?token=abc123#shared`,
    );
  });

  it("зритель с местом геймпада — #player<N> вместо #shared", () => {
    expect(streamFrameSrc(id, "abc123", true, 2)).toBe(
      `/stream/${id}/?token=abc123#player2`,
    );
    expect(streamFrameSrc(id, "abc123", true, null)).toBe(
      `/stream/${id}/?token=abc123#shared`,
    );
  });

  it("токен экранируется", () => {
    expect(streamFrameSrc(id, "a+b/c=d&e#f", false)).toBe(
      `/stream/${id}/?token=a%2Bb%2Fc%3Dd%26e%23f`,
    );
  });
});
