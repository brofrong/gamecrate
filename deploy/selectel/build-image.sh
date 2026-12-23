#!/usr/bin/env bash
# Образ диска GPU-воркера для облака Selectel: временный сервер, в него — образы релиза, шаблон
# клиента Steam и рантаймы Steam, затем из тома делается образ. Сервер из него готов за ~1 мин.
#   OS_TOKEN=<токен> SELECTEL_PROJECT_ID=<id> REGISTRY_USER=<логин> REGISTRY_PASS=<пароль> \
#     ./deploy/selectel/build-image.sh v0.1.8 [--base-image <id>] [--keep]
#   ./deploy/selectel/build-image.sh --cleanup ~/.cache/cg-selectel/<имя>.state
# Авторизация: OS_TOKEN/SELECTEL_TOKEN или SELECTEL_ACCOUNT_ID+USERNAME+PASSWORD — не смешивать.
# Токен из сессии панели my.selectel.ru живёт ~24 ч — для отладки, не для прода.
# Старые образы скрипт не удаляет (хранение платное) — вручную в панели после нового релиза.
# Пароль реестра идёт на сервер только через stdin; перед выключением — docker logout, в образе
# учётных данных не остаётся.
# Платный GPU-сервер: каждый долгий удалённый шаг ограничен timeout на госте, любой сбой
# запускает уборку. Ловушка удаляет временное с подтверждением (404); не подтвердилось —
# ненулевой выход и повтор через --cleanup. В stdout — только id образа, остальное в stderr.
set -euo pipefail

REGION="${SELECTEL_REGION:-ru-6}"
API="${SEL_API:-https://${REGION}.cloud.api.selcloud.ru}"
IDENTITY="${SEL_IDENTITY:-https://cloud.api.selcloud.ru/identity/v3}"
STATE_DIR="${HOME}/.cache/cg-selectel"
EXTERNAL_NET_NAME="external-network"
SSH_PORT="${SSH_PORT:-443}" # как в measure-instance-start.sh: 22 из части сетей закрыт исходящим фильтром
SSH_WAIT="${SSH_WAIT:-900}" # с, всего на ssh (со сменами IP)
FIP_ROTATE="${FIP_ROTATE:-150}" # с без ssh на одном плавающем IP до его замены (см. new_fip)
REGISTRY="${CG_REGISTRY:-registry.imtechnologies.ru/gamecrate/imt-cloud-gaming}"
# GPU-флейвор пула ru-6; в другом регионе задать свой.
FLAVOR="${FLAVOR:-GL10.8-32768-0-1GPU}"
ZONE="${ZONE:-${REGION}a}"
DISK_GB="${BUILD_DISK_GB:-60}" # хватает на базовый образ + cg-app + cg-session + шаблон Steam
DRIVER="595.91.07" # версия драйвера базового образа Selectel (задача 11 спеки)
UPLOAD_TIMEOUT=1800 # том -> образ (os-volume_upload_image); столько же ждём "uploading" при уборке
RETRY_SLEEP=3 # пауза между попытками в ожиданиях удаления (wait_gone) и опросах статуса (api_retry)

base_image="340a58bb-d9b6-4af4-b2cf-5438b7fbaddb" # Ubuntu 26.04 LTS 64-bit GPU Driver 595 Docker
tag=""
keep=0
cleanup_file=""

usage() {
  cat <<'USAGE'
Использование: deploy/selectel/build-image.sh <тег релиза> [--base-image <id>] [--keep]
       deploy/selectel/build-image.sh --cleanup <файл состояния>

Собирает готовый образ диска GPU-воркера (cg-app, cg-session, шаблон клиента Steam внутри) из
базового образа Selectel --base-image (по умолчанию 340a58bb-d9b6-4af4-b2cf-5438b7fbaddb —
Ubuntu 26.04 LTS 64-bit GPU Driver 595 Docker). В stdout печатает одну строку — id готового
образа; всё остальное — в stderr.

  <тег релиза>         версия cg-app/cg-session в реестре, например v0.1.8 или v0.1.8-rc.2
  --base-image <id>    другой базовый образ Selectel (другая версия драйвера/ОС)
  --keep               не удалять временное при ошибке (как обычно), а при успехе — остановиться
                       сразу после настройки гостя, не доходя до выключения/удаления сервера и
                       сборки образа: сервер/том/сеть/IP/ssh-ключ остаются для осмотра, образ в
                       этом запуске не собирается; адрес сервера и путь к файлу состояния (для
                       --cleanup потом) скрипт печатает в stderr
  --cleanup <файл>     повторить удаление временного по файлу состояния (~/.cache/cg-selectel/
                       *.state) — для прерванного запуска, где уборка не удалила всё; не собирает
                       образ, не трогает registry/base-image, в сеть Selectel идут только запросы
                       на удаление
  --help               эта справка

Переменные окружения — см. комментарий в начале файла: авторизация Selectel (OS_TOKEN /
SELECTEL_TOKEN / SELECTEL_ACCOUNT_ID+SELECTEL_USERNAME+SELECTEL_PASSWORD, всегда вместе с
SELECTEL_PROJECT_ID) и REGISTRY_USER/REGISTRY_PASS (реестр на чтение, не нужны для --cleanup).
USAGE
}

