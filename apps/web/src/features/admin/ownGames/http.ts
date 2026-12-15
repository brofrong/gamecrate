// Картинки и части архива идут сырым PUT мимо RPC: RPC — WebSocket, мегабайты в одном
// сообщении api держал бы в памяти целиком.

/** Ответ 4xx, кроме 408/429: повтор не поможет (нет прав, загрузка закрыта, не тот размер). */
export class RequestRejected extends Error {
  constructor(readonly status: number) {
    super(`api ответил ${status}`);
  }
}

const check = (response: Response) => {
  if (response.ok) return;
  const { status } = response;
  if (status >= 400 && status < 500 && status !== 408 && status !== 429)
    throw new RequestRejected(status);
  throw new Error(`api ответил ${status}`);
};

/** Картинка карточки в S3; ответ — имя файла для `OwnGameImages`. */
export const uploadImage = async (
  appId: number,
  jpeg: Blob,
): Promise<string> => {
  const response = await fetch(`/api/admin/own-games/${appId}/images`, {
    method: "PUT",
    headers: { "content-type": "image/jpeg" },
    body: jpeg,
  });
  check(response);
  const { file } = (await response.json()) as { file: string };
  return file;
};

export const putPart = async ({
  versionId,
  n,
  body,
  sha256,
  signal,
}: {
  versionId: string;
  n: number;
  body: Blob;
  sha256: string;
  signal?: AbortSignal | undefined;
}): Promise<void> => {
  const response = await fetch(
    `/api/admin/own-games/uploads/${versionId}/parts/${n}`,
    {
      method: "PUT",
      headers: { "x-cg-part-sha256": sha256 },
      body,
      signal: signal ?? null,
    },
  );
  check(response);
};
