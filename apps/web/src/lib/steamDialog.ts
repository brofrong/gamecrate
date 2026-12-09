// Подсказка на экране загрузки, когда Steam в сессии показывает модальное окно
// (`SessionView.steamDialog`, спека 2026-12-09-steam-dialogs): по заголовку окна —
// что игроку нажать в «Показать экран». Заголовки — те, что реально шлёт Steam;
// живое снятие задачи 7 (2026-12-09) новых заголовков не нашло — ключи ниже не менялись.
// Неизвестный заголовок — общая подсказка «откройте экран и ответьте».

/**
 * Steam переиспользует заголовок «Error - Steam» для многих разных ошибок
 * (не только «аккаунт уже играет на другом компьютере») — подсказка не
 * может утверждать, какая именно это ошибка (Review F4), и формулирует
 * условие через «если».
 */
const ACCOUNT_IN_USE_TITLE = "Error - Steam";

/** Заголовки конфликта облачных сохранений — любой с «sync»/«cloud» независимо от регистра. */
const CLOUD_SYNC_TITLE_RE = /sync|cloud/i;

const ACCOUNT_IN_USE_HINT =
  "Если Steam пишет, что аккаунт уже играет на другом компьютере, нажмите «Continue» — та игра закроется. Иначе прочитайте окно и ответьте на него.";

const CLOUD_SYNC_HINT =
  "Steam не успел синхронизировать сохранения. Если вы недавно играли на другом устройстве, подождите и повторите. Иначе нажмите «Play anyway».";

const GENERIC_HINT = "Steam что-то спрашивает — откройте экран и ответьте.";

/** Подсказка под «Показать экран» по заголовку окна Steam (`SessionView.steamDialog.title`). */
export function steamDialogHint(title: string): string {
  if (title === ACCOUNT_IN_USE_TITLE) return ACCOUNT_IN_USE_HINT;
  if (CLOUD_SYNC_TITLE_RE.test(title)) return CLOUD_SYNC_HINT;
  return GENERIC_HINT;
}
