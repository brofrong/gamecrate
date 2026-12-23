import { useRef } from "react";
import type { DownloadSample } from "@/features/session/loadingSteps";

/**
 * Когда пришёл текущий процент скачивания: по этому моменту `waitSummary` держит оценку
 * между сменами процента. Ref, а не state: снимок нужен в том же рендере, где сменился процент.
 */
export function useDownloadSample(
  percent: number | null,
  nowServerMs: number,
): DownloadSample | undefined {
  const sample = useRef<DownloadSample | undefined>(undefined);
  if (percent === null) sample.current = undefined;
  else if (sample.current?.percent !== percent) {
    sample.current = { percent, atServerMs: nowServerMs };
  }
  return sample.current;
}
