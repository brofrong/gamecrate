#!/usr/bin/env bash
#   curl -fsSL https://<домен>/agent/install.sh | sudo bash -s -- <код> [--public-ip <ip>] \
#     [--data-dir <путь>] [--sessions-subnet <a.b.c.0/24>] [--shared-library <адрес NFS>] [--dry-run]
# Оркестратор отдаёт скрипт, подставив заглушки ниже; копия из репозитория не запускается.
# Все проверки — до обмена кода: код одноразовый, неудачная проверка не должна его тратить.
# Повторный запуск с новым кодом переустанавливает сервер: старый токен перестаёт действовать.
# Для тестов: CG_SYSFS вместо /sys, CG_INSTALL_ROOT — префикс к /opt, /srv, /usr/lib, /var/run,
# /etc/fstab, /sbin
# (в .env пишутся пути без него), CG_CONNECT_TIMEOUT; docker и прочие утилиты подменяются через PATH.
set -euo pipefail

ORCHESTRATOR_PUBLIC_URL="__ORCHESTRATOR_PUBLIC_URL__"
CG_VERSION="__CG_VERSION__"
CG_DRIVERS="__CG_DRIVERS__"
CG_REGISTRY="registry.imtechnologies.ru/gamecrate/imt-cloud-gaming"

# Всё внутри main, вызов в последней строке: при `curl … | bash` скрипт читается из stdin
# кусками — оборванная загрузка выполнилась бы наполовину, а команда, читающая stdin, съела бы
# остаток скрипта.
main() {

SYSFS="${CG_SYSFS:-/sys}"
ROOT="${CG_INSTALL_ROOT:-/}"
ROOT="${ROOT%/}"
OPT=/opt/cloud-gaming
UDP_PORT_BASE=59000
SHARED_MNT=/srv/cg/shared-library
SHARED_MOUNT_OPTIONS=nfsvers=4.2,hard,noatime,_netdev

fail() {
  echo "ОШИБКА: $*" >&2
  exit 1
}

usage() {
  cat >&2 <<'USAGE'
Использование: install.sh <код подключения> [--public-ip <ip>] [--data-dir <путь>]
  [--sessions-subnet <a.b.c.0/24>] [--shared-library <адрес NFS>] [--dry-run]
USAGE
}

code=""
public_ip=""
data_dir=/srv/cloud-gaming
sessions_subnet=172.31.240.0/24
shared_given=0
shared_export=""
dry_run=0
while [ $# -gt 0 ]; do
  case "$1" in
  --public-ip | --data-dir | --sessions-subnet | --shared-library)
    [ $# -ge 2 ] || {
      usage
      fail "у $1 нет значения"
    }
    case "$1" in
    --public-ip) public_ip="$2" ;;
    --data-dir) data_dir="$2" ;;
    --shared-library)
      shared_given=1
      shared_export="$2"
      ;;
    *) sessions_subnet="$2" ;;
    esac
    shift 2
    ;;
  --dry-run)
    dry_run=1
    shift
    ;;
  -*)
    usage
    fail "неизвестный флаг: $1"
    ;;
  *)
    [ -z "${code}" ] || {
      usage
      fail "лишний аргумент: $1"
    }
    code="$1"
    shift
    ;;
  esac
done

case "${ORCHESTRATOR_PUBLIC_URL}" in
__*) fail "это копия из репозитория — скачайте скрипт с главного: curl -fsSL https://<домен>/agent/install.sh" ;;
esac
ORCHESTRATOR_PUBLIC_URL="${ORCHESTRATOR_PUBLIC_URL%/}"
[ -n "${code}" ] || {
  usage
  fail "нет кода подключения (его показывает админка: «Серверы» → «Добавить сервер»)"
}
[[ "${code}" =~ ^[A-Za-z0-9_-]+$ ]] || fail "код подключения — только буквы и цифры, проверьте команду"
[[ "${data_dir}" =~ ^/[^,:[:space:]]*$ ]] || fail "--data-dir: нужен абсолютный путь без пробелов, «,» и «:»"
data_dir="${data_dir%/}"
# ip-range сессий — верхняя половина /24 (.128/25), cg-agent — .2 вне его.
[[ "${sessions_subnet}" =~ ^([0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3})\.0/24$ ]] ||
  fail "--sessions-subnet: нужна подсеть вида a.b.c.0/24, например 172.31.240.0/24"
