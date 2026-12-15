// Разбор XML-ответов S3 multipart. Ответы плоские и предсказуемые, поэтому хватает регулярных
// выражений: парсер XML ради пяти тегов не тянем.

/** Содержимое (сырое, без раскрытия сущностей) каждого элемента `<tag>` в порядке документа. */
export const xmlValues = (xml: string, tag: string): string[] =>
  Array.from(
    xml.matchAll(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "g")),
    (match) => match[1] ?? "",
  );

const entities: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

const unescapeXml = (text: string): string =>
  text.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (whole, name: string) => {
    if (name.startsWith("#x"))
      return String.fromCodePoint(Number.parseInt(name.slice(2), 16));
    if (name.startsWith("#"))
      return String.fromCodePoint(Number.parseInt(name.slice(1), 10));
    return entities[name] ?? whole;
  });

const escapeXml = (text: string): string =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** Текст первого `<tag>`; S3 экранирует кавычки ETag (`&quot;`) и `&` в ключах. */
const text = (xml: string, tag: string): string | undefined => {
  const [value] = xmlValues(xml, tag);
  return value === undefined ? undefined : unescapeXml(value);
};

/** `UploadId` ответа CreateMultipartUpload. */
export const parseCreateUpload = (xml: string): string | undefined =>
  text(xml, "UploadId");

export type S3Part = {
  readonly n: number;
  readonly size: number;
  readonly etag: string;
};

export const parseListParts = (
  xml: string,
): {
  readonly parts: ReadonlyArray<S3Part>;
  readonly isTruncated: boolean;
  readonly nextPartNumberMarker: string | undefined;
} => ({
  parts: xmlValues(xml, "Part").map((part) => ({
    n: Number(text(part, "PartNumber")),
    size: Number(text(part, "Size")),
    etag: text(part, "ETag") ?? "",
  })),
  isTruncated: text(xml, "IsTruncated") === "true",
  nextPartNumberMarker: text(xml, "NextPartNumberMarker"),
});

export type S3Upload = {
  readonly key: string;
  readonly uploadId: string;
  readonly initiated: Date;
};

export const parseListUploads = (
  xml: string,
): {
  readonly uploads: ReadonlyArray<S3Upload>;
  readonly isTruncated: boolean;
  readonly nextKeyMarker: string | undefined;
  readonly nextUploadIdMarker: string | undefined;
} => ({
  uploads: xmlValues(xml, "Upload").map((upload) => ({
    key: text(upload, "Key") ?? "",
    uploadId: text(upload, "UploadId") ?? "",
    initiated: new Date(text(upload, "Initiated") ?? Number.NaN),
  })),
  isTruncated: text(xml, "IsTruncated") === "true",
  nextKeyMarker: text(xml, "NextKeyMarker"),
  nextUploadIdMarker: text(xml, "NextUploadIdMarker"),
});

/** Тело CompleteMultipartUpload: S3 отвергает части не по возрастанию номера. */
export const completeBody = (
  parts: ReadonlyArray<{ readonly n: number; readonly etag: string }>,
): string =>
  `<CompleteMultipartUpload xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${[
    ...parts,
  ]
    .sort((a, b) => a.n - b.n)
    .map(
      (part) =>
        `<Part><PartNumber>${part.n}</PartNumber><ETag>${escapeXml(part.etag)}</ETag></Part>`,
    )
    .join("")}</CompleteMultipartUpload>`;

/** Код ошибки из `<Error><Code>…</Code></Error>`; `undefined`, если это не ошибка. */
export const s3ErrorCode = (xml: string): string | undefined => {
  const [error] = xmlValues(xml, "Error");
  return error === undefined ? undefined : (text(error, "Code") ?? "");
};
