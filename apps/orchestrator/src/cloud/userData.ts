// user_data облачного сервера Selectel (спека «Загрузка нового сервера»):
// cloud-init при первой загрузке запускает `install.sh` главного с
// одноразовым кодом подключения и плавающим IP сервера (`--public-ip` —
// проверка `api.ipify` из Selectel не работает). Образы и шаблон клиента
// Steam уже лежат в образе диска, так что `install.sh` их не качает. В
// user_data — только одноразовый код (Global Constraints), без секретов.

/** Строка в одинарных кавычках YAML: `'` удваивается. */
const yamlQuoted = (text: string): string => `'${text.replaceAll("'", "''")}'`;

/**
 * `#cloud-config` с одной командой `runcmd`: скачать и выполнить
 * `<publicUrl>/agent/install.sh` с кодом и `--public-ip`, весь вывод — в
 * `/var/log/cg-install.log` (разбор сбоя загрузки по ssh). cloud-init
 * выполняет `runcmd` от root, `sudo` не нужен.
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
    `  - ${yamlQuoted(`${install} >> /var/log/cg-install.log 2>&1`)}`,
    "",
  ].join("\n");
};