while [ $# -gt 0 ]; do
  case "$1" in
    --help)
      usage
      exit 0
      ;;
    --base-image)
      [ $# -ge 2 ] || { usage >&2; exit 2; }
      base_image="$2"
      shift 2
      ;;
    --keep)
      keep=1
      shift
      ;;
    --cleanup)
      [ $# -ge 2 ] || { usage >&2; exit 2; }
      cleanup_file="$2"
      shift 2
      ;;
    -*)
      echo "неизвестный аргумент: $1" >&2
      usage >&2
      exit 2
      ;;
    *)
      [ -z "$tag" ] || { echo "лишний аргумент: $1" >&2; usage >&2; exit 2; }
      tag="$1"
      shift
      ;;
  esac
done

for bin in curl jq perl; do
  command -v "$bin" >/dev/null || { echo "нужна утилита $bin" >&2; exit 1; }
done

if [ -n "$cleanup_file" ]; then
  [ -f "$cleanup_file" ] || { echo "файла состояния нет: $cleanup_file" >&2; exit 1; }
else
  [ -n "$tag" ] || { usage >&2; exit 2; }
  [[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-rc\.[0-9]+)?$ ]] ||
    { echo "тег релиза должен быть вида vX.Y.Z или vX.Y.Z-rc.N, а не «${tag}»" >&2; usage >&2; exit 2; }
  for bin in ssh ssh-keygen scp; do
    command -v "$bin" >/dev/null || { echo "нужна утилита $bin" >&2; exit 1; }
  done
  : "${REGISTRY_USER:?нужен REGISTRY_USER (логин в реестр ${REGISTRY%%/*}, только чтение)}"
  : "${REGISTRY_PASS:?нужен REGISTRY_PASS}"
fi
mkdir -p "$STATE_DIR"
chmod 700 "$STATE_DIR"

now() { perl -MTime::HiRes=time -e 'printf "%.1f\n", time'; }
log() { printf '[%s] %s\n' "$(date +%H:%M:%S)" "$*" >&2; }
die() { log "ОШИБКА: $*"; exit 1; }
elapsed_over() { perl -e "exit(($(now) - $2) > $1 ? 0 : 1)"; }

# --- авторизация (как в оркестраторе) -------------------------------------------------------------
TOKEN=""
get_token() {
  if [ -n "${OS_TOKEN:-}" ]; then
    TOKEN="$OS_TOKEN"
    : "${SELECTEL_PROJECT_ID:?нужен SELECTEL_PROJECT_ID (как у оркестратора)}"
    return
  fi
  if [ -n "${SELECTEL_TOKEN:-}" ]; then
    TOKEN="$SELECTEL_TOKEN"
    : "${SELECTEL_PROJECT_ID:?нужен SELECTEL_PROJECT_ID (как у оркестратора)}"
    return
  fi
  : "${SELECTEL_ACCOUNT_ID:?нужен OS_TOKEN, SELECTEL_TOKEN или SELECTEL_ACCOUNT_ID/SELECTEL_PROJECT_ID/SELECTEL_USERNAME/SELECTEL_PASSWORD}"
  : "${SELECTEL_PROJECT_ID:?}" "${SELECTEL_USERNAME:?}" "${SELECTEL_PASSWORD:?}"
  local body hdr
  # Пароль — через env.* внутри jq, не --arg: аргументы процесса видны всем через ps.
  body="$(jq -n --arg a "$SELECTEL_ACCOUNT_ID" --arg u "$SELECTEL_USERNAME" \
    --arg pr "$SELECTEL_PROJECT_ID" '{auth:{identity:{methods:["password"],password:{user:{name:$u,
      domain:{name:$a},password:env.SELECTEL_PASSWORD}}},scope:{project:{id:$pr}}}}')"
  hdr="$(printf '%s' "$body" | curl -s --http1.1 -D - -o /dev/null -H 'Content-Type: application/json' \
    --data-binary @- "$IDENTITY/auth/tokens")"
  TOKEN="$(printf '%s' "$hdr" | tr -d '\r' | awk -F': ' 'tolower($1)=="x-subject-token"{print $2}')"
  [ -n "$TOKEN" ] || die "Keystone не выдал токен (проверьте SELECTEL_*)"
}

# api METHOD PATH [JSON]. Пути без id проекта. Nova microversion 2.67 нужна для volume_type в
# block_device_mapping_v2. Токен — через -H @<(…), не аргументом curl: аргументы видны в ps.
api() {
  local method="$1" path="$2" data="${3:-}" out code
  out="$(mktemp)"
  if [ -n "$data" ]; then
    code="$(printf '%s' "$data" | curl -s --http1.1 -o "$out" -w '%{http_code}' -X "$method" \
      -H @<(printf 'X-Auth-Token: %s\n' "$TOKEN") -H 'Content-Type: application/json' \
      -H 'X-OpenStack-Nova-API-Version: 2.67' --data-binary @- "$API/$path")"
  else
    code="$(curl -s --http1.1 -o "$out" -w '%{http_code}' -X "$method" \
      -H @<(printf 'X-Auth-Token: %s\n' "$TOKEN") -H 'X-OpenStack-Nova-API-Version: 2.67' "$API/$path")"
  fi
  if [ "$code" -ge 400 ] || [ "$code" = 000 ]; then
    log "$method $path -> HTTP $code: $(head -c 600 "$out")"
    rm -f "$out"
    return 1
  fi
  cat "$out"
  rm -f "$out"
}

# Единичный сетевой/5xx сбой при опросе статуса не должен ронять скрипт через set -e.
api_retry() {
  local _
  for _ in $(seq 1 5); do
    api "$@" && return 0
    sleep 2
  done
  return 1
}

