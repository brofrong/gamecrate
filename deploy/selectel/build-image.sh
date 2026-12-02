#!/usr/bin/env bash
# Сборка готового образа диска GPU-воркера для автомасштабирования в облаке Selectel (спека
# docs/superpowers/specs/2026-12-02-selectel-autoscale-design.md, «Образ диска»): временный сервер
# из базового образа Selectel, в него кладутся образы релиза (cg-app, cg-session) и собирается
# шаблон клиента Steam — то же самое, что иначе при установке делает deploy/worker/install.sh, но
# заранее, так что новый облачный сервер из этого образа готов принять игрока за ~1 минуту без
# скачивания и сборки. Id готового образа вводится в настройки облака в админке («Образ»).
#
#   OS_TOKEN=<токен панели> SELECTEL_PROJECT_ID=<id проекта> \
#     REGISTRY_USER=<логин> REGISTRY_PASS=<пароль> \
#     ./deploy/selectel/build-image.sh v0.1.8 [--base-image <id>] [--keep]
#   ./deploy/selectel/build-image.sh --help
#
# Авторизация Selectel (одно из, как у оркестратора — apps/orchestrator/src/config.ts):
# - OS_TOKEN или SELECTEL_TOKEN — готовый X-Auth-Token/токен проекта (например, из сессии панели
#   my.selectel.ru: живёт ~24 ч, годится для отладки, не для прода);
# - SELECTEL_ACCOUNT_ID, SELECTEL_USERNAME, SELECTEL_PASSWORD — сервисный пользователь, токен
#   получаем в Keystone сами (cloud.api.selcloud.ru/identity/v3), как measure-instance-start.sh.
# В обоих случаях нужен SELECTEL_PROJECT_ID (та же переменная, что у оркестратора).
# REGISTRY_USER и REGISTRY_PASS — учётные данные реестра на чтение: вход на временном сервере по
# ssh, пароль уходит туда через stdin (не в аргументах, не в самом образе) — перед выключением
# гостя делается docker logout, в образе учётных данных не остаётся.
#
# Что делает:
# 1. Временные сеть/подсеть/роутер/группа безопасности/ssh-ключ с именем
#    cg-image-build-<тег>-<время> (устройство — как measure-instance-start.sh), сервер из
#    --base-image с загрузочным сетевым диском (volume, delete_on_termination=false — том
#    переживает удаление сервера, из него и делается образ).
# 2. По ssh (root или ubuntu + sudo): docker login реестра, docker pull cg-app:<тег> и
#    cg-session:595.91.07-<тег> (переменная DRIVER ниже), docker logout.
# 3. Каталоги владельца uid 1000 и временный /opt/cloud-gaming/.env с путями install.sh
#    (deploy/worker/install.sh, /srv/cloud-gaming/...), затем сборка шаблона клиента Steam
#    (deploy/worker/build-steam-client.sh, копируется по scp).
# 4. Зачистка следов: cloud-init clean --logs --seed, ключи ssh хоста, authorized_keys, история
#    shell, /opt/cloud-gaming/.env (настоящий install.sh на реальном облачном сервере создаст
#    свой, с собственным кодом подключения и токеном).
# 5. shutdown гостя, ожидание SHUTOFF; удаление сервера (том с delete_on_termination=false
#    переживает это); из тома — образ (os-volume_upload_image), ожидание active.
# 6. Удаление временного (сеть, диск, ssh-ключ, IP) — ловушка EXIT, срабатывает и при ошибке, и
#    по успешному завершению; --keep — оставить для осмотра. Образ — не временный, им ловушка не
#    трогает. В stdout — одна строка, id образа; весь остальной вывод — в stderr.
#
# Сервер существует и стоит денег 10–30 минут (время сборки шаблона Steam). Образ после сборки —
# как обычный образ Selectel, тоже занимает место (тариф за хранение) — старые стоит удалять
# вручную в панели, когда вышел новый релиз.
set -euo pipefail

API="${SEL_API:-https://ru-6.cloud.api.selcloud.ru}"
IDENTITY="${SEL_IDENTITY:-https://cloud.api.selcloud.ru/identity/v3}"
STATE_DIR="${HOME}/.cache/cg-selectel"
EXTERNAL_NET_NAME="external-network"
SSH_PORT="${SSH_PORT:-443}" # как в measure-instance-start.sh: 22 из части сетей закрыт исходящим фильтром
REGISTRY="registry.imtechnologies.ru/gamecrate/imt-cloud-gaming"
FLAVOR="${FLAVOR:-GL10.8-32768-0-1GPU}"
ZONE="${ZONE:-ru-6a}"
DISK_GB="${BUILD_DISK_GB:-60}" # хватает на базовый образ + cg-app + cg-session + шаблон Steam
DRIVER="595.91.07" # версия драйвера базового образа Selectel (задача 11 спеки)

