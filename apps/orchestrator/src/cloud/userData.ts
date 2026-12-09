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
 * Хосты сетевой пробы (`netProbe`): хранилища Steam Cloud, куда на Selectel
 * не уходили сохранения (2026-12-08: `cloudSynced: false`, таймауты в логах
 * Steam), CDN Steam («No Connection» там же), API Steam и, для сравнения,
 * зеркало самого Selectel.
 */
export const steamProbeHosts = [
  "steamcloud-finland.storage.googleapis.com",
  "steamcloud-eu-fra.storage.googleapis.com",
  "steamcloudsweden.blob.core.windows.net",
  "steamcloudams2.blob.core.windows.net",
  "cache1-sto2.steamcontent.com",
  "cdn.steamusercontent.com",
  "api.steampowered.com",
  "mirror.selectel.ru",
] as const;

/**
 * Сетевая проба после install.sh: MTU интерфейсов (кроме lo и veth) и HTTPS
 * к `steamProbeHosts` (код ответа, время DNS/TCP/TLS, код выхода curl) — с
 * хоста и из контейнера образа сессии в сети `cg-sessions`, где работает
 * Steam. Так видно, чья беда: сети Selectel (с хоста тоже не идёт) или сети
 * сессий (MTU моста, правила изоляции). Строки `cg-net …` уходят в консоль и
 * в логи загрузки в админке. Из `.env` берётся только `SESSION_IMAGE`.
 * Не мешает установке: идёт последней, каждый запрос — не дольше 15 с.
 *
 * Последняя строка — маркер `cg-net done` (Task 2 плана «Окна Steam при
 * запуске»): проба выполняется уже после того, как агент подключился и
 * сервер стал `ready`, так что её строки не попадают в захват консоли при
 * переходе `booting → ready` — `CloudScaler` дочитывает консоль и после
 * `ready` (не чаще раза в 30 с, не дольше 10 мин), и маркер — единственный
 * способ понять, что проба закончилась и дальше можно не опрашивать
 * (`captureBootConsole`, `bootConsole.ts`).
 */
export const netProbe = (envFile = "/opt/cloud-gaming/.env"): string => {
  const hosts = steamProbeHosts.join(" ");
  const loop = `for h in "$@"; do r=$(curl -s -o /dev/null -m 15 -w "%{http_code} dns=%{time_namelookup} tcp=%{time_connect} tls=%{time_appconnect} total=%{time_total}" "https://$h/"); echo "cg-net $0 $h $r exit=$?"; done`;
  return [
    `echo "cg-net mtu $(ip -o link | awk '$2 !~ /^(lo|veth)/ { sub(/:$/, "", $2); printf "%s%s=%s", sep, $2, $5; sep=" " }')"`,
    `cg_probe='${loop}'`,
    `sh -c "$cg_probe" host ${hosts}`,
    `cg_img=$(sed -n 's/^SESSION_IMAGE=//p' ${envFile} 2>/dev/null)`,
    `if [ -n "$cg_img" ] && docker network inspect cg-sessions >/dev/null 2>&1; then docker run --rm --network cg-sessions --entrypoint sh "$cg_img" -c "$cg_probe" session ${hosts}; else echo "cg-net session skipped"; fi`,
    `echo "cg-net done"`,
  ].join("; ");
};

/**
 * `#cloud-config` с одной командой `runcmd`: поставить плагин compose, если
 * его нет (`composePlugin`), затем скачать и выполнить `<publicUrl>/agent/install.sh` с кодом
 * и `--public-ip`, затем сетевая проба (`netProbe`). Весь вывод, с временем UTC в начале строк (`stampLines`), — в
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
    `  - ${yamlQuoted(`{ ${composePlugin(opts.publicUrl)}; ${install}; ${netProbe()}; } 2>&1 | ${stampLines} | tee -a /var/log/cg-install.log > /dev/ttyS0`)}`,
    "",
  ].join("\n");
};