# Для подтверждения удаления: «уже нет» — только 404; сбой/401/5xx — «неизвестно», иначе след
# ресурса потеряется раньше времени.
http_code() {
  curl -s --http1.1 -o /dev/null -w '%{http_code}' \
    -H @<(printf 'X-Auth-Token: %s\n' "$TOKEN") -H 'X-OpenStack-Nova-API-Version: 2.67' \
    "$API/$1" 2>/dev/null || echo 000
}

# wait_gone PATH MAX_SEC [DELETE_PATH]. DELETE повторяется раз в 30 с: единичный 5xx на самом
# DELETE или «ещё in-use/detaching» не должны оставить ресурс висеть.
wait_gone() {
  local path="$1" max="$2" delpath="${3:-$1}" t0 last_retry code
  t0="$(now)"
  last_retry="$t0"
  while :; do
    code="$(http_code "$path")"
    [ "$code" = 404 ] && return 0
    elapsed_over "$max" "$t0" && return 1
    if elapsed_over 30 "$last_retry"; then
      api DELETE "$delpath" >/dev/null 2>&1 || true
      last_retry="$(now)"
    fi
    sleep "$RETRY_SLEEP"
  done
}

# --- состояние и удаление временного ------------------------------------------------------------
STATE=""
remember() { printf '%s=%s\n' "$1" "$2" >>"$STATE"; }
state_get() { [ -f "$STATE" ] && awk -F= -v k="$1" '$1==k{v=$2} END{print v}' "$STATE"; }
state_all() { [ -f "$STATE" ] && awk -F= -v k="$1" '$1==k{print $2}' "$STATE" | sort -u; }

# Единственный путь удаления временного (trap EXIT и --cleanup). Готовый образ не трогает —
# только недособранный. Порядок: IP и сервер, потом сеть. INT/TERM игнорируются — второй Ctrl-C
# не должен прервать уборку на половине.
cleanup() {
  trap '' INT TERM
  [ -n "$STATE" ] && [ -f "$STATE" ] || return 0
  log "удаление временного ($STATE)"
  local fip server vol image image_done router subnet net sg key left=""
  fip="$(state_get fip)"; server="$(state_get server)"; vol="$(state_get vol)"
  local name
  name="$(state_get name)"
  [ -n "$name" ] || name="$(basename "${STATE%.state}")"
  image="$(state_get image)"; image_done="$(state_get image_done)"
  router="$(state_get router)"; subnet="$(state_get subnet)"; net="$(state_get net)"
  sg="$(state_get sg)"; key="$(state_get key)"

  # IP может быть несколько: «глухие» адреса меняются при ожидании ssh.
  for fip in $(state_all fip); do
    api DELETE "network/v2.0/floatingips/$fip" >/dev/null 2>&1 || true
    wait_gone "network/v2.0/floatingips/$fip" 60 || left="$left fip:$fip"
  done
  if [ -z "$vol" ] && [ -n "$server" ]; then
    # Узнать том у сервера до его удаления: с delete_on_termination=false том переживёт сервер.
    vol="$(api GET "compute/v2.1/servers/$server" 2>/dev/null |
      jq -r '.server["os-extended-volumes:volumes_attached"][0].id // ""' 2>/dev/null || true)"
  fi
  if [ -z "$vol" ] && [ -n "$name" ]; then
    # Имя запуска с меткой времени уникально; jq сверяет его ещё раз — фильтру API не верим.
    vol="$(api GET "volume/v3/volumes?name=$name" 2>/dev/null |
      jq -r --arg n "$name" '[.volumes[] | select(.name == $n)][0].id // ""' 2>/dev/null || true)"
  fi
  if [ -n "$server" ]; then
    api DELETE "compute/v2.1/servers/$server" >/dev/null 2>&1 || true
    wait_gone "compute/v2.1/servers/$server" 240 || left="$left server:$server"
  fi
  if [ -n "$vol" ]; then
    # Пока том uploading/creating/downloading, Cinder отказывает в DELETE — ждём.
    local t0v vstatus
    t0v="$(now)"
    while :; do
      vstatus="$(api GET "volume/v3/volumes/$vol" 2>/dev/null | jq -r .volume.status 2>/dev/null || true)"
      case "$vstatus" in uploading | creating | downloading) ;; *) break ;; esac
      elapsed_over "$UPLOAD_TIMEOUT" "$t0v" && break
      sleep 5
    done
    api DELETE "volume/v3/volumes/$vol" >/dev/null 2>&1 || true
    wait_gone "volume/v3/volumes/$vol" 120 || left="$left vol:$vol"
  fi
  if [ -n "$image" ] && [ "$image_done" != 1 ]; then
    # Недособранный образ тоже стоит денег за хранение.
    api DELETE "image/v2/images/$image" >/dev/null 2>&1 || true
    # Удалённый образ Glance Selectel какое-то время отдаёт 200 со status=deleted, а не 404.
    wait_gone "image/v2/images/$image" 60 ||
      [ "$(api GET "image/v2/images/$image" 2>/dev/null | jq -r '.status // empty' 2>/dev/null)" = deleted ] ||
      left="$left image:$image"
  fi
  if [ -n "$router" ]; then
    [ -n "$subnet" ] && { api PUT "network/v2.0/routers/$router/remove_router_interface" \
      "{\"subnet_id\":\"$subnet\"}" >/dev/null 2>&1 || true; }
    api DELETE "network/v2.0/routers/$router" >/dev/null 2>&1 || true
    wait_gone "network/v2.0/routers/$router" 60 || left="$left router:$router"
  fi
  if [ -n "$subnet" ]; then
    api DELETE "network/v2.0/subnets/$subnet" >/dev/null 2>&1 || true
    wait_gone "network/v2.0/subnets/$subnet" 60 || left="$left subnet:$subnet"
  fi
  if [ -n "$net" ]; then
    api DELETE "network/v2.0/networks/$net" >/dev/null 2>&1 || true
    wait_gone "network/v2.0/networks/$net" 60 || left="$left net:$net"
  fi
  if [ -n "$sg" ]; then
    api DELETE "network/v2.0/security-groups/$sg" >/dev/null 2>&1 || true
    wait_gone "network/v2.0/security-groups/$sg" 60 || left="$left sg:$sg"
  fi
  if [ -n "$key" ]; then
    api DELETE "compute/v2.1/os-keypairs/$key" >/dev/null 2>&1 || true
    wait_gone "compute/v2.1/os-keypairs/$key" 30 || left="$left key:$key"
  fi

  local localkey="${STATE%.state}.key"
  rm -f "$localkey" "${localkey}.pub"

  if [ -n "$left" ]; then
    log "уборка не закончена, осталось:$left — повторить: $0 --cleanup $STATE"
    return 1
  fi
  mv "$STATE" "$STATE.done" 2>/dev/null || true
  log "временное удалено (состояние: $STATE.done)"
  return 0
}