sessions_ip_range="${BASH_REMATCH[1]}.128/25"
agent_ip="${BASH_REMATCH[1]}.2"
# Та же форма, что NFS_EXPORT_RE в packages/rpc/src/cloud.ts: адрес уходит в /etc/fstab и mount.
if [ "${shared_given}" = 1 ] &&
  ! [[ "${shared_export}" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}:/[A-Za-z0-9_./-]+$ ]]; then
  fail "--shared-library: нужен адрес экспорта NFS вида 10.77.0.5:/shares/share-…, а не «${shared_export}»"
fi
if [ "${CG_VERSION}" = dev ] || ! [[ "${CG_VERSION}" =~ ^[A-Za-z0-9._-]+$ ]]; then
  fail "главный сервер запущен не из релиза (CG_VERSION=${CG_VERSION}) — образов для него в реестре нет"
fi

is_ipv4() {
  local re='^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$' o
  [[ "$1" =~ ${re} ]] || return 1
  for o in "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}" "${BASH_REMATCH[3]}" "${BASH_REMATCH[4]}"; do
    [ "${o}" -le 255 ] || return 1
  done
}

# 1. Проверки: ничего не меняют.
if [ "${dry_run}" = 0 ] && [ "$(id -u)" != 0 ]; then
  fail "запускать от root: curl -fsSL ${ORCHESTRATOR_PUBLIC_URL}/agent/install.sh | sudo bash -s -- <код>"
fi
command -v docker >/dev/null 2>&1 ||
  fail "нет Docker — установите Docker Engine (https://docs.docker.com/engine/install/)"
docker compose version >/dev/null 2>&1 ||
  fail "нет плагина docker compose — установите docker-compose-plugin"
command -v nvidia-smi >/dev/null 2>&1 || fail "нет nvidia-smi — установите драйвер NVIDIA"
gpus="$(nvidia-smi --query-gpu=driver_version --format=csv,noheader 2>/dev/null)" ||
  fail "nvidia-smi не отвечает — драйвер NVIDIA не загружен (перезагрузка после установки?)"
driver=""
slots=0
while IFS= read -r line; do
  line="${line//[[:space:]]/}"
  [ -n "${line}" ] || continue
  [ -z "${driver}" ] && driver="${line}"
  [ "${line}" = "${driver}" ] || fail "у GPU разные версии драйвера (${driver} и ${line})"
  slots=$((slots + 1))
done <<<"${gpus}"
[ "${slots}" -gt 0 ] || fail "nvidia-smi не видит ни одной GPU"
[[ "${driver}" =~ ^[0-9]+(\.[0-9]+)+$ ]] || fail "не похоже на версию драйвера NVIDIA: ${driver}"
case "$(docker info --format '{{json .Runtimes}}' 2>/dev/null)" in
*'"nvidia"'*) ;;
*) fail "в Docker нет runtime nvidia — установите NVIDIA Container Toolkit и выполните: nvidia-ctk runtime configure --runtime=docker && systemctl restart docker" ;;
esac
modeset_file="${SYSFS}/module/nvidia_drm/parameters/modeset"
modeset="$(cat "${modeset_file}" 2>/dev/null || true)"
[ "${modeset}" = Y ] ||
  fail "нужен nvidia-drm modeset=1 (сейчас: ${modeset:-модуль nvidia_drm не загружен}) — echo 'options nvidia-drm modeset=1' > /etc/modprobe.d/nvidia-drm.conf, update-initramfs -u, перезагрузка"
supported=0
for d in ${CG_DRIVERS}; do
  [ "${d}" = "${driver}" ] && supported=1
done
[ "${supported}" = 1 ] ||
  fail "драйвер NVIDIA ${driver} не поддерживается релизом ${CG_VERSION} (образы сессии есть для: ${CG_DRIVERS:-ни одного}) — поставьте драйвер из этого списка"
gbm=""
for candidate in \
  "/usr/lib/x86_64-linux-gnu/nvidia/current/libnvidia-allocator.so.${driver}" \
  "/usr/lib/x86_64-linux-gnu/libnvidia-allocator.so.${driver}"; do
  if [ -f "${ROOT}${candidate}" ]; then
    gbm="${candidate}"
    break
  fi
