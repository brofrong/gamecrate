// Обложка ведёт себя как в библиотеке Steam: чуть приподнимается, наклоняется к курсору, по ней
// скользит мягкий блик. Курсор пишем прямо в CSS-переменные, чтобы не перерисовывать React на
// каждое движение; слои — `.game-card` в styles.css.
import type { PointerEvent } from "react";
import { coverUrl } from "./data";

const follow = (e: PointerEvent<HTMLDivElement>) => {
  const card = e.currentTarget;
  // Размер берём у неподвижной обёртки: у наклонённой обложки он «плывёт» вместе с курсором.
  const box = card.getBoundingClientRect();
  const x = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
  const y = Math.min(1, Math.max(0, (e.clientY - box.top) / box.height));
  card.style.setProperty("--x", x.toFixed(3));
  card.style.setProperty("--y", y.toFixed(3));
  card.dataset.lit = "";
};

const release = (e: PointerEvent<HTMLDivElement>) => {
  const card = e.currentTarget;
  delete card.dataset.lit;
  card.style.removeProperty("--x");
  card.style.removeProperty("--y");
};

export function GameCard({ appId }: { appId: number }) {
  return (
    <div
      className="game-card"
      onPointerDown={follow}
      onPointerMove={follow}
      onPointerLeave={release}
      onPointerCancel={release}
    >
      <div>
        <img
          src={coverUrl(appId)}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
        />
      </div>
    </div>
  );
}