base_image="340a58bb-d9b6-4af4-b2cf-5438b7fbaddb" # Ubuntu 26.04 LTS 64-bit GPU Driver 595 Docker
tag=""
keep=0

usage() {
  cat <<'USAGE'
Использование: deploy/selectel/build-image.sh <тег релиза> [--base-image <id>] [--keep]

Собирает готовый образ диска GPU-воркера (cg-app, cg-session, шаблон клиента Steam внутри) из
базового образа Selectel --base-image (по умолчанию 340a58bb-d9b6-4af4-b2cf-5438b7fbaddb —
Ubuntu 26.04 LTS 64-bit GPU Driver 595 Docker). В stdout печатает одну строку — id готового
образа; всё остальное — в stderr.

  <тег релиза>        версия cg-app/cg-session в реестре, например v0.1.8 или v0.1.8-rc.2
  --base-image <id>   другой базовый образ Selectel (другая версия драйвера/ОС)
  --keep              не удалять временный сервер/сеть/ssh-ключ по завершении (и при ошибке)
  --help              эта справка

Переменные окружения — см. комментарий в начале файла: авторизация Selectel (OS_TOKEN /
SELECTEL_TOKEN / SELECTEL_ACCOUNT_ID+SELECTEL_USERNAME+SELECTEL_PASSWORD, всегда вместе с
SELECTEL_PROJECT_ID) и REGISTRY_USER/REGISTRY_PASS (реестр на чтение).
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
[ -n "$tag" ] || { usage >&2; exit 2; }
[[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-rc\.[0-9]+)?$ ]] ||
  { echo "тег релиза должен быть вида vX.Y.Z или vX.Y.Z-rc.N, а не «${tag}»" >&2; usage >&2; exit 2; }

for bin in curl jq ssh ssh-keygen scp perl; do
  command -v "$bin" >/dev/null || { echo "нужна утилита $bin" >&2; exit 1; }
done
: "${REGISTRY_USER:?нужен REGISTRY_USER (логин в реестр ${REGISTRY%%/*}, только чтение)}"
: "${REGISTRY_PASS:?нужен REGISTRY_PASS}"
mkdir -p "$STATE_DIR"
chmod 700 "$STATE_DIR"

now() { perl -MTime::HiRes=time -e 'printf "%.1f\n", time'; }
log() { printf '[%s] %s\n' "$(date +%H:%M:%S)" "$*" >&2; }
die() { log "ОШИБКА: $*"; exit 1; }
# elapsed_over SEC T0 — true, если now() - T0 больше SEC (для: `cmd || die ...` в циклах ожидания).
elapsed_over() { perl -e "exit(($(now) - $2) > $1 ? 0 : 1)"; }

# --- авторизация (как apps/orchestrator/src/config.ts: SELECTEL_* или готовый токен) -------------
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
  body="$(jq -n --arg a "$SELECTEL_ACCOUNT_ID" --arg u "$SELECTEL_USERNAME" --arg p "$SELECTEL_PASSWORD" \
    --arg pr "$SELECTEL_PROJECT_ID" '{auth:{identity:{methods:["password"],password:{user:{name:$u,
      domain:{name:$a},password:$p}}},scope:{project:{id:$pr}}}}')"
  hdr="$(printf '%s' "$body" | curl -s --http1.1 -D - -o /dev/null -H 'Content-Type: application/json' \
    --data-binary @- "$IDENTITY/auth/tokens")"
  TOKEN="$(printf '%s' "$hdr" | tr -d '\r' | awk -F': ' 'tolower($1)=="x-subject-token"{print $2}')"
  [ -n "$TOKEN" ] || die "Keystone не выдал токен (проверьте SELECTEL_*)"
}

