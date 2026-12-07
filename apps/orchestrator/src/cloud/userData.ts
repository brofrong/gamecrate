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
 * docker-ce и docker-ce-cli, а install.sh без плагина отказывается ставить.
 * Ставим бинарник с главного (`GET /agent/docker-compose`, как install.sh):
 * download.docker.com и репозиторий NVIDIA из Selectel не открываются
 * (apt-get update падал по таймауту, сервер не поднимался — 2026-12-07).
 * `/usr/local/lib/docker/cli-plugins` — один из стандартных каталогов
 * плагинов docker CLI. Образы, собранные с плагином, команду пропускают.
 */
const composePlugin = (publicUrl: string): string => {
  const dir = "/usr/local/lib/docker/cli-plugins";
  return `docker compose version >/dev/null 2>&1 || { mkdir -p ${dir} && curl -fsSL --retry 3 ${publicUrl}/agent/docker-compose -o ${dir}/docker-compose && chmod +x ${dir}/docker-compose; }`;
};

/**
 * `#cloud-config` с одной командой `runcmd`: поставить плагин compose с
 * главного, если его нет, затем скачать и выполнить `<publicUrl>/agent/install.sh` с кодом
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
    `  - ${yamlQuoted(`{ ${composePlugin(opts.publicUrl)}; ${install}; } 2>&1 | tee -a /var/log/cg-install.log > /dev/ttyS0`)}`,
    "",
  ].join("\n");
};
