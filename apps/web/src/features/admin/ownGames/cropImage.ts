/** Область исходника `srcW×srcH` с пропорцией `dstW:dstH`, по центру и как можно больше. */
export const centerCrop = (
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
): { sx: number; sy: number; sw: number; sh: number } => {
  const ratio = dstW / dstH;
  if (srcW / srcH > ratio) {
    const sw = srcH * ratio;
    return { sx: (srcW - sw) / 2, sy: 0, sw, sh: srcH };
  }
  const sh = srcW / ratio;
  return { sx: 0, sy: (srcH - sh) / 2, sw: srcW, sh };
};

/**
 * Обрезка по центру до пропорции `[w, h]` и JPEG. Только уменьшает: маленькая картинка
 * остаётся своего размера, растянутая выглядела бы мылом.
 */
export const cropToJpeg = async (
  file: Blob,
  [w, h]: readonly [number, number],
): Promise<Blob> => {
  const bitmap = await createImageBitmap(file);
  try {
    const { sx, sy, sw, sh } = centerCrop(bitmap.width, bitmap.height, w, h);
    const scale = Math.min(1, sw / w);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const context = canvas.getContext("2d");
    if (context === null) throw new Error("canvas 2d недоступен");
    context.drawImage(
      bitmap,
      sx,
      sy,
      sw,
      sh,
      0,
      0,
      canvas.width,
      canvas.height,
    );
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (blob) =>
          blob === null
            ? reject(new Error("не удалось сжать JPEG"))
            : resolve(blob),
        "image/jpeg",
        0.88,
      ),
    );
  } finally {
    bitmap.close();
  }
};
