import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { healthUrl, isHealthy } from "../src/healthcheck";

const errors = spyOn(console, "error").mockImplementation(() => undefined);
afterEach(() => errors.mockClear());

describe("healthcheck", () => {
  it("порт из окружения сервиса, пустой — умолчание", () => {
    expect(healthUrl("api", {})).toBe("http://localhost:3000/healthz");
    expect(healthUrl("api", { PORT: "" })).toBe(
      "http://localhost:3000/healthz",
    );
    expect(healthUrl("api", { PORT: "3100" })).toBe(
      "http://localhost:3100/healthz",
    );
    expect(healthUrl("orchestrator", { PORT: "3000" })).toBe(
      "http://localhost:3001/healthz",
    );
    expect(healthUrl("orchestrator", { ORCHESTRATOR_PORT: "3101" })).toBe(
      "http://localhost:3101/healthz",
    );
  });

  it("200 — здоров; 503 и закрытый порт — нет, с причиной", async () => {
    let status = 200;
    const server = Bun.serve({
      port: 0,
      fetch: () => new Response(null, { status }),
    });
    const url = `http://localhost:${server.port}/healthz`;
    expect(await isHealthy(url)).toBe(true);
    status = 503;
    expect(await isHealthy(url)).toBe(false);
    expect(errors).toHaveBeenLastCalledWith(`${url}: 503`);
    await server.stop(true);
    expect(await isHealthy(url)).toBe(false);
    expect(errors).toHaveBeenCalledTimes(2);
  });
});
