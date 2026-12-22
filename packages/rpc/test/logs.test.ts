import { describe, expect, it } from "bun:test";
import { Cause, Redacted, Schema } from "effect";
import {
  AgentLogBatch,
  LOG_FIELDS_MAX_BYTES,
  LOG_LINE_MAX_BYTES,
  LOG_TRUNCATED_MARK,
  logMessageParts,
  maskSecrets,
  safeFields,
  truncateLine,
} from "../src/logs";

describe("maskSecrets", () => {
  it("masks the signature and key id of a presigned S3 link", () => {
    const masked = maskSecrets(
      "fetch https://s3.example/b/p.tar.gz?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIA123%2F20261214&X-Amz-Signature=deadbeef01 failed",
    );
    expect(masked).not.toContain("deadbeef01");
    expect(masked).not.toContain("AKIA123");
    expect(masked).toContain("X-Amz-Signature=*** failed");
  });

  it("hides jwt, steam refresh token, bearer, worker token and password pairs", () => {
    expect(
      maskSecrets("refresh eyAidHlwIjoiSldUIn0.eyJzdWIiOiI3NjU2MSJ9.sig"),
    ).not.toContain("eyAid");
    expect(maskSecrets("Authorization: Bearer abc.def")).toBe(
      "Authorization: Bearer ***",
    );
    expect(maskSecrets(`WORKER_TOKEN=cgw_${"a".repeat(43)}`)).not.toContain(
      "cgw_a",
    );
    expect(maskSecrets('{"password":"hunter22"}')).toBe('{"password":"***"}');
    expect(maskSecrets("passwd: hunter22")).not.toContain("hunter22");
  });

  it("hides exact extra values but ignores short ones", () => {
    const text = "dump: s3cr3tValue and abc are both here";
    const masked = maskSecrets(text, ["s3cr3tValue", "abc"]);
    expect(masked).not.toContain("s3cr3tValue");
    expect(masked).toContain("abc");
  });

  it("hides prefixed env-style keys (M1) but keeps a non-key suffix match untouched", () => {
    expect(maskSecrets("SELECTEL_PASSWORD=hunter22")).toBe(
      "SELECTEL_PASSWORD=***",
    );
    expect(maskSecrets("CG_REGISTRY_PASSWORD=hunter22")).toBe(
      "CG_REGISTRY_PASSWORD=***",
    );
    expect(maskSecrets(`WORKER_TOKEN=${"a".repeat(10)}`)).toBe(
      "WORKER_TOKEN=***",
    );
    // Ключ должен сразу продолжаться `:`/`=`, поэтому "passwordless" — не ключ.
    expect(maskSecrets("passwordless=true")).toBe("passwordless=true");
  });

  it("hides Epic exchange and device codes in text and JSON", () => {
    expect(maskSecrets("exchangeCode=0123456789abcdef")).toBe(
      "exchangeCode=***",
    );
    expect(maskSecrets("CG_EGS_EXCHANGE_CODE=0123456789abcdef")).toBe(
      "CG_EGS_EXCHANGE_CODE=***",
    );
    expect(maskSecrets('{"deviceCode":"0123456789abcdef"}')).toBe(
      '{"deviceCode":"***"}',
    );
  });
});

describe("truncateLine", () => {
  it("cuts at 8 KB on a char boundary and marks it", () => {
    const long = "я".repeat(9000);
    const result = truncateLine(long);
    const resultBytes = new TextEncoder().encode(result).length;
    const markBytes = new TextEncoder().encode(LOG_TRUNCATED_MARK).length;
    expect(resultBytes).toBeLessThanOrEqual(LOG_LINE_MAX_BYTES + markBytes);
    expect(result.endsWith(LOG_TRUNCATED_MARK)).toBe(true);
    // Валидный UTF-8: разбит по code point, не по байту.
    expect(() =>
      new TextDecoder("utf-8", { fatal: true }).decode(
        new TextEncoder().encode(result),
      ),
    ).not.toThrow();

    const short = "короткая строка";
    expect(truncateLine(short)).toBe(short);
  });
});

