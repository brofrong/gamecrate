#!/usr/bin/env bash
# Сборка шаблона клиента Steam — lower overlay `~/.local/share/Steam` всех сессий и установщиков.
#   build-steam-client.sh [--env-file <путь>] [--default <КЛЮЧ>=<значение>]...
# На игровом сервере: sudo /opt/cloud-gaming/build-steam-client.sh (.env — /opt/cloud-gaming/.env).
# Отказ при живых сессиях, установках или другой сборке: менять lower под живым overlay нельзя.
# Контейнер — тот же, что у сессий (GPU, shm, /dev/input, GBM), Steam сам качает и распаковывает
# клиент. Нужны два цикла входа: после первого steamrt64/appcache распакованы не до конца, и
# каждая сессия докачивала ~480 МБ.
# Из .env читаются только несекретные STEAM_CLIENT_DIR, SESSION_IMAGE и GBM_ALLOCATOR_PATH.
set -euo pipefail

env_file=/opt/cloud-gaming/.env
default_client=/srv/cloud-gaming-steam/client
default_image=""
default_gbm=""
while [ $# -gt 0 ]; do
  case "$1" in
  --env-file)
    env_file="${2:?у --env-file нет значения}"
    shift 2
    ;;
  --default)
    case "${2:-}" in
    STEAM_CLIENT_DIR=*) default_client="${2#*=}" ;;
    SESSION_IMAGE=*) default_image="${2#*=}" ;;
    GBM_ALLOCATOR_PATH=*) default_gbm="${2#*=}" ;;
    *)
      echo "ОШИБКА: --default ${2:-} — можно STEAM_CLIENT_DIR, SESSION_IMAGE или GBM_ALLOCATOR_PATH" >&2
      exit 2
      ;;
    esac
    shift 2
    ;;
  *)
    echo "ОШИБКА: неизвестный аргумент: $1" >&2
    echo "Использование: build-steam-client.sh [--env-file <путь>] [--default <КЛЮЧ>=<значение>]..." >&2
    exit 2
    ;;
  esac
done

envval() {
  local v=""
  [ -f "${env_file}" ] && v="$(sed -n "s/^$1=//p" "${env_file}" | tail -n 1)"
  printf '%s' "${v:-$2}"
}

target="$(envval STEAM_CLIENT_DIR "${default_client}")"
parent="$(dirname "${target}")"
image="$(envval SESSION_IMAGE "${default_image}")"
if [ -z "${image}" ]; then
  echo "ОШИБКА: в ${env_file} нет SESSION_IMAGE (образ сессии этого сервера)" >&2
  exit 1
fi
gbm="$(envval GBM_ALLOCATOR_PATH "${default_gbm}")"
new="${target}.new"
name="cg-steam-client-build"
label="cg.template=steam-client"
steam=/home/ubuntu/.local/share/Steam
cycle_timeout_sec=1800
quiet_sec=60
quiet_growth_kb=1024
poll_sec=10

# Созданные, но не запущенные агент вот-вот запустит — тоже заняты.
busy() {
  for l in cg.session cg.install cg.template; do
    docker ps -a --filter "label=${l}" --filter status=created --filter status=running \
      --filter status=restarting --filter status=paused --format "{{.Names}} ({{.State}}, ${l})"
  done
}
refuse_if_busy() {
  local b
  b="$(busy)"
  if [ -n "${b}" ]; then
    echo "ОШИБКА: запущены контейнеры (клиент Steam — lower их overlay, GPU одна):" >&2
    printf '%s\n' "${b}" | sed 's/^/  /' >&2
    echo "Остаток прерванной сборки (${name}) — удалить: docker rm -f ${name}" >&2
    exit 1
  fi
}

# В шаблоне бывают файлы root. Монтируется родитель: точку монтирования rm не удалил бы.
rootrm_old() {
  [ -e "${target}.old" ] || return 0
  docker run --rm --network none --user 0 --security-opt no-new-privileges:true \
    --label "${label}-cleanup" -v "${parent}:${parent}" --entrypoint rm "${image}" -rf -- "${target}.old"
}
rootrm_new() {
  [ -e "${new}" ] || return 0
  docker run --rm --network none --user 0 --security-opt no-new-privileges:true \
    --label "${label}-cleanup" -v "${parent}:${parent}" --entrypoint rm "${image}" -rf -- "${new}"
}

echo "==> ${target} из образа ${image}"
docker image inspect "${image}" >/dev/null 2>&1 || {
  echo "ОШИБКА: образа ${image} нет на сервере — docker pull ${image}" >&2
  exit 1
}
refuse_if_busy

