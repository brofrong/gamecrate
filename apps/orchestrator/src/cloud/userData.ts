// user_data облачного сервера Selectel (спека «Загрузка нового сервера»):
// cloud-init при первой загрузке запускает `install.sh` главного с
// одноразовым кодом подключения и плавающим IP сервера (`--public-ip` —
// проверка `api.ipify` из Selectel не работает). Образы и шаблон клиента
// Steam уже лежат в образе диска, так что `install.sh` их не качает. В
// user_data — только одноразовый код (Global Constraints), без секретов.

/** Строка в одинарных кавычках YAML: `'` удваивается. */
const yamlQuoted = (text: string): string => `'${text.replaceAll("'", "''")}'`;

/**
 * Пакет плагина compose из репозитория Docker (Ubuntu noble): путь в пуле и
 * SHA256 из `dists/noble/stable/binary-amd64/Packages`. Обновлять вместе:
 * взять строки `Filename` и `SHA256` пакета `docker-compose-plugin` оттуда.
 * Плагин — статический бинарник, годится и для других версий Ubuntu.
 */
const composeDeb = {
  path: "dists/noble/pool/stable/amd64/docker-compose-plugin_5.8.1-1~ubuntu.24.04~noble_amd64.deb",
  sha256: "9929835b00e60dadf2e8e7b843c2cd3fc3920cc3ea7148db4d1f15c9287eae10",
} as const;

/** Зеркала репозитория Docker по порядку: своё у Selectel (та же сеть), затем Яндекс. */
const dockerMirrors = [
  "https://mirror.selectel.ru/3rd-party/docker",
  "https://mirror.yandex.ru/mirrors/docker",
] as const;

/**
 * Плагин `docker compose`, если его нет: в GPU-образе Selectel стоят только
 * docker-ce и docker-ce-cli, а install.sh без плагина отказывается ставить.
 * download.docker.com и репозиторий NVIDIA из Selectel не открываются
 * (apt-get update падал по таймауту, сервер не поднимался — 2026-12-07),
 * поэтому apt не зовём: качаем .deb с зеркал (`dockerMirrors`), сверяем
 * SHA256 и достаём бинарник через `dpkg-deb --fsys-tarfile` — без `dpkg -i`,
 * который на свежей Ubuntu упирается в блокировку автообновлений. Не вышло
 * ни с одного зеркала — бинарник с главного (`GET /agent/docker-compose`,
 * его кладёт образ cg-app). Каталог `/usr/local/lib/docker/cli-plugins` —
 * стандартный для плагинов docker CLI. Образы с плагином команду пропускают.
 */
const composePlugin = (publicUrl: string): string => {
  const dir = "/usr/local/lib/docker/cli-plugins";
  const bin = `${dir}/docker-compose`;
  const deb = "/tmp/cg-docker-compose.deb";
  const urls = dockerMirrors
    .map((mirror) => `${mirror}/${composeDeb.path}`)
    .join(" ");
  const fromMirror = `curl -fsSL --retry 2 --connect-timeout 10 --max-time 300 "$u" -o ${deb} && echo "${composeDeb.sha256}  ${deb}" | sha256sum -c --status && dpkg-deb --fsys-tarfile ${deb} | tar -xO ./usr/libexec/docker/cli-plugins/docker-compose > ${bin}.new && chmod +x ${bin}.new && mv ${bin}.new ${bin} && break`;
  return [
    `docker compose version >/dev/null 2>&1 || { mkdir -p ${dir}`,
    `for u in ${urls}; do echo "cg: docker compose plugin from $u"; ${fromMirror}; done`,
    `rm -f ${deb} ${bin}.new`,
    `docker compose version >/dev/null 2>&1 || { echo "cg: docker compose plugin from ${publicUrl}"; curl -fsSL --retry 3 ${publicUrl}/agent/docker-compose -o ${bin} && chmod +x ${bin}; }`,
    "docker compose version; }",
  ].join("; ");
};

/**
 * Фильтр `sh` для лога установки: время UTC перед каждой строкой. В консоли сервера
 * меток времени нет (после старта cloud-init — только текст), а без них не понять, на
 * что уходят минуты подъёма (2026-12-07: гадали по логам главного). Последняя строка
 * без перевода строки тоже не теряется; `printf`, а не `echo`: `echo` в dash раскрыл бы `\\` в строках.
 */
export const stampLines = `while IFS= read -r l || [ -n "$l" ]; do printf '%s %s\\n' "$(date -u +%T)" "$l"; done`;

/**
 * `#cloud-config` с одной командой `runcmd`: поставить плагин compose, если
 * его нет (`composePlugin`), затем скачать и выполнить `<publicUrl>/agent/install.sh` с кодом
 * и `--public-ip`. Весь вывод, с временем UTC в начале строк (`stampLines`), — в
 * `/var/log/cg-install.log` и на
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
    `  - ${yamlQuoted(`{ ${composePlugin(opts.publicUrl)}; ${install}; } 2>&1 | ${stampLines} | tee -a /var/log/cg-install.log > /dev/ttyS0`)}`,
    "",
  ].join("\n");
};
