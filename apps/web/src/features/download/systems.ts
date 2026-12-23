import type { VisitorOs } from "./detectOs";

export type SystemInfo = {
  readonly name: string;
  /** Продолжение заголовка «GameCrate …». */
  readonly heading: string;
  readonly requirements: string;
  /** Приложения нет — играют в браузере. Манифест тут не решает: сборка Linux в нём есть, но игру
   * не показывает (в WebKitGTK нет WebRTC). */
  readonly browserOnly?: true;
  /** Что сделать после скачивания. */
  readonly steps: ReadonlyArray<string>;
};

const signIn = "Войди и выбирай игру";

export const systems: Record<VisitorOs, SystemInfo> = {
  windows: {
    name: "Windows",
    heading: "для Windows",
    requirements: "Windows 10 и новее",
    steps: [
      "Открой скачанный файл",
      "Windows переспросит: нажми «Подробнее», затем «Выполнить в любом случае»",
      signIn,
    ],
  },
  macos: {
    name: "macOS",
    heading: "для macOS",
    requirements: "macOS 11 и новее, Intel и Apple",
    steps: [
      "Открой файл и перетащи GameCrate в «Программы»",
      "Если macOS не откроет приложение: «Системные настройки», «Конфиденциальность и безопасность», «Всё равно открыть»",
      signIn,
    ],
  },
  android: {
    name: "Android",
    heading: "для Android",
    requirements: "Android 8 и новее",
    steps: [
      "Открой скачанный файл",
      "Разреши браузеру устанавливать приложения",
      signIn,
    ],
  },
  linux: {
    name: "Linux",
    heading: "для Linux",
    requirements: "Приложение ещё готовим",
    browserOnly: true,
    steps: [],
  },
  ios: {
    name: "iPhone и iPad",
    heading: "на\u00a0iPhone",
    requirements: "Открой в Safari и играй",
    browserOnly: true,
    steps: [],
  },
};

export const systemOrder: ReadonlyArray<VisitorOs> = [
  "windows",
  "macos",
  "android",
  "linux",
  "ios",
];