# api METHOD PATH [JSON] — печатает тело ответа; при коде >= 400 — ошибка с телом. Пути — без id
# проекта (volume/v3/volumes, как и compute/network) — см. факты спеки. Nova microversion 2.67,
# как в measure-instance-start.sh (нужна для volume_type в block_device_mapping_v2); для
# volume/image API лишний заголовок безвреден.
api() {
  local method="$1" path="$2" data="${3:-}" out code
  out="$(mktemp)"
  if [ -n "$data" ]; then
    code="$(printf '%s' "$data" | curl -s --http1.1 -o "$out" -w '%{http_code}' -X "$method" \
      -H "X-Auth-Token: $TOKEN" -H 'Content-Type: application/json' \
      -H 'X-OpenStack-Nova-API-Version: 2.67' --data-binary @- "$API/$path")"
  else
    code="$(curl -s --http1.1 -o "$out" -w '%{http_code}' -X "$method" \
      -H "X-Auth-Token: $TOKEN" -H 'X-OpenStack-Nova-API-Version: 2.67' "$API/$path")"
  fi
  if [ "$code" -ge 400 ] || [ "$code" = 000 ]; then
    log "$method $path -> HTTP $code: $(head -c 600 "$out")"
    rm -f "$out"
    return 1
  fi
  cat "$out"
  rm -f "$out"
}

# --- состояние и удаление временного ------------------------------------------------------------
STATE=""
remember() { printf '%s=%s\n' "$1" "$2" >>"$STATE"; }
state_get() { [ -f "$STATE" ] && awk -F= -v k="$1" '$1==k{v=$2} END{print v}' "$STATE"; }

# Срабатывает и при ошибке (set -e, trap EXIT), и по успешному завершению — единственный путь
# удаления временных объектов, кроме --keep. Образ Selectel сюда не входит: он создаётся только
# в самом конце и остаётся всегда. Порядок — как в measure-instance-start.sh: сначала IP и сервер
# (том уже знаем из remember vol, а не выясняем из всё ещё живого сервера), потом сеть.
cleanup() {
  [ -n "$STATE" ] && [ -f "$STATE" ] || return 0
  log "удаление временного ($STATE)"
  local fip server vol router subnet net sg key
  fip="$(state_get fip)"; server="$(state_get server)"; vol="$(state_get vol)"
  router="$(state_get router)"; subnet="$(state_get subnet)"; net="$(state_get net)"
  sg="$(state_get sg)"; key="$(state_get key)"
  [ -n "$fip" ] && { api DELETE "network/v2.0/floatingips/$fip" >/dev/null 2>&1 || true; }
  if [ -n "$server" ]; then
    api DELETE "compute/v2.1/servers/$server" >/dev/null 2>&1 || true
    for _ in $(seq 1 120); do
      api GET "compute/v2.1/servers/$server" >/dev/null 2>&1 || break
      sleep 2
    done
  fi
  if [ -n "$vol" ]; then
    # Если том ещё «uploading» (сборка образа прервана посреди процесса) — DELETE отказывает,
    # ошибка игнорируется: ломать образ, который Glance ещё копирует из тома, нельзя. Такой том
    # останется — требует ручной проверки в панели (см. отчёт задачи).
    for _ in $(seq 1 60); do
      api GET "volume/v3/volumes/$vol" >/dev/null 2>&1 || break
      api DELETE "volume/v3/volumes/$vol" >/dev/null 2>&1 || true
      sleep 3
    done
  fi
  if [ -n "$router" ]; then
    [ -n "$subnet" ] && { api PUT "network/v2.0/routers/$router/remove_router_interface" \
      "{\"subnet_id\":\"$subnet\"}" >/dev/null 2>&1 || true; }
    api DELETE "network/v2.0/routers/$router" >/dev/null 2>&1 || true
  fi
  [ -n "$subnet" ] && { api DELETE "network/v2.0/subnets/$subnet" >/dev/null 2>&1 || true; }
  [ -n "$net" ] && { api DELETE "network/v2.0/networks/$net" >/dev/null 2>&1 || true; }
  [ -n "$sg" ] && { api DELETE "network/v2.0/security-groups/$sg" >/dev/null 2>&1 || true; }
  [ -n "$key" ] && { api DELETE "compute/v2.1/os-keypairs/$key" >/dev/null 2>&1 || true; }
  mv "$STATE" "$STATE.done" 2>/dev/null || true
  log "временное удалено (состояние: $STATE.done)"
}

get_token

ts="$(date +%Y%m%d-%H%M%S)"
NAME="cg-image-build-${tag}-${ts}"
STATE="$STATE_DIR/$NAME.state"
: >"$STATE"
chmod 600 "$STATE"
[ "$keep" = 1 ] || trap cleanup EXIT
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

