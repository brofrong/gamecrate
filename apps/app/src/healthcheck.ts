import type { HealthService } from "./command";

/** Порт — из того же окружения, что и у самого сервера: пустая строка значит умолчание. */
export const healthUrl = (
  service: HealthService,
  env: Readonly<Record<string, string | undefined>>,
): string => {
  const port =
    service === "api" ? env.PORT || 3000 : env.ORCHESTRATOR_PORT || 3001;
  return `http://localhost:${port}/healthz`;
};

/** Причину печатаем: Docker хранит её в `docker inspect` (`State.Health.Log`). */
export const isHealthy = async (url: string): Promise<boolean> => {
  try {
    const response = await fetch(url);
    if (response.ok) return true;
    console.error(`${url}: ${response.status}`);
  } catch (error) {
    console.error(`${url}: ${String(error)}`);
  }
  return false;
};
