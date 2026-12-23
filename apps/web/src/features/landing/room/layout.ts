// Обложки стоят на внутренней стороне цилиндра, зритель — внутри него.
import { heroAppIds } from "../data";
import { roomGames } from "./games";

export const COLUMNS = 16;
const ROWS = 3;
const STEP_DEG = 11.2;
const RADIUS = 1060;
const ROW_GAP = 286;
/** Игры с роликами — подряд в середине среднего ряда: их видно, куда бы ни повернулась комната. */
const FIRST_GAME_COLUMN = (COLUMNS - roomGames.length) / 2;

export type RoomCover = {
  column: number;
  row: number;
  appId: number;
  /** Индекс в `roomGames`; нет — обложка просто стоит на полке. */
  game?: number;
};

export const columnAngle = (column: number): number =>
  (column - (COLUMNS - 1) / 2) * STEP_DEG;

export const gameAngle = (game: number): number =>
  columnAngle(FIRST_GAME_COLUMN + game);

export const coverTransform = ({ column, row }: RoomCover): string =>
  `rotateY(${(-columnAngle(column)).toFixed(1)}deg) translateZ(${-RADIUS}px) translateY(${(row - 1) * ROW_GAP}px)`;

/** Свет расходится от телефона: чем дальше обложка от центра, тем позже она загорается. */
export const lightDelayMs = ({ column, row }: RoomCover): number =>
  Math.round(Math.abs(columnAngle(column)) * 9 + Math.abs(row - 1) * 140);

export const roomCovers: ReadonlyArray<RoomCover> = (() => {
  const playable = new Set(roomGames.map((g) => g.id));
  const shelf = heroAppIds.filter((id) => !playable.has(id));
  let next = 0;
  return Array.from({ length: COLUMNS * ROWS }, (_, i): RoomCover => {
    const column = Math.floor(i / ROWS);
    const row = i % ROWS;
    const game = column - FIRST_GAME_COLUMN;
    const playableGame = row === 1 ? roomGames[game] : undefined;
    return playableGame
      ? { column, row, appId: playableGame.id, game }
      : { column, row, appId: shelf[next++ % shelf.length] as number };
  });
})();
