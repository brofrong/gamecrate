import { useState } from "react";
import { cn } from "@/shared/lib/utils";

/** Первая загрузившаяся картинка из `sources`; ни одной — название игры. */
export function Artwork({
  sources,
  name,
  className,
}: {
  sources: ReadonlyArray<string | null | undefined>;
  name: string;
  className?: string;
}) {
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set());
  const src = sources.find(
    (url): url is string => url != null && url !== "" && !failed.has(url),
  );

  if (src === undefined)
    return (
      <div
        role="img"
        aria-label={name}
        className="flex size-full items-center justify-center bg-gradient-to-b from-secondary to-card p-3 text-center text-sm font-semibold"
      >
        {name}
      </div>
    );
  return (
    <img
      key={src}
      src={src}
      alt={name}
      loading="lazy"
      onError={() => setFailed((known) => new Set(known).add(src))}
      className={cn("size-full object-cover", className)}
    />
  );
}