# user_data: sshd дополнительно слушает $SSH_PORT (часть сетей блокирует исходящий 22) — тот же
# приём, что в measure-instance-start.sh.
user_data="$(cat <<EOF | base64 | tr -d '\n'
#cloud-config
bootcmd:
  - printf 'Port 22\\nPort $SSH_PORT\\n' > /etc/ssh/sshd_config.d/00-cg-port.conf
  - systemctl daemon-reload
  - if systemctl is-enabled -q ssh.socket; then systemctl restart --no-block ssh.socket; else systemctl restart --no-block ssh.service; fi
EOF
)"

# delete_on_termination:false — том переживает удаление сервера (как createServer в
# apps/orchestrator/src/cloud/Selectel.ts): он и станет образом, сервер нам больше не нужен.
server_body="$(jq -n --arg n "$NAME" --arg f "$flavor_id" --arg img "$base_image" --arg z "$ZONE" \
  --arg net "$net" --arg sg "$NAME" --arg ud "$user_data" --argjson disk "$DISK_GB" \
  --arg vt "universal2.$ZONE" \
  '{server:{name:$n,flavorRef:$f,availability_zone:$z,key_name:$n,user_data:$ud,
    networks:[{uuid:$net}],security_groups:[{name:$sg}],
    block_device_mapping_v2:[{boot_index:0,uuid:$img,source_type:"image",destination_type:"volume",
      volume_size:$disk,volume_type:$vt,delete_on_termination:false}]}}')"

server="$(api POST compute/v2.1/servers "$server_body" | jq -r .server.id)"
remember server "$server"
log "сервер $server создаётся из $base_image"

T0="$(now)"
while :; do
  s="$(api GET "compute/v2.1/servers/$server")"
  status="$(jq -r .server.status <<<"$s")"
  [ "$status" = ACTIVE ] && break
  [ "$status" = ERROR ] && die "сервер в ERROR: $(jq -c '.server.fault' <<<"$s")"
  elapsed_over 1200 "$T0" && die "сервер не стал ACTIVE за 20 мин (статус $status)"
  sleep 3
done
log "сервер ACTIVE"

vol="$(api GET "compute/v2.1/servers/$server" |
  jq -r '.server["os-extended-volumes:volumes_attached"][0].id // ""')"
[ -n "$vol" ] || die "у сервера нет загрузочного тома"
remember vol "$vol"

port="$(api GET "network/v2.0/ports?device_id=$server" | jq -r '.ports[0].id')"
fip_json="$(api POST network/v2.0/floatingips \
  "{\"floatingip\":{\"floating_network_id\":\"$ext_net\",\"port_id\":\"$port\"}}")"
fip="$(jq -r .floatingip.id <<<"$fip_json")"
ip="$(jq -r .floatingip.floating_ip_address <<<"$fip_json")"
remember fip "$fip"
log "публичный IP: $ip"

# --- ssh: вход в реестр, образы релиза, каталоги, шаблон клиента Steam, зачистка ------------------
SSH_OPTS=(-i "$KEY" -p "$SSH_PORT" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null
  -o LogLevel=ERROR -o ConnectTimeout=6 -o BatchMode=yes)
user=""
T0="$(now)"
while :; do
  for u in root ubuntu; do
    if ssh "${SSH_OPTS[@]}" "$u@$ip" true 2>/dev/null; then
      user="$u"
      break
    fi
  done
  [ -n "$user" ] && break
  elapsed_over 300 "$T0" && die "ssh не отвечает за 5 мин ($ip:$SSH_PORT)"
  sleep 5
done
R='sudo'; [ "$user" = root ] && R=''
# shellcheck disable=SC2029 # вызывающий передаёт готовую строку команды для удалённой стороны;
# переменные ($R и т. п.) в ней — локальные значения этого скрипта, не секреты.
r() { ssh "${SSH_OPTS[@]}" "$user@$ip" "$@"; }
log "ssh готов: $user@$ip:$SSH_PORT"

APP_IMAGE="$REGISTRY/cg-app:$tag"
SESSION_IMAGE="$REGISTRY/cg-session:$DRIVER-$tag"
log "docker login ${REGISTRY%%/*}"
# shellcheck disable=SC2029 # команда собирается на этой машине нарочно ($R, $REGISTRY_USER —
# локальные значения); сам пароль идёт только через stdin, не в этой строке.
printf '%s' "$REGISTRY_PASS" | r "$R docker login ${REGISTRY%%/*} -u '$REGISTRY_USER' --password-stdin >/dev/null" ||
  die "docker login ${REGISTRY%%/*} не прошёл"
