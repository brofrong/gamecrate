// Картинка «Мой декабрь» рисуется в браузере: CDN Steam и Epic отдают обложки с
// `Access-Control-Allow-Origin: *`. Без `crossOrigin` canvas стал бы «грязным» и не отдал PNG.
import { isEgsAppId, type TimeSummary } from "@cg/rpc";
import type { BrandPalette } from "@/shared/lib/brandColors";
import { formatMinutes } from "@/shared/lib/formatTime";
import { coverUrls, headerUrls, heroUrls } from "@/shared/lib/gameHero";

type Game = TimeSummary["byGame"][number];

export type ShareCard = {
  readonly brandName: string;
  /** «Мой декабрь». */
  readonly title: string;
  readonly totalMinutes: number;
  readonly activity: string;
  /** Рисуются первые три. */
  readonly games: ReadonlyArray<Game>;
  readonly site: string;
};

export const CARD_WIDTH = 1080;
export const CARD_HEIGHT = 1350;
const MARGIN = 72;
const ART_HEIGHT = 640;
const COVER_WIDTH = 288;
const COVER_HEIGHT = 432;
const COVER_TOP = 730;
const COVER_GAP = (CARD_WIDTH - 2 * MARGIN - 3 * COVER_WIDTH) / 2;

const loadImage = (src: string) =>
  new Promise<HTMLImageElement | null>((resolve) => {
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = src;
  });

const firstImage = async (sources: ReadonlyArray<string | null>) => {
  for (const src of sources) {
    if (src === null || src === "") continue;
    const image = await loadImage(src);
    if (image !== null) return image;
  }
  return null;
};

/** Как `object-fit: cover`. */
const drawCover = (
  context: CanvasRenderingContext2D,
  image: HTMLImageElement,
  x: number,
  y: number,
  width: number,
  height: number,
) => {
  const scale = Math.max(width / image.width, height / image.height);
  const sourceWidth = width / scale;
  const sourceHeight = height / scale;
  context.drawImage(
    image,
    (image.width - sourceWidth) / 2,
    (image.height - sourceHeight) / 2,
    sourceWidth,
    sourceHeight,
    x,
    y,
    width,
    height,
  );
};

const ellipsize = (
  context: CanvasRenderingContext2D,
  text: string,
  width: number,
) => {
  if (context.measureText(text).width <= width) return text;
  let cut = text;
  while (cut.length > 1 && context.measureText(`${cut}…`).width > width)
    cut = cut.slice(0, -1);
  return `${cut.trimEnd()}…`;
};

const draw = (
  context: CanvasRenderingContext2D,
  card: ShareCard,
  palette: BrandPalette,
  hero: HTMLImageElement | null,
  covers: ReadonlyArray<HTMLImageElement | null>,
) => {
  const font = (weight: number, size: number) => {
    context.font = `${weight} ${size}px "Inter Variable", system-ui, sans-serif`;
  };
  context.fillStyle = "#0d0f14";
  context.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
  if (hero !== null) drawCover(context, hero, 0, 0, CARD_WIDTH, ART_HEIGHT);
  const shade = context.createLinearGradient(0, 0, 0, ART_HEIGHT);
  shade.addColorStop(0, "rgba(13, 15, 20, 0.55)");
  shade.addColorStop(0.35, "rgba(13, 15, 20, 0.35)");
  shade.addColorStop(1, "rgb(13, 15, 20)");
  context.fillStyle = shade;
  context.fillRect(0, 0, CARD_WIDTH, ART_HEIGHT);

  context.textBaseline = "alphabetic";
  context.fillStyle = "#ffffff";
  font(800, 40);
  context.fillText(card.brandName, MARGIN, 108);

  font(700, 52);
  context.fillStyle = palette.accent;
  context.fillText(card.title, MARGIN, 440);
  context.fillStyle = "#ffffff";
  font(850, 148);
  context.fillText(formatMinutes(card.totalMinutes), MARGIN - 6, 578);
  context.fillStyle = "#cfd3e6";
  font(500, 38);
  context.fillText(card.activity, MARGIN, 650);

  card.games.slice(0, 3).forEach((game, index) => {
    const x = MARGIN + index * (COVER_WIDTH + COVER_GAP);
    context.save();
    context.beginPath();
    context.roundRect(x, COVER_TOP, COVER_WIDTH, COVER_HEIGHT, 24);
    context.clip();
    context.fillStyle = "#1a1d26";
    context.fillRect(x, COVER_TOP, COVER_WIDTH, COVER_HEIGHT);
    const cover = covers[index] ?? null;
    if (cover !== null)
      drawCover(context, cover, x, COVER_TOP, COVER_WIDTH, COVER_HEIGHT);
    context.restore();
    context.fillStyle = "#ffffff";
    font(700, 30);
    context.fillText(
      ellipsize(context, game.name, COVER_WIDTH),
      x,
      COVER_TOP + COVER_HEIGHT + 48,
    );
    context.fillStyle = "#aab0c6";
    font(500, 30);
    context.fillText(
      formatMinutes(game.minutes),
      x,
      COVER_TOP + COVER_HEIGHT + 90,
    );
  });

  context.fillStyle = "#8a90a8";
  font(500, 28);
  context.fillText(card.site, MARGIN, CARD_HEIGHT - 32);
};

/** `null` — браузер не дал canvas или не собрал PNG. */
export const renderShareCard = async (
  card: ShareCard,
  palette: BrandPalette,
): Promise<Blob | null> => {
  const canvas = document.createElement("canvas");
  canvas.width = CARD_WIDTH;
  canvas.height = CARD_HEIGHT;
  const context = canvas.getContext("2d");
  if (context === null) return null;
  const [top] = card.games;
  const [hero, ...covers] = await Promise.all([
    top === undefined
      ? null
      : firstImage([
          ...heroUrls(top.appId),
          ...headerUrls(top.appId),
          isEgsAppId(top.appId) ? top.coverUrl : null,
        ]),
    ...card.games
      .slice(0, 3)
      .map((game) =>
        firstImage([
          game.coverUrl,
          ...coverUrls(game.appId),
          ...headerUrls(game.appId),
        ]),
      ),
    // Шрифт мог ещё не понадобиться странице в этом начертании.
    document.fonts?.load('800 40px "Inter Variable"').then(
      () => null,
      () => null,
    ),
  ]);
  draw(context, card, palette, hero, covers);
  return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
};