if docker inspect "${name}" >/dev/null 2>&1; then
  if [ "$(docker inspect -f '{{index .Config.Labels "cg.template"}}' "${name}")" != steam-client ]; then
    echo "ОШИБКА: контейнер ${name} без метки ${label} — не наш, не трогаем" >&2
    exit 1
  fi
  docker rm -f "${name}" >/dev/null
fi
cleanup() { docker rm -f "${name}" >/dev/null 2>&1 || true; }
trap cleanup EXIT

mkdir -p "${parent}"
docker network inspect cg-sessions >/dev/null 2>&1 || docker network create cg-sessions >/dev/null

gbm_binds=()
if [ -n "${gbm}" ] && [ -f "${gbm}" ]; then
  gbm_binds=(-v "${gbm}:/usr/lib/x86_64-linux-gnu/libnvidia-allocator.so.1:ro"
    -v "${gbm}:/usr/lib/x86_64-linux-gnu/gbm/nvidia-drm_gbm.so:ro")
elif [ -z "${gbm}" ]; then
  echo "    GBM_ALLOCATOR_PATH пуст — GBM-бэкенд подкладывает nvidia-container-toolkit"
else
  echo "    ВНИМАНИЕ: ${gbm} не найден — без GBM-бэкенда NVIDIA" >&2
fi

echo "==> контейнер ${name}"
# PASSWD через окружение docker CLI, не в аргументах.
PASSWD="$(head -c 18 /dev/urandom | base64)" docker run -d --name "${name}" --label "${label}" \
  --runtime nvidia --gpus all --shm-size 2g \
  --security-opt no-new-privileges:true \
  --tmpfs /dev/input:mode=1777,size=64k,nosuid,nodev,noexec \
  --network cg-sessions \
  "${gbm_binds[@]}" \
  -e CG_MODE=install -e PASSWD \
  "${image}" >/dev/null

diagnose() {
  echo "--- крупнейшее в ${steam} (КБ):" >&2
  docker exec "${name}" sh -c "du -xk --max-depth=2 '${steam}' 2>/dev/null | sort -n | tail -12" >&2 || true
  echo "--- файлы, изменённые за минуту (байт):" >&2
  docker exec "${name}" sh -c "find '${steam}' -type f -mmin -1 -printf '%s %p\n' 2>/dev/null | sort -n | tail -10" >&2 || true
  echo "--- процессы:" >&2
  docker exec "${name}" ps -eo pid,etimes,pcpu,rss,comm --sort=-pcpu 2>/dev/null | head -15 >&2 || true
  echo "--- журналы Steam:" >&2
  docker exec "${name}" sh -c "tail -n 15 '${steam}/logs/stderr.txt' '${steam}/logs/bootstrap_log.txt' '${steam}/logs/webhelper.txt' 2>/dev/null" >&2 || true
}

# logs/, htmlcache/ и dumps/ клиент пишет и в простое — их рост не считаем.
wait_idle() {
  local start now size last=-1000000 since
  start="$(date +%s)"
  since="${start}"
  while :; do
    sleep "${poll_sec}"
    now="$(date +%s)"
    if [ "$(docker inspect -f '{{.State.Running}}' "${name}")" != true ]; then
      echo "ОШИБКА: ${name} остановился; docker logs:" >&2
      docker logs --tail 50 "${name}" >&2 || true
      exit 1
    fi
    size="$(docker exec "${name}" du -sk --exclude=logs --exclude=htmlcache --exclude=dumps \
      "${steam}" 2>/dev/null | cut -f1 || true)"
    size="${size:-0}"
    if [ $((size - last)) -ge "${quiet_growth_kb}" ] || [ $((last - size)) -ge "${quiet_growth_kb}" ]; then
      last="${size}"
      since="${now}"
      echo "    $((now - start)) с: $((size / 1024)) МБ"
    fi
    if docker exec "${name}" test -f "${steam}/logs/connection_log.txt" &&
      [ $((now - since)) -ge "${quiet_sec}" ]; then
      echo "    клиент в цикле: $((size / 1024)) МБ, ${quiet_sec} с без роста"
      return
    fi
    if [ $((now - start)) -ge "${cycle_timeout_sec}" ]; then
      echo "ОШИБКА: клиент Steam не вошёл в цикл за ${cycle_timeout_sec} с; docker logs:" >&2
      docker logs --tail 50 "${name}" >&2 || true
      diagnose
      exit 1
    fi
  done
}

