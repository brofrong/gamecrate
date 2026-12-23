import { cn } from "@/shared/lib/utils";

const SIZE = 21;

/** Детерминированный рисунок, похожий на QR: сканировать его незачем. */
const QR_PATH = (() => {
  let seed = 7;
  let path = "";
  const inFinder = (r: number, c: number) =>
    (r < 8 && c < 8) || (r < 8 && c > 12) || (r > 12 && c < 8);
  const finder = (r: number, c: number) => {
    const x = c > 12 ? c - 14 : c;
    const y = r > 12 ? r - 14 : r;
    if (x < 0 || y < 0 || x > 6 || y > 6) return false;
    const ring = Math.max(Math.abs(x - 3), Math.abs(y - 3));
    return ring !== 2;
  };
  for (let r = 0; r < SIZE; r++)
    for (let c = 0; c < SIZE; c++) {
      seed = (seed * 16807) % 2147483647;
      if (inFinder(r, c) ? finder(r, c) : (seed & 4) !== 0)
        path += `M${c} ${r}h1v1h-1z`;
    }
  return path;
})();

export function Phone({ linked, still }: { linked: boolean; still: boolean }) {
  return (
    <div className="h-[430px] w-[210px] rounded-[38px] bg-[linear-gradient(150deg,#3a4060,#12152a_30%,#1c2140)] p-[9px] shadow-[0_50px_90px_rgba(0,0,0,0.7),inset_0_0_0_1.5px_rgba(255,255,255,0.23)]">
      <div className="flex h-full flex-col items-center rounded-[30px] bg-[#0c1428] px-4 pt-10 text-center">
        <span className="text-[15px] font-bold">Steam Guard</span>
        <div
          className={cn(
            "relative my-6 size-[142px] overflow-hidden rounded-[14px] bg-white p-3 outline-3 outline-offset-8 transition-[outline-color] duration-300",
            linked ? "outline-brand-ok" : "outline-brand-cyan",
          )}
        >
          <svg
            viewBox={`0 0 ${SIZE} ${SIZE}`}
            shapeRendering="crispEdges"
            className="block size-full"
          >
            <path d={QR_PATH} fill="#0b0e1f" />
          </svg>
          {!linked && !still && (
            <i className="absolute inset-x-0 top-0 h-[3px] animate-[gc-scan_1.6s_ease-in-out_infinite] bg-brand-cyan shadow-[0_0_18px_6px_rgb(var(--brand-glow-rgb)/0.5)]" />
          )}
        </div>
        <span
          className={cn(
            "rounded-xl bg-brand-ok px-4 py-2.5 text-sm font-extrabold text-[#04140c] transition-[opacity,transform] duration-400",
            linked ? "opacity-100" : "scale-60 opacity-0",
          )}
        >
          ✓ Привязано
        </span>
      </div>
    </div>
  );
}
