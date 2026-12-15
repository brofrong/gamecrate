import { FEEDBACK_MAX_IMAGE_BYTES } from "@cg/rpc";

export const MAX_SIDE = 1600;

/** Попытки сжатия по порядку: сервер принимает только JPEG не больше `FEEDBACK_MAX_IMAGE_BYTES`. */
export const COMPRESS_STEPS: ReadonlyArray<{
  readonly maxSide: number;
  readonly quality: number;
}> = [
  { maxSide: MAX_SIDE, quality: 0.82 },
  { maxSide: MAX_SIDE, quality: 0.65 },
  { maxSide: 1280, quality: 0.6 },
  { maxSide: 960, quality: 0.55 },
  { maxSide: 720, quality: 0.5 },
];

/** Размер, вписанный в квадрат `maxSide`; меньшие картинки не увеличиваем. */
export function fitSize(
  width: number,
  height: number,
  maxSide: number,
): { width: number; height: number } {
  const scale = Math.min(1, maxSide / Math.max(width, height, 1));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** Base64 из `data:`-адреса без префикса — так его ждёт `FeedbackImageUpload`. */
export function stripDataUrl(dataUrl: string): string {
  const comma = dataUrl.indexOf(",");
  return comma === -1 ? dataUrl : dataUrl.slice(comma + 1);
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      typeof reader.result === "string"
        ? resolve(stripDataUrl(reader.result))
        : reject(new Error("FileReader не вернул строку"));
    reader.onerror = () => reject(reader.error ?? new Error("FileReader"));
    reader.readAsDataURL(blob);
  });
}

const loadImage = (file: Blob): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("картинка не читается"));
    };
    img.src = url;
  });

const toJpeg = (canvas: HTMLCanvasElement, quality: number): Promise<Blob> =>
  new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("toBlob"))),
      "image/jpeg",
      quality,
    ),
  );

export type CompressedImage = {
  readonly blob: Blob;
  readonly base64: string;
};

/**
 * Перекодирует любую картинку в JPEG: и PNG-скриншоты (часто по 3–5 МБ), и форматы, которые
 * сервер не принимает. Прозрачность заливаем тёмным — JPEG без альфы дал бы чёрный фон.
 */
export async function compressImage(file: Blob): Promise<CompressedImage> {
  const img = await loadImage(file);
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (ctx === null) throw new Error("canvas недоступен");
  for (const step of COMPRESS_STEPS) {
    const { width, height } = fitSize(
      img.naturalWidth,
      img.naturalHeight,
      step.maxSide,
    );
    canvas.width = width;
    canvas.height = height;
    ctx.fillStyle = "#0d0f14";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    const blob = await toJpeg(canvas, step.quality);
    if (blob.size <= FEEDBACK_MAX_IMAGE_BYTES) {
      return { blob, base64: await blobToBase64(blob) };
    }
  }
  throw new Error("картинка не сжимается до лимита");
}