get_token

if [ -n "$cleanup_file" ]; then
  STATE="$cleanup_file"
  cleanup
  exit $?
fi

ts="$(date +%Y%m%d-%H%M%S)"
# Имя ключа Nova допускает только [A-Za-z0-9 _-].
NAME="cg-image-build-${tag//[^A-Za-z0-9_-]/-}-${ts}"
STATE="$STATE_DIR/$NAME.state"
: >"$STATE"
chmod 600 "$STATE"
remember name "$NAME"
on_exit_cleanup() { cleanup || exit 1; }
[ "$keep" = 1 ] || trap on_exit_cleanup EXIT
trap 'exit 130' INT TERM

# --- временная инфраструктура --------------------------------------------------------------------
log "инфраструктура: $NAME"
KEY="$STATE_DIR/$NAME.key"
ssh-keygen -q -t ed25519 -N '' -C "$NAME" -f "$KEY"
api POST compute/v2.1/os-keypairs \
  "$(jq -n --arg n "$NAME" --arg k "$(cat "$KEY.pub")" '{keypair:{name:$n,public_key:$k}}')" >/dev/null
remember key "$NAME"

ext_net="$(api GET "network/v2.0/networks?name=$EXTERNAL_NET_NAME" | jq -r '.networks[0].id')"
net="$(api POST network/v2.0/networks "{\"network\":{\"name\":\"$NAME\"}}" | jq -r .network.id)"
remember net "$net"
subnet="$(api POST network/v2.0/subnets "$(jq -n --arg n "$NAME" --arg net "$net" \
  '{subnet:{name:$n,network_id:$net,ip_version:4,cidr:"10.77.0.0/24",
    dns_nameservers:["188.93.16.19","188.93.17.19"]}}')" | jq -r .subnet.id)"
remember subnet "$subnet"
router="$(api POST network/v2.0/routers "$(jq -n --arg n "$NAME" --arg e "$ext_net" \
  '{router:{name:$n,external_gateway_info:{network_id:$e}}}')" | jq -r .router.id)"
remember router "$router"
api PUT "network/v2.0/routers/$router/add_router_interface" "{\"subnet_id\":\"$subnet\"}" >/dev/null
sg="$(api POST network/v2.0/security-groups \
  "{\"security_group\":{\"name\":\"$NAME\",\"description\":\"cg image build\"}}" | jq -r .security_group.id)"
remember sg "$sg"
for rule in '"protocol":"tcp","port_range_min":22,"port_range_max":22' \
  "\"protocol\":\"tcp\",\"port_range_min\":$SSH_PORT,\"port_range_max\":$SSH_PORT" '"protocol":"icmp"'; do
  api POST network/v2.0/security-group-rules "{\"security_group_rule\":{\"security_group_id\":\"$sg\",
    \"direction\":\"ingress\",\"ethertype\":\"IPv4\",\"remote_ip_prefix\":\"0.0.0.0/0\",$rule}}" >/dev/null
done
log "инфраструктура готова"

# --- сервер ----------------------------------------------------------------------------------
flavor_json="$(api GET "compute/v2.1/flavors/detail" | jq --arg n "$FLAVOR" '[.flavors[] | select(.name == $n)][0]')"
[ "$flavor_json" != null ] || die "нет флейвора $FLAVOR"
flavor_id="$(jq -r .id <<<"$flavor_json")"

# sshd слушает и $SSH_PORT: часть сетей режет исходящий 22. serial-getty маскируется, чтобы agetty
# не перехватывал ttyS0, куда netdiag.sh пишет сетевой отчёт.
netdiag_b64="$(base64 <"$(dirname "$0")/netdiag.sh" | tr -d '\n')"
user_data="$(cat <<EOF | base64 | tr -d '\n'
#cloud-config
write_files:
  - path: /root/cg-netdiag.sh
    permissions: '0755'
    encoding: b64
    content: $netdiag_b64