shutdown_steam() {
  docker exec "${name}" cg-steam-shutdown || {
    echo "ОШИБКА: cg-steam-shutdown не закрыл Steam" >&2
    exit 1
  }
}

if ! docker exec "${name}" test -x /usr/local/bin/cg-session-exec; then
  echo "ОШИБКА: в образе ${image} нет cg-session-exec — образ сессии старый, нужен образ релиза" >&2
  exit 1
fi

echo "==> цикл 1: первый запуск Steam"
wait_idle
shutdown_steam

echo "==> цикл 2: повторный запуск (довести steamrt64/appcache)"
# Без logs/ connection_log.txt появится только после нового входа в цикл. Второй запуск — через
# cg-session-exec: автостарт cg-launch повторно не сработает (замок).
docker exec "${name}" rm -rf "${steam}/logs"
docker exec -d "${name}" cg-session-exec \
  bash -c 'exec steam -silent </dev/null >/tmp/cg-steam-template.log 2>&1'
for ((i = 0; ; i++)); do
  docker exec "${name}" pgrep -f '(ubuntu12_32|steamrt64)/steam( |$)' >/dev/null && break
  if [ "${i}" -ge 120 ]; then
    echo "ОШИБКА: Steam не запустился через docker exec за 120 с (нет процесса сессии?)" >&2
    docker exec "${name}" tail -n 20 /tmp/cg-steam-template.log >&2 || true
    exit 1
  fi
  sleep 1
done
wait_idle
shutdown_steam
docker stop "${name}" >/dev/null

echo "==> копирование в ${new}"
rootrm_new
mkdir "${new}"
docker cp "${name}:${steam}/." "${new}"
rm -rf "${new}/logs" "${new}/steamapps"
mkdir "${new}/steamapps"
# Слой сессии одноразовый: без запрета каждая через 2 минуты после старта качала бы обновление
# клиента (~430 МБ) поверх загрузки игры и стрима. Обновляет клиент только пересборка шаблона.
printf 'BootStrapperInhibitAll=enable\n' >"${new}/steam.cfg"
# docker cp от root создаёт файлы root, а сессии и агент работают от uid 1000.
if [ "$(id -u)" = 0 ]; then
  chown -R 1000:1000 "${new}"
fi
if [ ! -x "${new}/ubuntu12_32/steam" ]; then
  echo "ОШИБКА: в ${new} нет ubuntu12_32/steam — клиент не скачался" >&2
  exit 1
fi
foreign="$(find "${new}" ! -uid 1000 -print -quit)"
if [ -n "${foreign}" ]; then
  echo "ОШИБКА: в ${new} есть файлы не uid 1000, например ${foreign}" >&2
  exit 1
fi
# По одному: du с несколькими путями не считает вложенные в уже посчитанный каталог.
for d in "${new}" "${new}/steamrt64" "${new}/appcache" "${new}/package"; do
  du -sh "${d}" 2>/dev/null | sed 's/^/    /' || true
done

echo "==> замена ${target}"
refuse_if_busy
if [ -e "${target}" ]; then
  # Не `| grep -q`: под pipefail SIGPIPE у mv дал бы ложный «нет».
  mv_help="$(mv --help 2>&1 || true)"
  if [[ "${mv_help}" == *--exchange* ]]; then
    mv -T --exchange "${new}" "${target}"
  else
    # coreutils < 9.5 (Ubuntu 24.04) без --exchange: между двумя mv шаблона нет, но сессий сейчас
    # нет, а без шаблона агент их не начнёт.
    rootrm_old
    mv -T "${target}" "${target}.old"
    mv -T "${new}" "${target}"
    mv -T "${target}.old" "${new}"
  fi
  echo "==> удаление прошлого шаблона"
  rootrm_new
else
  mv -T "${new}" "${target}"
fi
echo "==> готово: $(du -sh "${target}" | cut -f1) в ${target}"

# Дату шаблона агент сообщает только при подключении, а без неё placement не даёт серверу игры
# Steam — перезапуск. Остановленный агент не трогаем: его остановили намеренно.
if [ "$(docker inspect -f '{{.State.Running}}' cg-agent 2>/dev/null || true)" = true ]; then
  echo "==> перезапуск cg-agent (дата шаблона для главного)"
  docker restart cg-agent >/dev/null ||
    echo "ПРЕДУПРЕЖДЕНИЕ: cg-agent не перезапустился — сервер не возьмёт игры Steam до перезапуска: docker restart cg-agent" >&2
fi
