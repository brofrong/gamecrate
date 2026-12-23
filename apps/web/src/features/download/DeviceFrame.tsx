// Игра на устройстве посетителя: окно его системы или телефон с экранным геймпадом.
import { StreamVideo } from "@/shared/ui/StreamVideo";
import { cn } from "@/shared/lib/utils";
import type { VisitorOs } from "./detectOs";

const frame = "shadow-[0_40px_90px_rgb(0_0_0/0.6)] ring-1 ring-white/14";

export function DeviceFrame({ os }: { os: VisitorOs | null }) {
  if (os === "android" || os === "ios") return <Phone />;
  return (
    <div
      aria-hidden="true"
      data-device={os === "macos" ? "mac" : "window"}
      className={cn("overflow-hidden rounded-[14px] bg-[#12162a]", frame)}
    >
      {os === "macos" ? <MacBar /> : <WindowBar />}
      <div className="aspect-video">
        <StreamVideo />
      </div>
    </div>
  );
}

function MacBar() {
  return (
    <div className="flex h-[38px] items-center gap-2 px-3.5">
      <i className="size-3 rounded-full bg-[#ff5f57]" />
      <i className="size-3 rounded-full bg-[#febc2e]" />
      <i className="size-3 rounded-full bg-[#28c840]" />
    </div>
  );
}

function WindowBar() {
  return (
    <div className="flex h-[38px] items-center justify-between px-3.5 text-[13px] font-semibold text-[#b9bddc]">
      GameCrate
      <svg
        viewBox="0 0 78 12"
        className="h-3 w-[78px] fill-none stroke-current stroke-[1.4]"
      >
        <path d="M0 6h11M34 1h10v10H34zM67 1l10 10M77 1 67 11" />
      </svg>
    </div>
  );
}

const pad =
  "absolute grid place-items-center rounded-full border-[1.5px] border-white/60 bg-[#0a0d1c]/40 font-extrabold text-white";

const faceButtons = [
  ["Y", "right-[14%] bottom-[40%]"],
  ["X", "right-[21%] bottom-[25%]"],
  ["B", "right-[7%] bottom-[25%]"],
  ["A", "right-[14%] bottom-[10%]"],
] as const;

function Phone() {
  return (
    <div
      aria-hidden="true"
      data-device="phone"
      className={cn(
        "rounded-[28px] bg-[#1b1f33] p-[7px] sm:rounded-[44px] sm:p-[11px]",
        frame,
      )}
    >
      <div className="relative aspect-[19.5/9] overflow-hidden rounded-[22px] sm:rounded-[34px]">
        <StreamVideo />
        <span
          className={cn(pad, "bottom-[14%] left-[7%] aspect-square w-[17%]")}
        >
          <i className="aspect-square w-[48%] rounded-full bg-white/75" />
        </span>
        {faceButtons.map(([name, place]) => (
          <span
            key={name}
            className={cn(
              pad,
              "aspect-square w-[7.4%] text-[9px] sm:text-base",
              place,
            )}
          >
            {name}
          </span>
        ))}
      </div>
    </div>
  );
}
