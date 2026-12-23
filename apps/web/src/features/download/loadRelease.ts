import { parseRelease, type Release } from "./desktopRelease";

const manifestUrl = "/download/desktop/latest.json";

/** `null` — релиза нет: сеть, 404 или не JSON (SPA отдала index.html). */
export const loadRelease = async (): Promise<Release | null> => {
  try {
    const response = await fetch(manifestUrl);
    if (!response.ok) return null;
    return parseRelease(await response.json());
  } catch {
    return null;
  }
};
