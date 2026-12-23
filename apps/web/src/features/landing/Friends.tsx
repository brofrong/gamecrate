// Список друзей управляет сценой: кто «в игре», тот стоит на ней кубиком. Сцена нарисована, а не
// снята: ролика игры на одном экране, который можно показывать, у нас нет.
import { Check, Eye, Gamepad2, Keyboard } from "lucide-react";
import { useState } from "react";
import { cn } from "@/shared/lib/utils";
import { coopAppIds, coverUrl } from "./data";
import { SectionHead } from "./SectionHead";

type Friend = {
  name: string;
  color: string;
  /** Чем играет, когда в игре. */
  input: string;
  keyboard?: boolean;
  /** Место кубика: сдвиг слева и высота опоры, % сцены. */
  spot: readonly [number, number];
};

const YOU: Friend = {
  name: "Ты",
  color: "var(--brand-accent)",
  input: "Клавиатура и мышь",
  spot: [7, 21],
};

export const friends: ReadonlyArray<Friend> = [
  { name: "Кирилл", color: "#ffb454", input: "Геймпад", spot: [30, 43] },
  { name: "Маша", color: "#ff8095", input: "Геймпад", spot: [54, 21] },
  {
    name: "Дэн",
    color: "#7ee08f",
    input: "Клавиатура",
    keyboard: true,
    spot: [74, 56],
  },
];

