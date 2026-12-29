// Игры, которым для запуска нужны особые условия. Каждая проверена на живом сервере.

/**
 * Linux-версия заброшена и на современной системе не работает, поэтому ставится версия для
 * Windows через Proton.
 */
const WINDOWS_VERSION_ONLY: ReadonlySet<number> = new Set([
  8930, // Civilization V: падает сразу после старта
  203160, // Tomb Raider: не находит свои библиотеки
  250900, // The Binding of Isaac: Rebirth: падает сразу после старта
  362890, // Black Mesa: навсегда остаётся на экране загрузки
]);

export const wantsWindowsVersion = (appId: number) =>
  WINDOWS_VERSION_ONLY.has(appId);

const GAME_ENV: Readonly<Record<number, Readonly<Record<string, string>>>> = {
  // Cyberpunk 2077: компилятор шейдеров NVIDIA 595.91 падает на шейдерах с этим расширением.
  1091500: { VKD3D_DISABLE_EXTENSIONS: "VK_EXT_descriptor_heap" },
};

export const gameEnv = (appId: number): Readonly<Record<string, string>> =>
  GAME_ENV[appId] ?? {};