bootcmd:
  - systemctl mask --runtime --now serial-getty@ttyS0.service
  - printf 'Port 22\\nPort $SSH_PORT\\n' > /etc/ssh/sshd_config.d/00-cg-port.conf
  - systemctl daemon-reload
  - if systemctl is-enabled -q ssh.socket; then systemctl restart --no-block ssh.socket; else systemctl restart --no-block ssh.service; fi
runcmd:
  - systemd-run --unit cg-netdiag /root/cg-netdiag.sh $SSH_PORT 900 ${NETDIAG_WATCH_IP:-}
EOF
)"

# Том — заранее в Cinder: id попадает в состояние до сервера, и уборка не потеряет том при обрыве.
vol_body="$(jq -n --arg n "$NAME" --arg img "$base_image" --arg z "$ZONE" \
  --argjson disk "$DISK_GB" --arg vt "universal2.$ZONE" \
  '{volume:{name:$n,size:$disk,imageRef:$img,volume_type:$vt,availability_zone:$z}}')"
vol="$(api POST volume/v3/volumes "$vol_body" | jq -r .volume.id)"
[ -n "$vol" ] && [ "$vol" != null ] || die "Selectel не вернул id загрузочного тома"
remember vol "$vol"
log "загрузочный том $vol создаётся из $base_image"

T0="$(now)"
while :; do
  vstatus="$(api_retry GET "volume/v3/volumes/$vol" | jq -r .volume.status)"
  [ "$vstatus" = available ] && break
  [ "$vstatus" = error ] && die "загрузочный том $vol в состоянии error"
  elapsed_over 1200 "$T0" && die "загрузочный том $vol не стал available за 20 мин (статус $vstatus)"
  sleep 5
done

# delete_on_termination:false — том переживает удаление сервера и становится образом.
server_body="$(jq -n --arg n "$NAME" --arg f "$flavor_id" --arg vol "$vol" --arg z "$ZONE" \
  --arg net "$net" --arg sg "$NAME" --arg ud "$user_data" \
  '{server:{name:$n,flavorRef:$f,availability_zone:$z,key_name:$n,user_data:$ud,
    networks:[{uuid:$net}],security_groups:[{name:$sg}],
    block_device_mapping_v2:[{boot_index:0,uuid:$vol,source_type:"volume",destination_type:"volume",
      delete_on_termination:false}]}}')"

server="$(api POST compute/v2.1/servers "$server_body" | jq -r .server.id)"
remember server "$server"
log "сервер $server создаётся с тома $vol"

T0="$(now)"
while :; do
  s="$(api_retry GET "compute/v2.1/servers/$server")"
  status="$(jq -r .server.status <<<"$s")"
  [ "$status" = ACTIVE ] && break
  [ "$status" = ERROR ] && die "сервер в ERROR: $(jq -c '.server.fault' <<<"$s")"
  elapsed_over 1200 "$T0" && die "сервер не стал ACTIVE за 20 мин (статус $status)"
  sleep 3
done
log "сервер ACTIVE"

port="$(api GET "network/v2.0/ports?device_id=$server" | jq -r '.ports[0].id')"
# IP сначала записывается в состояние, потом привязывается. У Selectel часть новых адресов не
# получает входящий TCP (ICMP проходит), а другой адрес открывается за секунды — поэтому ожидание
# ssh меняет «глухой» адрес. Новый берётся до освобождения старого, иначе Neutron выдаст тот же.
fip=""
new_fip() {
  local old="$fip" fip_json
  fip_json="$(api POST network/v2.0/floatingips "{\"floatingip\":{\"floating_network_id\":\"$ext_net\"}}")"
  fip="$(jq -r .floatingip.id <<<"$fip_json")"
  ip="$(jq -r .floatingip.floating_ip_address <<<"$fip_json")"
  remember fip "$fip"
  if [ -n "$old" ]; then
    api DELETE "network/v2.0/floatingips/$old" >/dev/null || true
    wait_gone "network/v2.0/floatingips/$old" 60 || true
  fi
  api PUT "network/v2.0/floatingips/$fip" "{\"floatingip\":{\"port_id\":\"$port\"}}" >/dev/null
  log "публичный IP: $ip"
}
new_fip

# --- ssh: вход в реестр, образы релиза, каталоги, шаблон клиента Steam, зачистка ------------------
# ServerAlive*: тихо умерший путь до гостя не должен держать ssh бесконечно.
SSH_OPTS=(-i "$KEY" -p "$SSH_PORT" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null
  -o LogLevel=ERROR -o ConnectTimeout=6 -o BatchMode=yes -o ServerAliveInterval=30 -o ServerAliveCountMax=10)
user=""
T0="$(now)"
T_IP="$T0"
while :; do
  for u in root ubuntu; do
    if ssh "${SSH_OPTS[@]}" "$u@$ip" true 2>/dev/null; then
      user="$u"
      break
    fi
  done
  [ -n "$user" ] && break
  if ! elapsed_over "$SSH_WAIT" "$T0" && elapsed_over "$FIP_ROTATE" "$T_IP"; then
    log "ssh молчит ${FIP_ROTATE} с на $ip — меняю плавающий IP"
    new_fip
    T_IP="$(now)"
  fi
  if elapsed_over "$SSH_WAIT" "$T0"; then
    log "последняя ошибка ssh: $(ssh "${SSH_OPTS[@]}" -o LogLevel=INFO "ubuntu@$ip" true 2>&1 | tail -2 | tr '\n' ' ')"
    log "сетевой отчёт сервера (консоль, CGNET):"
    api POST "compute/v2.1/servers/$server/action" '{"os-getConsoleOutput":{"length":400}}' |
      jq -r .output | tr -d '\r' | grep 'CGNET' | tail -25 >&2 || true
    die "ssh не отвечает за $SSH_WAIT с ($ip:$SSH_PORT)"
  fi
  sleep 5
