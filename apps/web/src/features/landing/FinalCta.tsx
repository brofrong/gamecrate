import { PlayButton } from "./PlayButton";

export function FinalCta() {
  return (
    <section className="relative overflow-hidden py-[120px] text-center">
      {/* `closest-side`: свечение гаснет до края блока, иначе край виден швом. */}
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(closest-side,rgb(var(--brand-accent-2-rgb)/0.2),transparent)]" />
      <div className="relative mx-auto max-w-[1180px] px-7">
        <h2 className="mb-[18px] text-[clamp(34px,5vw,64px)] leading-none font-extrabold tracking-[-0.04em]">
          Твои игры <span className="text-gradient">ждут</span>.
        </h2>
        <p className="mb-[30px] text-lg text-brand-muted">
          Войди и выбери, во что сегодня.
        </p>
        <PlayButton variant="primary" />
      </div>
    </section>
  );
}
