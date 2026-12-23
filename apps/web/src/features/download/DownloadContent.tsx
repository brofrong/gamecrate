// Одна кнопка под систему посетителя, ниже — все версии. Приложение пока без подписи
// разработчика, поэтому шаги после скачивания говорят, что нажать, когда система переспросит.
import { Link } from "@tanstack/react-router";
import QRCode from "qrcode";
import { useEffect, useState } from "react";
import { cn } from "@/shared/lib/utils";
import {
  type AppOs,
  type DesktopDownload,
  formatSize,
  type Release,
} from "./desktopRelease";
import type { VisitorOs } from "./detectOs";
import { DeviceFrame } from "./DeviceFrame";
import { OsIcon } from "./OsIcon";
import { type SystemInfo, systemOrder, systems } from "./systems";

export type DownloadState =
  | { kind: "loading" }
  | { kind: "missing" }
  | { kind: "ready"; release: Release };

/** Что скачали и какой кнопкой: шаги показываем рядом с ней. */
type Started = { readonly os: VisitorOs; readonly from: "hero" | "list" };

const fileOf = (state: DownloadState, os: VisitorOs) =>
  state.kind !== "ready" || os === "ios" || systems[os].browserOnly
    ? undefined
    : state.release.downloads[os satisfies AppOs];

export function DownloadContent({
  state,
  os,
}: {
  state: DownloadState;
  os: VisitorOs | null;
}) {
  const [started, setStarted] = useState<Started | null>(null);
  return (
    <>
      <section className="grid gap-11 pt-5 pb-16 min-[860px]:min-h-[560px] min-[860px]:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] min-[860px]:pb-20">
        <Hero
          state={state}
          os={os}
          started={started?.from === "hero"}
          onStart={(name) => setStarted({ os: name, from: "hero" })}
        />
        <div className="min-w-0 min-[860px]:-mr-[90px] min-[860px]:pt-4">
          <DeviceFrame os={os} />
        </div>
      </section>
      <section className="pb-24">
        <h2 className="mb-5 text-[clamp(30px,4vw,46px)] leading-tight font-extrabold tracking-[-0.04em]">
          Все версии
        </h2>
        <ul className="border-b border-white/10">
          {systemOrder.map((name) => (
            <Row
              key={name}
              state={state}
              os={name}
              visitor={os}
              started={started?.from === "list" && started.os === name}
              onStart={() => setStarted({ os: name, from: "list" })}
            />
          ))}
        </ul>
      </section>
    </>
  );
}

const bigButton =
  "inline-flex h-[68px] items-center justify-center gap-3.5 rounded-[18px] bg-white px-8 text-[21px] font-extrabold tracking-[-0.02em] text-[#0a0d1c] transition-transform hover:-translate-y-0.5 active:translate-y-0 max-[560px]:w-full";

function Hero({
  state,
  os,
  started,
  onStart,
}: {
  state: DownloadState;
  os: VisitorOs | null;
  started: boolean;
  onStart: (os: VisitorOs) => void;
}) {
  const system = os === null ? null : systems[os];
  const file = os === null ? undefined : fileOf(state, os);
  const canDownload = system !== null && !system.browserOnly;
  const waiting = canDownload && state.kind === "loading";
  return (
    // Прижат к верху, а не по центру: появившиеся шаги не сдвигают кнопку под курсором.
    <div className="min-[860px]:pt-16">
      <h1 className="text-[clamp(42px,5.5vw,70px)] leading-[0.96] font-extrabold tracking-[-0.05em] whitespace-nowrap">
        {system === null ? "Приложение" : "GameCrate"}
        <br />
        {system === null ? "GameCrate" : system.heading}
      </h1>
      <p className="mt-6 mb-7 max-w-[27em] text-[19px] leading-[1.45] font-medium text-[#c9cdea]">
        {lead(system, state, file)}
      </p>
      {os !== null && file !== undefined ? (
        <a
          href={file.url}
          download
          aria-label={`Скачать для ${systems[os].name}`}
          onClick={() => onStart(os)}
          className={bigButton}
        >
          <OsIcon os={os} />
          {started ? "Скачивается" : "Скачать"}
        </a>
      ) : waiting ? (
        <span aria-hidden="true" className={cn(bigButton, "opacity-40")}>
          <OsIcon os={os as VisitorOs} />
          Скачать
        </span>
      ) : (
        <Link to="/app" className={bigButton}>
          Играть в браузере
        </Link>
      )}
      {canDownload && (
        <p className="mt-4 text-[15px] text-brand-muted">
          {system.requirements}
          {state.kind === "ready" &&
            file !== undefined &&
            ` · версия ${state.release.version}`}
        </p>
      )}
      {started && system !== null && (
        <Steps system={system} className="mt-6 text-base" />
      )}
    </div>
  );
}

