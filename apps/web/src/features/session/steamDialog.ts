// Заголовки — те, что реально шлёт Steam (проверено живым снятием). Неизвестный заголовок —
// общая подсказка.

/**
 * Steam ставит этот заголовок многим ошибкам, не только «аккаунт играет на другом компьютере»,
 * поэтому подсказка формулирует условие через «если».
 */
const ACCOUNT_IN_USE_TITLE = "Error - Steam";

const CLOUD_SYNC_TITLE_RE = /sync|cloud/i;

const ACCOUNT_IN_USE_HINT =
  "Если Steam пишет, что аккаунт уже играет на другом компьютере, нажмите «Continue» — та игра закроется. Иначе прочитайте окно и ответьте на него.";

const CLOUD_SYNC_HINT =
  "Steam не успел синхронизировать сохранения. Если вы недавно играли на другом устройстве, подождите и повторите. Иначе нажмите «Play anyway».";

/** Такого заголовка у Steam нет: его даёт `cg-session-stage` по журналу клиента. */
const LAUNCH_TIP_TITLE = "Подсказка Steam перед игрой";

const LAUNCH_TIP_HINT =
  "Steam показывает подсказку, обычно о геймпаде. Откройте экран и нажимайте кнопку внизу окна («Next», «OK»), пока игра не запустится.";

const GENERIC_HINT = "Steam что-то спрашивает — откройте экран и ответьте.";

export function steamDialogHint(title: string): string {
  if (title === ACCOUNT_IN_USE_TITLE) return ACCOUNT_IN_USE_HINT;
  if (title === LAUNCH_TIP_TITLE) return LAUNCH_TIP_HINT;
  if (CLOUD_SYNC_TITLE_RE.test(title)) return CLOUD_SYNC_HINT;
  return GENERIC_HINT;
}