done
R='sudo'; [ "$user" = root ] && R=''
# shellcheck disable=SC2029 # вызывающий передаёт готовую строку команды для удалённой стороны;
# переменные ($R и т. п.) в ней — локальные значения этого скрипта, не секреты.
r() { ssh "${SSH_OPTS[@]}" "$user@$ip" "$@"; }
log "ssh готов: $user@$ip:$SSH_PORT"

log "ожидание cloud-init (таймаут 15 мин)"
r "$R timeout 900 cloud-init status --wait" >/dev/null 2>&1 ||
  die "cloud-init status --wait не завершился за 15 мин (или ssh недоступен) — гость, похоже, завис"

log "проверка версии драйвера NVIDIA"
# Без "|| true" сбой nvidia-smi под pipefail уронит скрипт раньше внятного die() ниже.
actual_driver="$(r "$R nvidia-smi --query-gpu=driver_version --format=csv,noheader" 2>/dev/null |
  head -1 | tr -d '[:space:]' || true)"
[ "$actual_driver" = "$DRIVER" ] ||
  die "базовый образ даёт драйвер NVIDIA «${actual_driver:-нет nvidia-smi}», а в скрипте DRIVER=${DRIVER} (несовместимо с cg-session:${DRIVER}-<тег>) — смените --base-image или переменную DRIVER"

# В GPU-образе Selectel нет плагина compose, а install.sh без него не ставит.
log "плагин docker compose (таймаут 5 мин)"
r "$R timeout 300 sh -c 'docker compose version >/dev/null 2>&1 || { apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq docker-compose-plugin; }' >/dev/null" &&
  r "$R docker compose version" >/dev/null 2>&1 ||
  die "не удалось поставить docker-compose-plugin — без него install.sh на облачном сервере не запустится"

APP_IMAGE="$REGISTRY/cg-app:$tag"
SESSION_IMAGE="$REGISTRY/cg-session:$DRIVER-$tag"
log "docker login ${REGISTRY%%/*}"
# shellcheck disable=SC2029 # команда собирается на этой машине нарочно ($R, $REGISTRY_USER —
# локальные значения); сам пароль идёт только через stdin, не в этой строке.
printf '%s' "$REGISTRY_PASS" | r "$R timeout 120 docker login ${REGISTRY%%/*} -u '$REGISTRY_USER' --password-stdin >/dev/null" ||
  die "docker login ${REGISTRY%%/*} не прошёл (или не успел за 2 мин)"
log "docker pull $APP_IMAGE (таймаут 30 мин)"
r "$R timeout 1800 docker pull -q '$APP_IMAGE' >/dev/null" || die "не удалось скачать $APP_IMAGE (или не успел за 30 мин)"
log "docker pull $SESSION_IMAGE (таймаут 30 мин)"
r "$R timeout 1800 docker pull -q '$SESSION_IMAGE' >/dev/null" || die "не удалось скачать $SESSION_IMAGE (или не успел за 30 мин)"
r "$R timeout 60 docker logout ${REGISTRY%%/*} >/dev/null 2>&1 || true"
r "$R rm -f /root/.docker/config.json" || true
log "реестр: вышли"

log "каталоги, build-steam-client.sh"
scp -q -P "$SSH_PORT" -i "$KEY" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
  -o LogLevel=ERROR "$(dirname "$0")/../worker/build-steam-client.sh" "$user@$ip:/tmp/build-steam-client.sh"

# Каталоги и порядок GBM-путей — как в deploy/worker/install.sh. Временный .env — только для
# build-steam-client.sh; настоящий создаст install.sh. Вывод — в stderr: stdout только для id образа.
# Рантаймы Steam (~3,2 ГБ, иначе их качает первая установка игры): scout 1070560, soldier 1391110,
# sniper 1628350, Proton Experimental 1493710. Не добавлять: SLR 4.0 (4183110) анонимно не даётся («No
# subscription»); 228980 анонимно ставит пустой манифест без депо, и клиент счёл бы его
# установленным. Сбой рантаймов сборку не роняет.
ssh "${SSH_OPTS[@]}" "$user@$ip" "$R bash -s" -- "$DRIVER" "$SESSION_IMAGE" >&2 <<'REMOTE'
set -euo pipefail
driver="$1"
session_image="$2"
gbm=""
for candidate in \
  "/usr/lib/x86_64-linux-gnu/nvidia/current/libnvidia-allocator.so.${driver}" \
  "/usr/lib/x86_64-linux-gnu/libnvidia-allocator.so.${driver}"; do
  if [ -f "$candidate" ]; then
    gbm="$candidate"
    break
  fi
done
[ -n "$gbm" ] || {
  echo "ОШИБКА: libnvidia-allocator.so.${driver} не найден (ни в nvidia/current/, ни рядом) — deploy/worker/install.sh:191 отклонит такой воркер, собирать образ дальше бессмысленно" >&2
  exit 1
}
# Как install.sh после docker pull: ссылку GBM подкладывает сам toolkit — без своих монтирований.
if docker run --rm --runtime nvidia --gpus all --network none --entrypoint test "$session_image" \
  -e /usr/lib/x86_64-linux-gnu/gbm/nvidia-drm_gbm.so </dev/null >/dev/null 2>&1; then
  echo "==> GBM-бэкенд NVIDIA подкладывает nvidia-container-toolkit — без своих монтирований"
  gbm=""
