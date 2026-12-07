// user_data облачного сервера Selectel (спека «Загрузка нового сервера»):
// cloud-init при первой загрузке запускает `install.sh` главного с
// одноразовым кодом подключения и плавающим IP сервера (`--public-ip` —
// проверка `api.ipify` из Selectel не работает). Образы и шаблон клиента
// Steam уже лежат в образе диска, так что `install.sh` их не качает. В
// user_data — только одноразовый код (Global Constraints), без секретов.

/** Строка в одинарных кавычках YAML: `'` удваивается. */
const yamlQuoted = (text: string): string => `'${text.replaceAll("'", "''")}'`;

/**
 * Плагин `docker compose`, если его нет: в GPU-образе Selectel стоят только
 * docker-ce и docker-ce-cli, а install.sh без плагина отказывается ставить
 * (проверено на сервере 2026-12-07). Пакет — из репозитория Docker, через
 * который в образе поставлен docker-ce. Образы, собранные после этого,
 * содержат плагин сами (deploy/selectel/build-image.sh), и команда ничего
 * не делает.
 */
const composePlugin =
  "docker compose version >/dev/null 2>&1 || { apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker-compose-plugin; }";

/**
 * `#cloud-config` с одной командой `runcmd`: поставить плагин compose, если
 * его нет, затем скачать и выполнить `<publicUrl>/agent/install.sh` с кодом
 * и `--public-ip`. Весь вывод — в `/var/log/cg-install.log` и на
 * последовательную консоль (`/dev/ttyS0`): входящий доступ к новому серверу
 * работает не всегда, а консоль читается через API Selectel
 * (`os-getConsoleOutput`). install.sh не печатает токены и пароли.
 * cloud-init выполняет `runcmd` от root, `sudo` не нужен.
 */
export const userData = (opts: {
  readonly publicUrl: string;
  readonly code: string;
  readonly publicIp: string;
}): string => {
  const install = `curl -fsSL ${opts.publicUrl}/agent/install.sh | bash -s -- ${opts.code} --public-ip ${opts.publicIp}`;
  return [
    "#cloud-config",
    "runcmd:",
    `  - ${yamlQuoted(`{ ${composePlugin}; ${install}; } 2>&1 | tee -a /var/log/cg-install.log > /dev/ttyS0`)}`,
    "",
  ].join("\n");
};