done
[ -n "${gbm}" ] || fail "не найден libnvidia-allocator.so.${driver} (GBM-бэкенд NVIDIA) ни в /usr/lib/x86_64-linux-gnu/nvidia/current/, ни в /usr/lib/x86_64-linux-gnu/"
docker_gid="$(stat -c %g "${ROOT}/var/run/docker.sock" 2>/dev/null)" ||
  fail "не удалось узнать группу /var/run/docker.sock"
[[ "${docker_gid}" =~ ^[0-9]+$ ]] || fail "странная группа /var/run/docker.sock: ${docker_gid}"
if [ -z "${public_ip}" ]; then
  public_ip="$(curl -fsS --max-time 10 https://api.ipify.org 2>/dev/null)" ||
    fail "не удалось узнать публичный IP (api.ipify.org) — укажите его: --public-ip <ip>"
fi
is_ipv4 "${public_ip}" || fail "публичный IP не похож на IPv4: ${public_ip}"
is_ipv4 "${agent_ip}" || fail "--sessions-subnet: не похоже на IPv4-подсеть: ${sessions_subnet}"
# Существующая cg-sessions годится только с той же подсетью и ip-range: на них завязаны адрес
# cg-agent и правила изоляции.
network_exists=0
if docker network inspect cg-sessions >/dev/null 2>&1; then
  network_exists=1
  current="$(docker network inspect cg-sessions -f '{{range .IPAM.Config}}{{.Subnet}} {{.IPRange}};{{end}}')"
  if [ "${current}" != "${sessions_subnet} ${sessions_ip_range};" ]; then
    fail "сеть cg-sessions уже есть, но с другой подсетью (${current:-без заданной подсети}), а нужна ${sessions_subnet} с ip-range ${sessions_ip_range}. Пересоздайте её, пока нет сессий и установок: docker ps -a --filter label=cg.session --filter label=cg.install (пусто), docker stop cg-agent, docker network rm cg-sessions — и запустите установку снова (или укажите --sessions-subnet с подсетью этой сети)"
  fi
fi

session_image="${CG_REGISTRY}/cg-session:${driver}-${CG_VERSION}"
app_image="${CG_REGISTRY}/cg-app:${CG_VERSION}"
scratch_dir=/srv/cloud-gaming-scratch
steam_parent=/srv/cloud-gaming-steam
steam_client="${steam_parent}/client"
last_port=$((UDP_PORT_BASE + slots - 1))
if [ "${slots}" = 1 ]; then ports="${UDP_PORT_BASE}"; else ports="${UDP_PORT_BASE}-${last_port}"; fi
# STEAM_CLIENT_DIR не создаём: его создаёт сборка шаблона.
dirs=("${data_dir}" "${data_dir}/library" "${data_dir}/library/steamapps"
  "${data_dir}/install-scratch" "${data_dir}/games" "${scratch_dir}" "${steam_parent}")
shared_fstab="${shared_export} ${SHARED_MNT} nfs ${SHARED_MOUNT_OPTIONS} 0 0"
shared_plan=""
if [ -n "${shared_export}" ]; then
  shared_plan="
     общая библиотека: ${shared_export} → ${SHARED_MNT} (nfs-common, если нет mount.nfs;
     /etc/fstab: ${shared_fstab}; mount; в .env SHARED_LIBRARY_DIR=${SHARED_MNT})"
fi

if [ "${dry_run}" = 1 ]; then
  cat <<PLAN
Проверки пройдены. План установки (--dry-run: код не тратится, ничего не меняется):
  главный сервер: ${ORCHESTRATOR_PUBLIC_URL}
  версия релиза:  ${CG_VERSION} (${app_image})
  драйвер NVIDIA: ${driver}, GPU: ${slots} → SLOTS=${slots}
  образ сессии:   ${session_image}
  GBM:            ${gbm}
  DOCKER_GID:     ${docker_gid}
  публичный IP:   ${public_ip}, UDP ${ports}
  cg-sessions:    ${sessions_subnet}, ip-range ${sessions_ip_range}, cg-agent ${agent_ip}
  1. POST ${ORCHESTRATOR_PUBLIC_URL}/agent/enroll: код → WORKER_ID=<выдаст главный>,
     WORKER_TOKEN=<выдаст главный>; docker login реестра (учётные данные выдаст главный)
  2. docker pull ${session_image}
  3. каталоги (владелец 1000): ${dirs[*]}${shared_plan}
  4. сеть cg-sessions; ${OPT}/.env (600), compose.yaml, session-isolation.sh, build-steam-client.sh
  5. session-isolation.sh apply-local --agent-ip ${agent_ip}; docker compose pull && up -d (cg-agent)
  6. шаблон клиента Steam в ${steam_client}, если его нет