const lead = (
  system: SystemInfo | null,
  state: DownloadState,
  file: DesktopDownload | undefined,
): string => {
  if (system === null) return "Выбери свою систему в списке ниже.";
  if (system === systems.ios)
    return "Ставить ничего не нужно: игра идёт прямо в Safari.";
  if (system.browserOnly)
    return "Приложение ещё готовим. В браузере игры работают уже сейчас.";
  if (state.kind !== "loading" && file === undefined)
    return "Приложение скоро появится. В браузере игры работают уже сейчас.";
  return file?.size === undefined
    ? "Игры на сотни гигабайт остаются в облаке."
    : `Приложение весит ${formatSize(file.size)}. Игры на сотни гигабайт остаются в облаке.`;
};

function Steps({
  system,
  className,
}: {
  system: SystemInfo;
  className?: string;
}) {
  return (
    <ol
      role="status"
      aria-label={`Как установить на ${system.name}`}
      className={cn(
        "grid max-w-[30em] animate-in gap-3 duration-300 fade-in slide-in-from-top-2 motion-reduce:animate-none",
        className,
      )}
    >
      {system.steps.map((step, i) => (
        <li key={step} className="flex gap-3.5">
          <b className="w-[1ch] flex-none font-extrabold text-brand-accent">
            {i + 1}
          </b>
          {step}
        </li>
      ))}
    </ol>
  );
}

const smallButton =
  "inline-flex h-11 flex-none items-center gap-2.5 rounded-[13px] px-3.5 text-sm font-bold transition-colors sm:h-12 sm:px-5 sm:text-[15px]";

function Row({
  state,
  os,
  visitor,
  started,
  onStart,
}: {
  state: DownloadState;
  os: VisitorOs;
  visitor: VisitorOs | null;
  started: boolean;
  onStart: () => void;
}) {
  const system = systems[os];
  const file = fileOf(state, os);
  const onComputer = visitor !== "android" && visitor !== "ios";
  return (
    <li className="border-t border-white/10 py-4">
      <div className="flex min-h-[56px] items-center gap-3 sm:min-h-[72px] sm:gap-5">
        <OsIcon os={os} className="size-[26px] sm:size-8" />
        <div className="min-w-0 flex-1">
          <h3 className="text-[21px] leading-[1.1] font-extrabold tracking-[-0.04em] sm:text-[clamp(26px,3vw,34px)]">
            {system.name}
          </h3>
          <p className="mt-1.5 text-[13px] text-brand-muted sm:text-[15px]">
            {system.requirements}
            {os === visitor && (
              <span className="text-brand-accent"> · твоя система</span>
            )}
          </p>
        </div>
        {os === "android" && file !== undefined && onComputer && <PhoneQr />}
        {system.browserOnly ? (
          <Link
            to="/app"
            aria-label={`Играть в браузере, ${system.name}`}
            className={cn(
              smallButton,
              "ring-1 ring-white/12 ring-inset hover:bg-white/8",
            )}
          >
            <span className="sm:hidden">В браузере</span>
            <span className="max-sm:hidden">Играть в браузере</span>
          </Link>
        ) : file !== undefined ? (
          <a
            href={file.url}
            download
            aria-label={`Скачать файл для ${system.name}`}
            onClick={onStart}
            className={cn(
              smallButton,
              "bg-white/10 hover:bg-white hover:text-[#0a0d1c]",
            )}
          >
            Скачать
            {file.size !== undefined && (
              <span className="font-medium opacity-65 max-sm:hidden">
                {formatSize(file.size)}
              </span>
            )}
          </a>
        ) : (
          state.kind !== "loading" && (
            <span className="text-sm font-semibold text-brand-warn">Скоро</span>
          )
        )}
      </div>
      {started && (
        <Steps
          system={system}
          className="pt-3 pb-2 text-[15px] sm:pl-[52px] sm:text-base"
        />
      )}
    </li>
  );
}

/** Ведёт на эту же страницу: APK нужен на телефоне, а не на компьютере. */
function PhoneQr() {
  const [svg, setSvg] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void QRCode.toString(`${window.location.origin}/download`, {
      type: "svg",
      margin: 2,
    }).then((markup) => {
      if (active) setSvg(markup);
    });
    return () => {
      active = false;
    };
  }, []);
  if (svg === null) return null;
  return (
    <div className="hidden items-center gap-3.5 min-[860px]:flex">
      <div
        role="img"
        aria-label="QR-код страницы загрузки"
        className="size-[84px] overflow-hidden rounded-[10px] bg-white [&>svg]:size-full"
        dangerouslySetInnerHTML={{ __html: svg }}
      />
      <span className="text-sm leading-[1.3] text-brand-muted">
        Наведи камеру
        <br />
        телефона
      </span>
    </div>
  );
}