fi
dirs=(/srv/cloud-gaming /srv/cloud-gaming/library /srv/cloud-gaming/library/steamapps
  /srv/cloud-gaming/install-scratch /srv/cloud-gaming/games /srv/cloud-gaming-scratch
  /srv/cloud-gaming-steam)
for d in "${dirs[@]}"; do
  mkdir -p "$d"
  chown 1000:1000 "$d"
done
mkdir -p /opt/cloud-gaming
chmod 700 /opt/cloud-gaming
umask 077
cat >/opt/cloud-gaming/.env <<ENV
SESSION_IMAGE=${session_image}
GBM_ALLOCATOR_PATH=${gbm}
STEAM_CLIENT_DIR=/srv/cloud-gaming-steam/client
STEAM_CLIENT_PARENT=/srv/cloud-gaming-steam
ENV
chmod 600 /opt/cloud-gaming/.env
umask 022
mv /tmp/build-steam-client.sh /opt/cloud-gaming/build-steam-client.sh
chmod 755 /opt/cloud-gaming/build-steam-client.sh
echo "==> сборка шаблона клиента Steam (10-30 минут, таймаут 60 мин)"
timeout 3600 bash /opt/cloud-gaming/build-steam-client.sh --env-file /opt/cloud-gaming/.env </dev/null || {
  echo "ОШИБКА: build-steam-client.sh упал или не успел за 60 минут" >&2
  exit 1
}
echo "==> nfs-common для общей библиотеки (таймаут 20 мин)"
# Образ без nfs-common роняет сборку: иначе каждый сервер общего режима ставит его при загрузке
# через медленный apt. Здесь stdin — сам этот скрипт (heredoc в `bash -s`): apt и скрипты пакетов
# без </dev/null съедают его хвост, и bash падает на обрывке с кодом 2.
if ! DEBIAN_FRONTEND=noninteractive timeout 600 apt-get update -qq </dev/null ||
  ! DEBIAN_FRONTEND=noninteractive timeout 600 apt-get install -y -qq nfs-common </dev/null; then
  echo "ОШИБКА: nfs-common не встал (apt-get update/install упал или не успел за 10 мин)" >&2
  exit 1
fi
echo "==> рантаймы Steam в библиотеку (steamcmd анонимно, до 20 мин на каждый)"
runtimes=(1070560 1391110 1628350 1493710)
stage=/srv/cloud-gaming-scratch/cg-runtimes
steamcmd_dir=/root/cg-steamcmd
library=/srv/cloud-gaming/library/steamapps
runtimes_ok=1
rm -rf "$stage" "$steamcmd_dir"
mkdir -p "$stage" "$steamcmd_dir"
export DEBIAN_FRONTEND=noninteractive
if ! dpkg --add-architecture i386 </dev/null ||
  ! timeout 600 apt-get update -qq </dev/null ||
  ! timeout 600 apt-get install -y -qq lib32gcc-s1 </dev/null >/dev/null; then
  echo "ПРЕДУПРЕЖДЕНИЕ: lib32gcc-s1 не встал — образ без рантаймов Steam" >&2
  runtimes_ok=0
elif ! curl -fsSL --max-time 300 https://steamcdn-a.akamaihd.net/client/installer/steamcmd_linux.tar.gz |
  tar xz -C "$steamcmd_dir"; then
  echo "ПРЕДУПРЕЖДЕНИЕ: steamcmd не скачался — образ без рантаймов Steam" >&2
  runtimes_ok=0
# Первый запуск свежего steamcmd обновляет сам себя, и app_update в том же запуске падает с
# «Missing configuration» (exit 8; сборка v0.1.8-rc.21, повторено в чистом ubuntu:24.04) —
# поэтому сначала отдельный запуск `+quit`, установка уже вторым.
elif ! HOME="$steamcmd_dir" timeout 600 "$steamcmd_dir/steamcmd.sh" +quit </dev/null \
  >"$steamcmd_dir/bootstrap.log" 2>&1; then
  echo "ПРЕДУПРЕЖДЕНИЕ: steamcmd не обновился за 10 мин — образ без рантаймов Steam" >&2
  tail -5 "$steamcmd_dir/bootstrap.log" >&2 || true
  runtimes_ok=0
fi
if [ "$runtimes_ok" = 1 ]; then
  # +force_install_dir — каталог самого приложения (файлы прямо в нём, манифест в его
  # steamapps/), не корень библиотеки: у каждого рантайма свой каталог, иначе они ложатся
  # друг на друга (так вышло во второй сборке v0.1.8-rc.21). Отдельный запуск на каждый:
  # force_install_dir — до входа в Steam.
  for id in "${runtimes[@]}"; do
    dest="$stage/$id"
    log="$steamcmd_dir/run-$id.log"
    manifest="$dest/steamapps/appmanifest_$id.acf"
    HOME="$steamcmd_dir" timeout 1200 "$steamcmd_dir/steamcmd.sh" +force_install_dir "$dest" \
      +login anonymous +app_update "$id" +quit </dev/null >"$log" 2>&1 || true
    dir=$(sed -n 's/^[[:space:]]*"installdir"[[:space:]]*"\(.*\)"[[:space:]]*$/\1/p' "$manifest" 2>/dev/null)
    if grep -q '"StateFlags"[[:space:]]*"4"' "$manifest" 2>/dev/null && [ -n "$dir" ]; then
      mkdir -p "$library/common"
      mv "$manifest" "$library/appmanifest_$id.acf"
      rm -rf "$dest/steamapps" "${library:?}/common/$dir"
      mv "$dest" "$library/common/$dir"
      echo "    $id ($dir): $(du -sh "$library/common/$dir" | cut -f1)"
    else
      echo "ПРЕДУПРЕЖДЕНИЕ: рантайм $id не установился полностью — без него:" >&2
      grep -a -E 'ERROR|Error|Success|Update state' "$log" | tail -3 >&2 || true
    fi
  done
  chown -R 1000:1000 /srv/cloud-gaming/library