describe("safeFields", () => {
  it("redacts Redacted, flattens Error and caps size", () => {
    const result = safeFields({ t: Redacted.make("x"), e: new Error("boom") });
    expect(result).toEqual({ t: "<redacted>", e: "boom" });

    const big = safeFields({ blob: "x".repeat(10 * 1024) });
    expect(big).toBeDefined();
    expect(Object.keys(big as Record<string, unknown>)).toEqual(["truncated"]);
    const truncated = (big as Record<string, unknown>).truncated as string;
    expect(new TextEncoder().encode(truncated).length).toBeLessThanOrEqual(
      LOG_FIELDS_MAX_BYTES,
    );
  });

  it("masks secrets even past the depth cutoff", () => {
    const workerToken = `cgw_${"x".repeat(40)}`;
    const result = safeFields({
      l1: { l2: { l3: { l4: { token: workerToken } } } },
    });
    expect(JSON.stringify(result)).not.toContain(workerToken);
  });

  it("masks by key name regardless of value shape (M2)", () => {
    const result = safeFields({
      password: "hunter22",
      nested: { apiToken: "x", SELECTEL_PASSWORD: "y" },
      appId: 1,
    });
    expect(result).toEqual({
      password: "***",
      nested: { apiToken: "***", SELECTEL_PASSWORD: "***" },
      appId: 1,
    });
  });

  it("masks Epic exchange/device codes by key name", () => {
    expect(
      safeFields({
        exchangeCode: "0123456789abcdef",
        device_code: "x",
        appName: "Fortnite",
      }),
    ).toEqual({ exchangeCode: "***", device_code: "***", appName: "Fortnite" });
  });

  it("keeps fields whose name only starts with a secret word", () => {
    const result = safeFields({ tokenWorkerId: "w1", passwordless: "yes" });
    expect(result).toEqual({ tokenWorkerId: "w1", passwordless: "yes" });
  });
});

describe("logMessageParts", () => {
  it("splits text, fields and cause", () => {
    const cause = Cause.fail("x");
    const withCause = logMessageParts(
      ["Install failed", { jobId: "j" }],
      cause,
    );
    expect(withCause.message).toBe("Install failed");
    expect(withCause.fields?.jobId).toBe("j");
    expect(String(withCause.fields?.cause)).toContain("x");

    const plain = logMessageParts(["a", 1, "b"]);
    expect(plain.message).toBe("a 1 b");
    expect(plain.fields).toBeUndefined();
  });

  it("masks secrets inside the cause text", () => {
    const cause = Cause.fail("login failed, Authorization: Bearer abc.def");
    const result = logMessageParts(["Login failed"], cause);
    expect(result.fields?.cause).toBeDefined();
    expect(String(result.fields?.cause)).not.toContain("abc.def");
  });
});

describe("поля строки проходят кодек agent.logs", () => {
  const encode = Schema.encodeUnknownSync(Schema.toCodecJson(AgentLogBatch));
  const encodedFields = (fields: Record<string, unknown>): unknown => {
    const parts = logMessageParts(["m", fields]);
    const batch = encode({
      lines: [
        {
          at: "2026-12-22T00:00:00Z",
          source: "agent",
          level: "Info",
          ...parts,
        },
      ],
    }) as { lines: ReadonlyArray<{ fields?: unknown }> };
    return batch.lines[0]?.fields;
  };

  it("drops undefined keys at any depth", () => {
    expect(
      encodedFields({
        url: "u",
        sharedLibrary: undefined,
        a: { b: undefined },
      }),
    ).toEqual({ url: "u", a: {} });
  });

  it("keeps array positions when an item is undefined", () => {
    expect(encodedFields({ list: [1, undefined, 3] })).toEqual({
      list: [1, null, 3],
    });
  });

  it("turns numbers, functions and symbols JSON cannot hold into text", () => {
    const fields = encodedFields({
      nan: Number.NaN,
      inf: Number.POSITIVE_INFINITY,
      sym: Symbol("s"),
      deep: { a: { b: { c: undefined, d: Number.NaN } } },
    });
    expect(fields).toMatchObject({
      nan: "NaN",
      inf: "Infinity",
      sym: "Symbol(s)",
    });
  });
});
