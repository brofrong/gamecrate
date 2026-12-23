import type { AchievementId, AchievementRarity } from "@cg/rpc";
import {
  CloudUpload,
  Gamepad2,
  Gift,
  Hourglass,
  LibraryBig,
  type LucideIcon,
  MapPin,
  MonitorCheck,
  MonitorSmartphone,
  Users,
  Zap,
} from "lucide-react";

/**
 * Приложения. `ready: false` — на лендинге «скоро»: Android-версии ещё нет, а у Linux-сборки
 * WebKitGTK собран без WebRTC и не показывает игру.
 */
export const apps: ReadonlyArray<{ name: string; ready: boolean }> = [
  { name: "Windows", ready: true },
  { name: "macOS", ready: true },
  { name: "Linux", ready: false },
  { name: "Android", ready: false },
];

/** «Windows и macOS», «Windows, macOS и Linux». */
export const readyApps = apps
  .filter((app) => app.ready)
  .map((app) => app.name)
  .join(", ")
  .replace(/, ([^,]+)$/, " и $1");

export const platforms = ["В браузере", `Приложение для ${readyApps}`];
/** Приложение — только GameCrate, у партнёра его нет. */
export const partnerPlatforms = ["В браузере", "С компьютера и телефона"];

/** Обложки стены в hero (популярные игры; CDN Steam отдаёт их без ошибок ORB). */
export const heroAppIds: ReadonlyArray<number> = [
  1091500, 1245620, 1145350, 1086940, 413150, 367520, 1030300, 570, 730, 105600,
  427520, 374320, 620, 292030, 504230, 220, 646570, 294100, 632470, 753640,
  526870, 892970, 548430, 2379780, 271590, 1174180, 814380, 1172470, 1623730,
  553850, 1966720, 2358720, 2246340, 2767030, 3164500, 1771300, 2001120,
  1903340, 3017860, 3241660,
];

export const coverUrl = (appId: number) =>
  `https://cdn.cloudflare.steamstatic.com/steam/apps/${appId}/library_600x900.jpg`;
export const headerUrl = (appId: number) =>
  `https://cdn.cloudflare.steamstatic.com/steam/apps/${appId}/header.jpg`;

/** Шесть честных плюсов под кнопкой «Играть». */
export const perks: ReadonlyArray<{
  icon: LucideIcon;
  title: string;
  text: string;
}> = [
  {
    icon: MonitorCheck,
    title: "До 1440p · 60 FPS",
    text: "Картинка как на мощном ПК",
  },
  { icon: Zap, title: "Ничего не качаешь", text: "Игра ставится в облаке" },
  {
    icon: CloudUpload,
    title: "Сейвы на месте",
    text: "Лежат в твоём Steam Cloud",
  },
  {
    icon: LibraryBig,
    title: "Твои игры",
    text: "Библиотека Steam и Epic",
  },
  { icon: Gamepad2, title: "Чем привык", text: "Геймпад или клава с мышью" },
  {
    icon: Users,
    title: "Друзья по ссылке",
    text: "Играйте на одном экране",
  },
];

/** «В любой подписке» у партнёра (билайн): только то, что сервис уже даёт, без железа и FPS. */
export const partnerPerks: ReadonlyArray<{
  icon: LucideIcon;
  title: string;
  text: string;
}> = [
  {
    icon: LibraryBig,
    title: "Вся библиотека Steam",
    text: "Твои игры, а не чужой каталог",
  },
  { icon: Zap, title: "Без скачивания", text: "Игра ставится в облаке" },
  {
    icon: CloudUpload,
    title: "Сейвы в Steam Cloud",
    text: "Прогресс остаётся в твоём аккаунте",
  },
  {
    icon: MonitorSmartphone,
    title: "С любого экрана",
    text: "Браузер, ПК и телефон",
  },
  { icon: Gamepad2, title: "Любой ввод", text: "Геймпад, клава и мышь" },
  {
    icon: Gift,
    title: "Игры без Steam",
    text: "Бесплатные сборки, Steam-аккаунт не нужен",
  },
  {
    icon: Hourglass,
    title: "Сессия ждёт",
    text: "Оборвалась связь, игра подождёт",
  },
  { icon: MapPin, title: "Серверы в России", text: "Короткий путь до игры" },
];

export const techNotes: ReadonlyArray<{ title: string; text: string }> = [
  {
    title: "Облако на игру",
    text: "Игра работает в отдельном облаке, со своим Steam и своей долей видеокарты. Вышел, и облако исчезло.",
  },
  {
    title: "Видео вместо игры",
    text: "К тебе летит только видео, а всю тяжёлую работу делает сервер. Поэтому хватит и простого ноутбука.",
  },
  {
    title: "Серверы рядом",
    text: "Дата-центр в России, поэтому нажатия доходят быстро. Задержку видно прямо в игре.",
  },
];

export const steps: ReadonlyArray<{ title: string; text: string }> = [
  {
    title: "Привяжи Steam",
    text: "Один раз отсканируй QR в приложении Steam. Пароль нам не нужен.",
  },
  {
    title: "Выбери игру",
    text: "Вся твоя библиотека. На каждой игре видно, запустится ли она.",
  },
  {
    title: "Нажми Играть",
    text: "Облако запускает игру и показывает её тебе. Дальше всё как на своём ПК.",
  },
];