fi
rm -rf "$stage" "$steamcmd_dir"
apt-get purge -y -qq lib32gcc-s1 </dev/null >/dev/null 2>&1 || true
apt-get autoremove -y -qq </dev/null >/dev/null 2>&1 || true
dpkg --remove-architecture i386 </dev/null 2>/dev/null || true
echo "==> зачистка следов"
docker network rm cg-sessions >/dev/null 2>&1 || true
if docker network inspect cg-sessions >/dev/null 2>&1; then
  echo "ОШИБКА: сеть cg-sessions не удалилась — install.sh откажется её переиспользовать на реальном воркере (другая подсеть)" >&2
  exit 1
fi
cloud-init clean --logs --seed --machine-id 2>/dev/null || cloud-init clean --logs --seed
: > /etc/machine-id 2>/dev/null || true
[ -L /var/lib/dbus/machine-id ] || { : > /var/lib/dbus/machine-id 2>/dev/null || true; }
rm -f /etc/ssh/sshd_config.d/00-cg-port.conf
systemctl stop cg-netdiag >/dev/null 2>&1 || true
rm -f /root/cg-netdiag.sh /root/cg-netdiag.log
rm -f /etc/ssh/ssh_host_*
rm -f /root/.ssh/authorized_keys
rm -f /home/*/.ssh/authorized_keys
rm -f /root/.bash_history
rm -f /home/*/.bash_history
rm -f /opt/cloud-gaming/.env
REMOTE
log "шаблон Steam собран, следы зачищены"

if [ "$keep" = 1 ]; then
  log "--keep: сервер/том/сеть/IP/ssh-ключ оставлены как есть, образ в этом запуске не собирается"
  log "подключение: ssh -i $KEY -p $SSH_PORT $user@$ip"
  log "когда закончите осматривать — уборка: $0 --cleanup $STATE"
  exit 0
fi

# --- выключение и образ из тома -------------------------------------------------------------------
# Через API: ключи ssh уже зачищены, shutdown по ssh не сработает, а уборка снесёт том с шаблоном.
log "выключение гостя (API)"
api POST "compute/v2.1/servers/$server/action" '{"os-stop": null}' >/dev/null ||
  die "не удалось остановить сервер $server (os-stop)"

T0="$(now)"
while :; do
  status="$(api_retry GET "compute/v2.1/servers/$server" | jq -r .server.status)"
  [ "$status" = SHUTOFF ] && break
  elapsed_over 180 "$T0" && die "сервер не выключился за 3 мин (статус $status)"
  sleep 3
done
log "сервер SHUTOFF"

log "удаление сервера (том $vol остаётся — delete_on_termination=false)"
api DELETE "compute/v2.1/servers/$server" >/dev/null
wait_gone "compute/v2.1/servers/$server" 240 ||
  log "сервер $server не подтверждён удалённым за 4 мин — продолжаю (том уже отдельный ресурс)"

T0="$(now)"
while :; do
  vstatus="$(api_retry GET "volume/v3/volumes/$vol" | jq -r .volume.status)"
  [ "$vstatus" = available ] && break
  [ "$vstatus" = error ] && die "том $vol в состоянии error"
  elapsed_over 180 "$T0" && die "том $vol не стал available за 3 мин (статус $vstatus)"
  sleep 3
done
log "том доступен — делаем образ"

IMAGE_NAME="cg-worker-${tag}-${DRIVER}"
# raw, не qcow2: qcow2 Cinder конвертирует при каждом создании сервера (~7 мин на 200 ГБ, сервер не
# успевал за activeTimeout), raw клонирует за секунды.
upload_body="$(jq -n --arg n "$IMAGE_NAME" \
  '{"os-volume_upload_image":{image_name:$n,disk_format:"raw",container_format:"bare"}}')"
image_id="$(api POST "volume/v3/volumes/$vol/action" "$upload_body" |
  jq -r '.["os-volume_upload_image"].image_id // ""')"
[ -n "$image_id" ] || die "Selectel не вернул id образа"
remember image "$image_id"
log "образ $image_id ($IMAGE_NAME) собирается"

T0="$(now)"
while :; do
  istatus="$(api_retry GET "image/v2/images/$image_id" | jq -r .status)"
  [ "$istatus" = active ] && break
  [ "$istatus" = killed ] && die "образ $image_id в состоянии killed"
  elapsed_over 1800 "$T0" && die "образ $image_id не стал active за 30 мин (статус $istatus)"
  sleep 10
done
remember image_done 1
log "образ готов: $image_id ($IMAGE_NAME)"

echo "$image_id"