PLAN
  exit 0
fi

# 2. Обмен кода, реестр, образы.
echo "==> обмен кода подключения (${ORCHESTRATOR_PUBLIC_URL})"
# Код через stdin, не в аргументах curl; токен — только в переменную.
response="$(printf '{"code":"%s"}' "${code}" |
  curl -sS --max-time 30 -X POST -H 'content-type: application/json' --data-binary @- \
    -w '\n%{http_code}' "${ORCHESTRATOR_PUBLIC_URL}/agent/enroll")" ||
  fail "главный сервер ${ORCHESTRATOR_PUBLIC_URL} не отвечает"
status="${response##*$'\n'}"
body="${response%$'\n'*}"
case "${status}" in
200) ;;
403) fail "Код подключения недействителен, уже использован или истёк — создайте новый в админке (карточка сервера → «Перевыпустить код»)" ;;
*) fail "главный сервер ответил ${status} на обмен кода" ;;
esac

# Без jq (на сервере его может не быть): ответ — JSON без пробелов с уникальными ключами,
# значения с экранированием не принимаются.
json_str() {
  local v
  v="$(printf '%s' "${body}" | sed -n "s/.*\"$1\":\"\\([^\"\\\\]*\\)\".*/\\1/p")"
  printf '%s' "${v}"
}
worker_id="$(json_str workerId)"
worker_token="$(json_str token)"
orchestrator_url="$(json_str orchestratorUrl)"
[[ "${worker_id}" =~ ^[A-Za-z0-9._-]+$ ]] || fail "главный не выдал workerId"
[[ "${worker_token}" =~ ^cgw_[A-Za-z0-9_-]{43}$ ]] || fail "главный выдал токен не того формата"
[[ "${orchestrator_url}" =~ ^wss?://[^[:space:]]+$ ]] || fail "главный не выдал адрес WebSocket оркестратора"
case "${body}" in
*'"registry":null'*)
  echo "    реестр главным не задан — образы скачиваются без логина"
  ;;
*)
  registry_server="$(json_str server)"
  registry_user="$(json_str username)"
  registry_password="$(json_str password)"
  [ -n "${registry_server}" ] && [ -n "${registry_user}" ] && [ -n "${registry_password}" ] ||
    fail "главный выдал неполные учётные данные реестра"
  echo "==> docker login ${registry_server}"
  printf '%s' "${registry_password}" |
    docker login --username "${registry_user}" --password-stdin "${registry_server}" >/dev/null ||
    fail "docker login ${registry_server} не прошёл"
  unset registry_password
  ;;
esac

echo "==> образы релиза ${CG_VERSION}"
for image in "${app_image}" "${session_image}"; do
  docker manifest inspect "${image}" >/dev/null 2>&1 ||
    fail "в реестре нет ${image} — релиз ${CG_VERSION} собран не для драйвера ${driver}? Код уже использован: создайте новый в админке после исправления"
done
# Агент создаёт контейнеры сессий только из локального образа — сам он его не скачивает.
echo "==> docker pull ${session_image} (несколько ГБ)"
docker pull "${session_image}" </dev/null || fail "не удалось скачать ${session_image}"
# Свежий nvidia-container-toolkit сам кладёт libnvidia-allocator и gbm/nvidia-drm_gbm.so — наши
# bind поверх них валят его хук («failed to create symlink: device or resource busy»). Тогда
# GBM_ALLOCATOR_PATH пустой; старому toolkit (Debian, 550) наши монтирования нужны.
if docker run --rm --runtime nvidia --gpus all --network none --entrypoint test "${session_image}" \
  -e /usr/lib/x86_64-linux-gnu/gbm/nvidia-drm_gbm.so </dev/null >/dev/null 2>&1; then
  echo "==> GBM-бэкенд NVIDIA подкладывает nvidia-container-toolkit — без своих монтирований"
  gbm=""
fi

# 3. Каталоги, сеть, .env и файлы с главного.
echo "==> каталоги (владелец uid 1000)"
for d in "${dirs[@]}"; do
  mkdir -p "${ROOT}${d}"
  chown 1000:1000 "${ROOT}${d}"
  echo "    ${d}"