log "docker pull $APP_IMAGE"
r "$R docker pull -q '$APP_IMAGE' >/dev/null" || die "не удалось скачать $APP_IMAGE"
log "docker pull $SESSION_IMAGE"
r "$R docker pull -q '$SESSION_IMAGE' >/dev/null" || die "не удалось скачать $SESSION_IMAGE"
r "$R docker logout ${REGISTRY%%/*} >/dev/null 2>&1 || true"
log "реестр: вышли"

log "каталоги, build-steam-client.sh"
scp -q -P "$SSH_PORT" -i "$KEY" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
  -o LogLevel=ERROR "$(dirname "$0")/../worker/build-steam-client.sh" "$user@$ip:/tmp/build-steam-client.sh"

# Каталоги — как dirs в deploy/worker/install.sh (владелец uid 1000); .env — только несекретные
# значения, нужные build-steam-client.sh (SESSION_IMAGE, GBM_ALLOCATOR_PATH, STEAM_CLIENT_DIR,
# STEAM_CLIENT_PARENT), удаляется в конце — настоящий install.sh на облачном сервере создаст свой.
# Вывод всего блока (в т.ч. самой сборки шаблона) — в stderr: stdout скрипта должен содержать
# только id образа в самом конце.
ssh "${SSH_OPTS[@]}" "$user@$ip" "$R bash -s" -- "$DRIVER" "$SESSION_IMAGE" >&2 <<'REMOTE'
set -euo pipefail
driver="$1"
session_image="$2"
gbm="/usr/lib/x86_64-linux-gnu/libnvidia-allocator.so.${driver}"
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
echo "==> сборка шаблона клиента Steam (10-30 минут)"
bash /opt/cloud-gaming/build-steam-client.sh --env-file /opt/cloud-gaming/.env
echo "==> зачистка следов"
cloud-init clean --logs --seed
rm -f /etc/ssh/ssh_host_*
rm -f /root/.ssh/authorized_keys
rm -f /home/*/.ssh/authorized_keys
rm -f /root/.bash_history
rm -f /home/*/.bash_history
rm -f /opt/cloud-gaming/.env
REMOTE
log "шаблон Steam собран, следы зачищены"

# --- выключение и образ из тома -------------------------------------------------------------------
log "выключение гостя"
# shellcheck disable=SC2029 # $R — локальное значение (sudo или пусто), не секрет.
ssh "${SSH_OPTS[@]}" "$user@$ip" "$R shutdown -h now" >/dev/null 2>&1 || true

T0="$(now)"
while :; do
  status="$(api GET "compute/v2.1/servers/$server" | jq -r .server.status)"
  [ "$status" = SHUTOFF ] && break
  elapsed_over 180 "$T0" && die "сервер не выключился за 3 мин (статус $status)"
  sleep 3
done
log "сервер SHUTOFF"

log "удаление сервера (том $vol остаётся — delete_on_termination=false)"
api DELETE "compute/v2.1/servers/$server" >/dev/null
for _ in $(seq 1 60); do
  api GET "compute/v2.1/servers/$server" >/dev/null 2>&1 || break
  sleep 2
done

T0="$(now)"
while :; do
  vstatus="$(api GET "volume/v3/volumes/$vol" | jq -r .volume.status)"
  [ "$vstatus" = available ] && break
  [ "$vstatus" = error ] && die "том $vol в состоянии error"
  elapsed_over 180 "$T0" && die "том $vol не стал available за 3 мин (статус $vstatus)"
  sleep 3
done
log "том доступен — делаем образ"

IMAGE_NAME="cg-worker-${tag}-${DRIVER}"
upload_body="$(jq -n --arg n "$IMAGE_NAME" \
  '{"os-volume_upload_image":{image_name:$n,disk_format:"qcow2",container_format:"bare"}}')"
image_id="$(api POST "volume/v3/volumes/$vol/action" "$upload_body" |
  jq -r '.["os-volume_upload_image"].image_id // ""')"
[ -n "$image_id" ] || die "Selectel не вернул id образа"
log "образ $image_id ($IMAGE_NAME) собирается"

T0="$(now)"
while :; do
  istatus="$(api GET "image/v2/images/$image_id" | jq -r .status)"
  [ "$istatus" = active ] && break
  [ "$istatus" = killed ] && die "образ $image_id в состоянии killed"
  elapsed_over 1800 "$T0" && die "образ $image_id не стал active за 30 мин (статус $istatus)"
  sleep 10
done
log "образ готов: $image_id ($IMAGE_NAME)"

echo "$image_id"