export function Friends() {
  const [playing, setPlaying] = useState<ReadonlySet<string>>(
    () => new Set(["Кирилл", "Маша"]),
  );
  const toggle = (name: string) =>
    setPlaying((prev) => {
      const next = new Set(prev);
      if (!next.delete(name)) next.add(name);
      return next;
    });
  const inGame = friends.filter((f) => playing.has(f.name));
  const watching = friends.filter((f) => !playing.has(f.name));

  return (
    <section id="friends" className="relative py-[110px]">
      <div className="mx-auto max-w-[1180px] px-4 sm:px-7">
        <SectionHead label="С друзьями" title="Позови друзей в свою игру">
          Скинь ссылку. Друг откроет её в браузере, увидит твою игру и возьмёт
          свой геймпад или клавиатуру. Регистрация и своя копия игры ему не
          нужны.
        </SectionHead>

        <div className="relative overflow-hidden rounded-3xl border border-brand-line min-[900px]:h-[500px]">
          <CoopStage players={[YOU, ...inGame]} />

          <div className="border-t border-brand-line bg-[#12161f] min-[900px]:absolute min-[900px]:inset-y-5 min-[900px]:right-5 min-[900px]:w-[310px] min-[900px]:overflow-hidden min-[900px]:rounded-2xl min-[900px]:border min-[900px]:shadow-[0_24px_60px_rgba(0,0,0,0.55)]">
            <div className="flex items-center gap-3 bg-white/5 px-4 py-3.5">
              <Avatar friend={YOU} online />
              <div className="min-w-0">
                <b className="block text-[15px] leading-tight">{YOU.name}</b>
                <span className="text-[13px] text-brand-ok">
                  Хозяин игры · {YOU.input.toLowerCase()}
                </span>
              </div>
            </div>
            <div className="grid gap-4 px-2 py-4">
              <Group title="В игре" count={inGame.length}>
                {inGame.map((f) => (
                  <Row key={f.name} friend={f} playing onClick={toggle} />
                ))}
              </Group>
              <Group title="Смотрят" count={watching.length}>
                {watching.map((f) => (
                  <Row
                    key={f.name}
                    friend={f}
                    playing={false}
                    onClick={toggle}
                  />
                ))}
              </Group>
            </div>
            <div className="flex items-center gap-2.5 border-t border-brand-line px-4 py-3.5 text-[13px] text-brand-muted min-[900px]:absolute min-[900px]:inset-x-0 min-[900px]:bottom-0">
              <Check aria-hidden="true" className="size-4 text-brand-ok" />
              Ссылка скопирована
            </div>
          </div>
        </div>
        <p className="mt-3 text-sm text-brand-muted">
          Нажми на друга, чтобы дать ему управление или забрать.
        </p>

        <div className="mt-14 grid items-center gap-8 min-[900px]:grid-cols-[1fr_1.15fr] min-[900px]:gap-14">
          <div>
            <h3 className="mb-3 text-[26px] leading-tight font-extrabold tracking-[-0.03em]">
              Подойдёт любая игра на одном экране
            </h3>
            <p className="text-[17px] leading-[1.55] text-brand-muted">
              Для игры вы как будто сидите рядом на диване: экран один, игроков
              несколько. В Steam у таких игр есть метка{" "}
              <b className="font-semibold text-brand-text">
                «Общий/разделённый экран»
              </b>
              .
            </p>
          </div>
          <div className="grid grid-cols-3 gap-2.5 min-[560px]:grid-cols-6">
            {coopAppIds.map((id) => (
              <img
                key={id}
                src={coverUrl(id)}
                alt=""
                loading="lazy"
                decoding="async"
                className="aspect-[2/3] w-full rounded-lg bg-brand-card object-cover"
              />
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

function Group({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: React.ReactNode;
}) {
  return (
    <div>
      <h4 className="mb-1 px-2 text-[13px] font-semibold text-brand-muted">
        {title} ({count})
      </h4>
      {children}
    </div>
  );
}

function Avatar({ friend, online }: { friend: Friend; online: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex size-10 shrink-0 items-center justify-center rounded-md border-r-4 text-base font-extrabold text-[#12161f]",
        online ? "border-brand-ok" : "border-white/30",
      )}
      style={{ backgroundColor: friend.color }}
    >
      {friend.name[0]}
    </span>
  );
}

function Row({
  friend,
  playing,
  onClick,
}: {
  friend: Friend;
  playing: boolean;
  onClick: (name: string) => void;
}) {
  const Icon = !playing ? Eye : friend.keyboard ? Keyboard : Gamepad2;
  return (
    <button
      type="button"
      aria-pressed={playing}
      aria-label={`${friend.name}: ${playing ? "играет" : "смотрит"}`}
      onClick={() => onClick(friend.name)}
      className="flex w-full cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-white/7 focus-visible:outline-2 focus-visible:outline-brand-cyan"
    >
      <Avatar friend={friend} online={playing} />
      <span className="min-w-0 flex-1">
        <b className="block text-[15px] leading-tight">{friend.name}</b>
        <span
          className={cn(
            "text-[13px]",
            playing ? "text-brand-ok" : "text-brand-muted",
          )}
        >
          {playing ? friend.input : "Смотрит"}
        </span>
      </span>
      <Icon
        aria-hidden="true"
        className={cn("size-5", playing ? "text-brand-ok" : "text-brand-muted")}
      />
    </button>
  );
}

function CoopStage({ players }: { players: ReadonlyArray<Friend> }) {
  return (
    <div
      role="img"
      aria-label={`На одном экране играют: ${players.map((p) => p.name).join(", ")}`}
      className="relative h-[300px] overflow-hidden bg-[linear-gradient(#27306e,#6a5bb8_58%,#e59a8f)] min-[900px]:h-full"
    >
      <svg
        viewBox="0 0 1180 500"
        preserveAspectRatio="xMinYMax slice"
        aria-hidden="true"
        className="absolute inset-0 size-full"
      >
        <circle cx="250" cy="120" r="54" fill="#ffe3b0" />
        <path
          d="M0 330 150 210 270 300 420 170 590 320 760 220 930 330 1180 230V500H0Z"
          fill="#4c4796"
        />
        <path
          d="M0 400Q160 300 330 370T690 350T1180 380V500H0Z"
          fill="#353478"
        />
      </svg>
      <Ground className="inset-x-0 bottom-0 h-[21%]" />
      {/* На широком экране справа лежит список друзей: герои и платформы живут левее него. */}
      <div className="absolute inset-0 min-[900px]:right-[330px]">
        <Ground className="bottom-[34%] left-[25%] h-[9%] w-[20%] rounded-xl" />
        <Ground className="bottom-[47%] left-[68%] h-[9%] w-[20%] rounded-xl" />
        {[43, 48, 65].map((left, i) => (
          <i
            key={left}
            className="absolute size-3.5 rounded-full border-2 border-[#fff1b8] bg-[#ffc93d] min-[900px]:size-5"
            style={{ left: `${left}%`, bottom: `${[64, 32, 42][i]}%` }}
          />
        ))}
        {players.map((p, i) => (
          <div
            key={p.name}
            className="absolute flex animate-in flex-col items-center duration-300 fade-in-0 zoom-in-50 motion-reduce:animate-none"
            style={{ left: `${p.spot[0]}%`, bottom: `${p.spot[1]}%` }}
          >
            <span className="mb-5 rounded bg-black/55 min-[900px]:mb-6 px-1.5 py-0.5 text-[11px] font-bold text-white min-[900px]:text-[13px]">
              {p.name}
            </span>
            <Cube color={p.color} delay={i * -0.55} />
          </div>
        ))}
      </div>
    </div>
  );
}

function Ground({ className }: { className: string }) {
  return (
    <div
      className={cn(
        "absolute border-t-[7px] border-[#6fd08c] bg-[#2a2350]",
        className,
      )}
    />
  );
}

function Cube({ color, delay }: { color: string; delay: number }) {
  return (
    <span
      className="relative block size-9 rounded-[9px] shadow-[inset_0_-7px_0_rgba(0,0,0,0.2)] motion-safe:animate-[gc-hop_2.2s_ease-in-out_infinite] min-[900px]:size-14 min-[900px]:rounded-xl"
      style={{ backgroundColor: color, animationDelay: `${delay}s` }}
    >
      <i className="absolute top-[30%] left-[30%] h-[26%] w-[11%] rounded-full bg-[#12161f]" />
      <i className="absolute top-[30%] right-[18%] h-[26%] w-[11%] rounded-full bg-[#12161f]" />
    </span>
  );
}