done

# Сбой монтирования установку не прерывает: агент не найдёт маркер хранилища и сам сообщит
# главному «недоступна». Точка монтирования остаётся от root — без NFS агент (uid 1000) не
# запишет игры на локальный диск вместо хранилища.
if [ -n "${shared_export}" ]; then
  echo "==> общая библиотека ${shared_export} → ${SHARED_MNT}"
  if [ ! -x "${ROOT}/sbin/mount.nfs" ] && [ ! -x "${ROOT}/usr/sbin/mount.nfs" ]; then
    echo "    nfs-common"
    # update может висеть на недоступных репозиториях (timeout 180 s), install может ждать на
    # dpkg-lock (задаём -o DPkg::Lock::Timeout=60 s). Оба только предупреждают при сбое; stderr
    # apt на облачном сервере cloud-init пишет в /var/log/cg-install.log и консоль.
    DEBIAN_FRONTEND=noninteractive timeout 180 apt-get update -qq </dev/null || true
    DEBIAN_FRONTEND=noninteractive timeout 300 apt-get install -y -qq -o DPkg::Lock::Timeout=60 nfs-common </dev/null ||
      echo "ПРЕДУПРЕЖДЕНИЕ: nfs-common не установлен — общая библиотека не смонтируется (см. /var/log/cg-install.log)" >&2
  fi
  mkdir -p "${ROOT}${SHARED_MNT}"
  # Строка точки монтирования заменяется, а не дописывается: повторный запуск не плодит дублей.
  fstab="${ROOT}/etc/fstab"
  {
    [ ! -f "${fstab}" ] || awk -v mnt="${SHARED_MNT}" '$2 != mnt' "${fstab}"
    printf '%s\n' "${shared_fstab}"
  } >"${fstab}.cg-new"
  chmod 644 "${fstab}.cg-new"
  mv -f "${fstab}.cg-new" "${fstab}"
  if mountpoint -q "${SHARED_MNT}" 2>/dev/null; then
    echo "    уже смонтирована"
  elif ! mount "${SHARED_MNT}" </dev/null; then
    echo "ПРЕДУПРЕЖДЕНИЕ: ${shared_export} не смонтирован в ${SHARED_MNT} — сервер не возьмёт игры из общей библиотеки (в админке «Общая библиотека недоступна»). Проверить: mount ${SHARED_MNT}; правило доступа хранилища в Selectel" >&2
  fi
fi

if [ "${network_exists}" = 0 ]; then
  echo "==> сеть cg-sessions (${sessions_subnet}, ip-range ${sessions_ip_range})"
  docker network create --subnet "${sessions_subnet}" --ip-range "${sessions_ip_range}" \
    cg-sessions >/dev/null ||
    fail "не удалось создать сеть cg-sessions ${sessions_subnet} — подсеть занята другой сетью Docker или сетью хоста? Код уже использован: создайте новый в админке и запустите установку с --sessions-subnet <свободная a.b.c.0/24>"
fi

echo "==> ${OPT}"
mkdir -p "${ROOT}${OPT}"
chmod 700 "${ROOT}${OPT}"
umask 077
env_tmp="${ROOT}${OPT}/.env.new"
cat >"${env_tmp}" <<ENV
# Игровой сервер ${worker_id}: записал deploy/worker/install.sh $(date -u +%Y-%m-%dT%H:%MZ).
# Переменные deploy/compose.worker.yaml; WORKER_TOKEN — секрет (права 600), не выводить.
CG_REGISTRY=${CG_REGISTRY}
CG_VERSION=${CG_VERSION}
ORCHESTRATOR_URL=${orchestrator_url}
WORKER_ID=${worker_id}
WORKER_TOKEN=${worker_token}
WORKER_PUBLIC_IP=${public_ip}
SLOTS=${slots}
UDP_PORT_BASE=${UDP_PORT_BASE}
SESSION_IMAGE=${session_image}
GBM_ALLOCATOR_PATH=${gbm}
DOCKER_GID=${docker_gid}
ROLES=worker,gamestore
CG_DATA_DIR=${data_dir}
SCRATCH_DIR=${scratch_dir}
STEAM_CLIENT_DIR=${steam_client}
STEAM_CLIENT_PARENT=${steam_parent}
MIN_FREE_GB=20
CG_SESSIONS_SUBNET=${sessions_subnet}
CG_SESSIONS_IP_RANGE=${sessions_ip_range}
CG_AGENT_IP=${agent_ip}
ENV
[ -z "${shared_export}" ] || echo "SHARED_LIBRARY_DIR=${SHARED_MNT}" >>"${env_tmp}"
unset worker_token
chmod 600 "${env_tmp}"
chown root:root "${env_tmp}"
mv -f "${env_tmp}" "${ROOT}${OPT}/.env"
umask 022

