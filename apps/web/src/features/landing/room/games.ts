// Игры, которые можно запустить в «Комнате»: у каждой свой ролик — нарезка из трейлера Steam без
// звука, 1080p (~5 МБ) и 720p для узких экранов (~1,8 МБ).
import avatarPoster from "@/assets/landing/games/avatar.jpg";
import avatarHd from "@/assets/landing/games/avatar.mp4";
import avatar from "@/assets/landing/games/avatar-sm.mp4";
import cyberpunkPoster from "@/assets/landing/games/cyberpunk.jpg";
import cyberpunkHd from "@/assets/landing/games/cyberpunk.mp4";
import cyberpunk from "@/assets/landing/games/cyberpunk-sm.mp4";
import forzaPoster from "@/assets/landing/games/forza.jpg";
import forzaHd from "@/assets/landing/games/forza.mp4";
import forzaCover from "@/assets/landing/games/forza-cover.jpg";
import forza from "@/assets/landing/games/forza-sm.mp4";
import horizonPoster from "@/assets/landing/games/horizon.jpg";
import horizonHd from "@/assets/landing/games/horizon.mp4";
import horizon from "@/assets/landing/games/horizon-sm.mp4";
import shadowsPoster from "@/assets/landing/games/shadows.jpg";
import shadowsHd from "@/assets/landing/games/shadows.mp4";
import shadows from "@/assets/landing/games/shadows-sm.mp4";
import wukongPoster from "@/assets/landing/games/wukong.jpg";
import wukongHd from "@/assets/landing/games/wukong.mp4";
import wukong from "@/assets/landing/games/wukong-sm.mp4";
import { coverUrl } from "../data";

export type RoomGame = {
  id: number;
  name: string;
  cover: string;
  poster: string;
  video: string;
  videoHd: string;
};

/** Порядок — как стоят в среднем ряду комнаты слева направо. */
export const roomGames: ReadonlyArray<RoomGame> = [
  {
    id: 2358720,
    name: "Black Myth: Wukong",
    cover: coverUrl(2358720),
    poster: wukongPoster,
    video: wukong,
    videoHd: wukongHd,
  },
  {
    id: 2840770,
    name: "Avatar: Frontiers of Pandora",
    cover: coverUrl(2840770),
    poster: avatarPoster,
    video: avatar,
    videoHd: avatarHd,
  },
  {
    id: 1091500,
    name: "Cyberpunk 2077",
    cover: coverUrl(1091500),
    poster: cyberpunkPoster,
    video: cyberpunk,
    videoHd: cyberpunkHd,
  },
  {
    id: 2420110,
    name: "Horizon Forbidden West",
    cover: coverUrl(2420110),
    poster: horizonPoster,
    video: horizon,
    videoHd: horizonHd,
  },
  {
    id: 2483190,
    name: "Forza Horizon 6",
    // Обложки этой игры нет по обычному адресу CDN, а адрес с хешем меняется.
    cover: forzaCover,
    poster: forzaPoster,
    video: forza,
    videoHd: forzaHd,
  },
  {
    id: 3159330,
    name: "Assassin’s Creed Shadows",
    cover: coverUrl(3159330),
    poster: shadowsPoster,
    video: shadows,
    videoHd: shadowsHd,
  },
];

/** В каком порядке комната запускает игры сама (индексы `roomGames`). */
export const AUTOPLAY_ORDER: ReadonlyArray<number> = [3, 2, 4, 1, 0, 5];

/** Игры с роликами в заданном порядке; неизвестный id — ошибка сборки страницы, а не пустое место. */
export const gamesById = (
  ids: ReadonlyArray<number>,
): ReadonlyArray<RoomGame> =>
  ids.map((id) => {
    const game = roomGames.find((g) => g.id === id);
    if (game === undefined) throw new Error(`нет ролика игры ${id}`);
    return game;
  });