/** Пока true — над тарифами плашка «цены и цифры — предварительные». */
export const PLANS_ARE_PLACEHOLDERS = true;

export type Plan = {
  name: string;
  who: string;
  hours: number;
  priceRub: number;
  perHourRub: number;
  features: ReadonlyArray<{
    text: string;
    included: boolean;
    gpu?: string;
    strong?: boolean;
  }>;
  popular?: boolean;
};

/** Одна и та же во всех тарифах: такая стоит на наших серверах. */
const GPU = "RTX A5000";

/** Три тарифа по часам игры (цифры — заглушки до решения владельца). */
export const plans: ReadonlyArray<Plan> = [
  {
    name: "Старт",
    who: "Попробовать и поиграть по вечерам",
    hours: 10,
    priceRub: 490,
    perHourRub: 49,
    features: [
      { text: "1080p · 60 FPS", included: true },
      { text: "Общая очередь на сервер", included: true },
      { text: "Видеокарта", included: true, gpu: GPU },
      { text: "Без очереди", included: false },
      { text: "120 FPS", included: false },
    ],
  },
  {
    name: "Про",
    who: "Для тех, кто играет каждый день",
    hours: 40,
    priceRub: 1490,
    perHourRub: 37,
    popular: true,
    features: [
      { text: "1440p · 60 FPS", included: true },
      {
        text: "Без очереди, сервер всегда есть",
        included: true,
        strong: true,
      },
      { text: "Видеокарта", included: true, gpu: GPU },
      { text: "Сессия до 8 часов", included: true },
      { text: "120 FPS", included: false },
    ],
  },
  {
    name: "Ультра",
    who: "Максимум, без компромиссов",
    hours: 120,
    priceRub: 3490,
    perHourRub: 29,
    features: [
      { text: "1440p · 120 FPS", included: true, strong: true },
      { text: "Без очереди + приоритет", included: true },
      { text: "Видеокарта", included: true, gpu: GPU },
      { text: "Сессия без лимита", included: true },
      { text: "Ранний доступ к новым фичам", included: true },
    ],
  },
];

/** Настоящие ачивки раздела; названия — как в `catalog/` у api. `day` — только в этот день. */
export const achievements: ReadonlyArray<{
  id: AchievementId;
  rarity: AchievementRarity;
  title: string;
  text: string;
  day?: string;
}> = [
  {
    id: "first-launch",
    rarity: "common",
    title: "Первый запуск",
    text: "Запусти первую игру в облаке",
  },
  {
    id: "marathon",
    rarity: "rare",
    title: "Марафонец",
    text: "Играй 5 часов подряд, не выходя",
  },
  {
    id: "night-shift",
    rarity: "common",
    title: "Ночная смена",
    text: "Играй после трёх ночи",
  },
  {
    id: "phoenix",
    rarity: "rare",
    title: "Феникс",
    text: "Вернись в игру после обрыва связи",
  },
  {
    id: "collector",
    rarity: "rare",
    title: "Коллекционер",
    text: "Запусти 25 разных игр",
  },
  {
    id: "h100",
    rarity: "epic",
    title: "Сотня",
    text: "Наиграй 100 часов",
  },
  {
    id: "true-love",
    rarity: "rare",
    title: "Настоящая любовь",
    text: "Проведи этот день с нами",
    day: "14 февраля",
  },
  {
    id: "gagarin",
    rarity: "rare",
    title: "Поехали!",
    text: "Сыграй в День космонавтики",
    day: "12 апреля",
  },
];

/** `app` дописывается только там, где есть приложение. */
export const faq: ReadonlyArray<{ q: string; a: string; app?: string }> = [
  {
    q: "А лагать не будет?",
    a: "На хорошем интернете задержку почти не чувствуешь: серверы в России, путь короткий. А если что-то тормозит, прямо в игре видно, в чём дело: в сети, в компьютере или в сервере.",
  },
  {
    q: "Какие игры пойдут?",
    a: "Почти всё из Steam и твои игры из Epic Games. В библиотеке на каждой игре видно, запустится ли она. Онлайн-игры с жёстким античитом могут не пойти.",
  },
  {
    q: "Можно играть с другом?",
    a: "Да. Скинь ему ссылку, он откроет её в браузере без регистрации. Вместе можно играть во всё, где есть режим на одном экране.",
  },
  {
    q: "Сейвы пропадут?",
    a: "Нет, они в Steam Cloud, как обычно. Начал с ноутбука, продолжил с телефона.",
  },
  {
    q: "Надо что-то ставить?",
    a: "Нет, игра открывается прямо в браузере.",
    app: `А если удобнее отдельным окном, есть приложение для ${readyApps}.`,
  },
  {
    q: "А если интернет оборвётся?",
    a: "Игра подождёт тебя несколько минут. Вернулся и продолжил с того же места.",
  },
];

/** Обложки игр, у которых в Steam есть метка «Общий/разделённый экран». */
export const coopAppIds: ReadonlyArray<number> = [
  728880, 268910, 1361510, 413150, 204360, 620,
];