download() {
  curl -fsSL --max-time 60 -o "${ROOT}${OPT}/$2" "${ORCHESTRATOR_PUBLIC_URL}/agent/$1" ||
    fail "не удалось скачать ${ORCHESTRATOR_PUBLIC_URL}/agent/$1"
}
download compose.worker.yaml compose.yaml
download session-isolation.sh session-isolation.sh
download build-steam-client.sh build-steam-client.sh
chmod 755 "${ROOT}${OPT}/session-isolation.sh" "${ROOT}${OPT}/build-steam-client.sh"

# 4. Изоляция и агент.
compose() {
  docker compose -f "${ROOT}${OPT}/compose.yaml" --env-file "${ROOT}${OPT}/.env" "$@"
}
# Изоляция — до старта агента, чтобы сессий без правил не было ни секунды; при сбое
# останавливаем и агент прежней установки.
echo "==> изоляция контейнеров сессий"
if ! bash "${ROOT}${OPT}/session-isolation.sh" apply-local --agent-ip "${agent_ip}" </dev/null; then
  compose stop </dev/null >/dev/null 2>&1 || true
  fail "правила изоляции сессий не применились или не сохранились — агент не запущен, чтобы сервер не брал игроков без изоляции. Исправьте и запустите: ${OPT}/session-isolation.sh apply-local --agent-ip ${agent_ip} && docker compose -f ${OPT}/compose.yaml --env-file ${OPT}/.env up -d"
fi

echo "==> cg-agent ${CG_VERSION}"
compose pull </dev/null
compose up -d </dev/null

# 5. Шаблон клиента Steam: сбой сборки установку не отменяет.
if [ -x "${ROOT}${steam_client}/ubuntu12_32/steam" ]; then
  echo "==> шаблон клиента Steam уже есть (${steam_client})"
else
  echo "==> шаблон клиента Steam (~2,5 ГБ, 10–30 минут; пока его нет, сервер не берёт сессии)"
  bash "${ROOT}${OPT}/build-steam-client.sh" --env-file "${ROOT}${OPT}/.env" </dev/null ||
    echo "ПРЕДУПРЕЖДЕНИЕ: шаблон клиента Steam не собран — повторить: sudo ${OPT}/build-steam-client.sh" >&2
fi

# 6. Подключился ли агент: «Connected to orchestrator» значит, что оркестратор принял токен.
# Лог сначала в переменную: `docker logs | grep -q` под pipefail даёт 141 (SIGPIPE) — ложное «не
# подключился». --since StartedAt: build-steam-client.sh перезапускает агент, и «Connected»
# прошлого запуска не должен засчитаться.
connected=0
deadline=$((SECONDS + ${CG_CONNECT_TIMEOUT:-60}))
while :; do
  started="$(docker inspect -f '{{.State.StartedAt}}' cg-agent 2>/dev/null </dev/null || true)"
  agent_log="$(docker logs ${started:+--since "${started}"} cg-agent 2>&1 </dev/null || true)"
  if [ "$(docker inspect -f '{{.State.Running}}' cg-agent 2>/dev/null)" = true ] &&
    [[ "${agent_log}" == *"Connected to orchestrator"* ]]; then
    connected=1
    break
  fi
  [ "${SECONDS}" -lt "${deadline}" ] || break
  sleep 2
done

echo
if [ "${connected}" = 1 ]; then
  echo "Сервер ${worker_id} подключён. Откройте UDP ${ports} в файрволе провайдера."
else
  echo "ПРЕДУПРЕЖДЕНИЕ: cg-agent не подключился к главному за ${CG_CONNECT_TIMEOUT:-60} с." >&2
  echo "Лог: docker logs --tail 50 cg-agent (ошибка конфига, токена или сети до ${ORCHESTRATOR_PUBLIC_URL})." >&2
  echo "Когда подключится — сервер появится в админке. Откройте UDP ${ports} в файрволе провайдера." >&2
fi

}

main "$@"
