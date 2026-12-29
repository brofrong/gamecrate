import { useFirstImage } from "@/shared/lib/useFirstImage";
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
  const { src, onError } = useFirstImage(sources);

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
      onError={onError}
      className={cn("size-full object-cover", className)}
    />
  );
}
