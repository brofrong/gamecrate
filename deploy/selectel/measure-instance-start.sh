#!/usr/bin/env bash
# Замер запуска GPU-сервера в облаке Selectel (OpenStack, регион ru-6): сколько секунд проходит от
# запроса «создать сервер» до готовности машины (ssh, драйвер NVIDIA, docker), сколько идёт
# скачивание образа сессии и с какой скоростью качает Steam. Нужен для автомасштабирования
# воркеров: сколько игроку ждать, пока поднимается новый сервер.
#
#   OS_TOKEN_FILE=~/.cache/cg-selectel/token ./deploy/selectel/measure-instance-start.sh [--yes]
#     [--flavor GL10.8-32768-0-1GPU] [--image <id>] [--zone ru-6a] [--disk 100] [--keep]
#     [--no-pull] [--no-steam] [--steam-seconds 120]
#   ./deploy/selectel/measure-instance-start.sh --cleanup <файл-состояния>
#
# Авторизация (одно из):
# - OS_TOKEN / OS_TOKEN_FILE — готовый X-Auth-Token проекта (например, из сессии панели
#   my.selectel.ru: живёт ~24 ч);
# - SEL_ACCOUNT (номер аккаунта), SEL_USER, SEL_PASSWORD (сервисный пользователь), SEL_PROJECT_ID —
#   скрипт сам получит токен в Keystone (cloud.api.selcloud.ru/identity/v3).
# Для замера скачивания образа сессии — REGISTRY_USER и REGISTRY_PASS (read-токен реестра);
# пароль уходит на сервер через stdin ssh, не в аргументах.
#
# Что делает:
# 1. Печатает цену конфигурации в ₽/ч (по прайсу на 2026-12) и без --yes спрашивает подтверждение.
# 2. Создаёт инфраструктуру с префиксом cg-measure-<время>: ssh-ключ (генерируется локально в
#    ~/.cache/cg-selectel/), сеть 10.77.0.0/24, роутер во внешнюю сеть, группу безопасности
#    (входящие: ssh и icmp). Это делается один раз и для автомасштабирования, поэтому время
#    печатается отдельно.
# 3. Создаёт сервер с загрузочным сетевым диском из образа (GL-флейворы без локального диска),
#    вешает публичный IP и отмечает стадии от запроса на создание: ACTIVE, IP, ssh, cloud-init,
#    nvidia-smi, docker; затем — сведения о CPU/GPU/драйвере, запись на диск, docker pull образа
#    сессии, скорость Steam (steamcmd, анонимная загрузка выделенного сервера TF2, app 232250).
# 4. Удаляет всё созданное (и замеряет время удаления сервера), если не задан --keep.
#    Список созданного пишется в файл состояния; если скрипт прервался — `--cleanup <файл>`.
#
# Сервер стоит денег, пока существует: замер целиком — 15–25 минут.
set -euo pipefail

API="${SEL_API:-https://ru-6.cloud.api.selcloud.ru}"
IDENTITY="${SEL_IDENTITY:-https://cloud.api.selcloud.ru/identity/v3}"
STATE_DIR="${HOME}/.cache/cg-selectel"
EXTERNAL_NET_NAME="external-network"
SSH_PORT="${SSH_PORT:-443}" # 22 из части сетей закрыт исходящим фильтром; sshd слушает оба
REGISTRY="registry.imtechnologies.ru/gamecrate/imt-cloud-gaming"
SESSION_IMAGE="${SESSION_IMAGE:-${REGISTRY}/cg-session:550.163.01-v0.1.7}"

flavor="GL10.8-32768-0-1GPU"
image="340a58bb-d9b6-4af4-b2cf-5438b7fbaddb" # Ubuntu 26.04 LTS 64-bit GPU Driver 595 Docker
zone="ru-6a"
disk=100
keep=0
yes=0
do_pull=1
do_steam=1
steam_seconds=120
cleanup_file=""

while [ $# -gt 0 ]; do
  case "$1" in
    --flavor) flavor="$2"; shift 2 ;;
    --image) image="$2"; shift 2 ;;
    --zone) zone="$2"; shift 2 ;;
    --disk) disk="$2"; shift 2 ;;
    --keep) keep=1; shift ;;
    --yes) yes=1; shift ;;
    --no-pull) do_pull=0; shift ;;
    --no-steam) do_steam=0; shift ;;
    --steam-seconds) steam_seconds="$2"; shift 2 ;;
    --cleanup) cleanup_file="$2"; shift 2 ;;
    *) echo "неизвестный аргумент: $1" >&2; exit 2 ;;
  esac
done

for bin in curl jq ssh ssh-keygen perl nc; do
  command -v "$bin" >/dev/null || { echo "нужна утилита $bin" >&2; exit 1; }
done
mkdir -p "$STATE_DIR"; chmod 700 "$STATE_DIR"

now() { perl -MTime::HiRes=time -e 'printf "%.1f\n", time'; }
log() { printf '[%s] %s\n' "$(date +%H:%M:%S)" "$*" >&2; }
die() { log "ОШИБКА: $*"; exit 1; }

# --- авторизация --------------------------------------------------------------------------------
TOKEN=""
get_token() {
  if [ -n "${OS_TOKEN:-}" ]; then TOKEN="$OS_TOKEN"; return; fi
  if [ -n "${OS_TOKEN_FILE:-}" ]; then TOKEN="$(cat "$OS_TOKEN_FILE")"; return; fi
  : "${SEL_ACCOUNT:?нужен OS_TOKEN, OS_TOKEN_FILE или SEL_ACCOUNT/SEL_USER/SEL_PASSWORD/SEL_PROJECT_ID}"
  : "${SEL_USER:?}" "${SEL_PASSWORD:?}" "${SEL_PROJECT_ID:?}"
  local body hdr
  body="$(jq -n --arg a "$SEL_ACCOUNT" --arg u "$SEL_USER" --arg p "$SEL_PASSWORD" --arg pr "$SEL_PROJECT_ID" \
    '{auth:{identity:{methods:["password"],password:{user:{name:$u,domain:{name:$a},password:$p}}},
      scope:{project:{id:$pr}}}}')"
  hdr="$(printf '%s' "$body" | curl -s --http1.1 -D - -o /dev/null -H 'Content-Type: application/json' \
    --data-binary @- "$IDENTITY/auth/tokens")"
  TOKEN="$(printf '%s' "$hdr" | tr -d '\r' | awk -F': ' 'tolower($1)=="x-subject-token"{print $2}')"
  [ -n "$TOKEN" ] || die "Keystone не выдал токен (проверьте SEL_*)"
}

# api METHOD PATH [JSON] — печатает тело ответа; при коде >= 400 — ошибка с телом.
# Nova 2.67 — для volume_type в block_device_mapping_v2.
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
    rm -f "$out"; return 1
  fi
  cat "$out"; rm -f "$out"
}

# --- состояние и удаление -----------------------------------------------------------------------
STATE=""
remember() { printf '%s=%s\n' "$1" "$2" >>"$STATE"; }
state_get() { [ -f "$STATE" ] && awk -F= -v k="$1" '$1==k{v=$2} END{print v}' "$STATE"; }

cleanup() {
  [ -n "$STATE" ] && [ -f "$STATE" ] || return 0
  log "удаление ресурсов из $STATE"
  local fip server router subnet net sg key vol t0 i
  fip="$(state_get fip)"; server="$(state_get server)"; router="$(state_get router)"
  subnet="$(state_get subnet)"; net="$(state_get net)"; sg="$(state_get sg)"; key="$(state_get key)"
  [ -n "$fip" ] && { api DELETE "network/v2.0/floatingips/$fip" >/dev/null || true; }
  if [ -n "$server" ]; then
    vol="$(api GET "compute/v2.1/servers/$server" 2>/dev/null |
      jq -r '.server["os-extended-volumes:volumes_attached"][]?.id' || true)"
    t0="$(now)"
    api DELETE "compute/v2.1/servers/$server" >/dev/null || true
    for i in $(seq 1 120); do
      api GET "compute/v2.1/servers/$server" >/dev/null 2>&1 || break
      sleep 2
    done
    log "сервер удалён за $(perl -e "printf '%.1f', $(now) - $t0") с"
    for v in $vol; do # delete_on_termination=true, но проверяем
      for i in $(seq 1 30); do
        api GET "volume/v3/volumes/$v" >/dev/null 2>&1 || break
        [ "$i" = 1 ] && log "диск $v ещё есть — удаляю"
        api DELETE "volume/v3/volumes/$v" >/dev/null 2>&1 || true
        sleep 3
      done
    done
  fi
  if [ -n "$router" ]; then
    [ -n "$subnet" ] && { api PUT "network/v2.0/routers/$router/remove_router_interface" \
      "{\"subnet_id\":\"$subnet\"}" >/dev/null || true; }
    api DELETE "network/v2.0/routers/$router" >/dev/null || true
  fi
  [ -n "$subnet" ] && { api DELETE "network/v2.0/subnets/$subnet" >/dev/null || true; }
  [ -n "$net" ] && { api DELETE "network/v2.0/networks/$net" >/dev/null || true; }
  [ -n "$sg" ] && { api DELETE "network/v2.0/security-groups/$sg" >/dev/null || true; }
  [ -n "$key" ] && { api DELETE "compute/v2.1/os-keypairs/$key" >/dev/null || true; }
  mv "$STATE" "$STATE.done"
  log "готово, состояние: $STATE.done"
}

get_token
if [ -n "$cleanup_file" ]; then
  STATE="$cleanup_file"; cleanup; exit 0
fi

# --- цена ---------------------------------------------------------------------------------------
flavor_json="$(api GET "compute/v2.1/flavors/detail" |
  jq --arg n "$flavor" '[.flavors[] | select(.name == $n)][0]')"
[ "$flavor_json" != null ] || die "нет флейвора $flavor"
flavor_id="$(jq -r .id <<<"$flavor_json")"
vcpus="$(jq -r .vcpus <<<"$flavor_json")"
ram_gb="$(jq -r '.ram / 1024' <<<"$flavor_json")"
gpus="$(sed -E 's/.*-([0-9]+)GPU$/\1/' <<<"$flavor")"
# Месячный прайс Selectel (ru-6, 2026-12), час = месяц / 730: RTX 4090, vCPU, ГБ RAM, ГБ
# universal2, публичный IP, роутер.
price="$(perl -e "printf '%.1f', (55040.83*$gpus + 735*$vcpus + 267*$ram_gb + 10.5*$disk + 189.57 + 200)/730")"
log "конфигурация: $flavor ($vcpus vCPU, $ram_gb ГБ, ${gpus}× RTX 4090), диск $disk ГБ universal2, $zone"
log "оценка цены: ~$price ₽/ч, пока сервер существует (тарификация Selectel — по факту потребления)"
if [ "$yes" != 1 ]; then
  printf 'Создать? [y/N] ' >&2; read -r ans; [ "$ans" = y ] || exit 1
fi

ts="$(date +%Y%m%d-%H%M%S)"
NAME="cg-measure-$ts"
STATE="$STATE_DIR/$NAME.state"; : >"$STATE"; chmod 600 "$STATE"
[ "$keep" = 1 ] || trap cleanup EXIT
trap 'exit 130' INT TERM

# --- инфраструктура -----------------------------------------------------------------------------
T_INFRA="$(now)"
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
  "{\"security_group\":{\"name\":\"$NAME\",\"description\":\"cg measure\"}}" | jq -r .security_group.id)"
remember sg "$sg"
for rule in '"protocol":"tcp","port_range_min":22,"port_range_max":22' \
  "\"protocol\":\"tcp\",\"port_range_min\":$SSH_PORT,\"port_range_max\":$SSH_PORT" '"protocol":"icmp"'; do
  api POST network/v2.0/security-group-rules "{\"security_group_rule\":{\"security_group_id\":\"$sg\",
    \"direction\":\"ingress\",\"ethertype\":\"IPv4\",\"remote_ip_prefix\":\"0.0.0.0/0\",$rule}}" >/dev/null
done
infra_s="$(perl -e "printf '%.1f', $(now) - $T_INFRA")"
log "инфраструктура готова за $infra_s с"

# --- сервер -------------------------------------------------------------------------------------
# user_data: sshd дополнительно слушает $SSH_PORT (bootcmd — в начале загрузки; в Ubuntu 26.04 sshd
# запускается через ssh.socket, порты берутся из sshd_config при daemon-reload); runcmd запускает
# instance-report.sh — отчёт сервера о себе в последовательную консоль (см. этот файл).
report_b64="$(base64 <"$(dirname "$0")/instance-report.sh" | tr -d '\n')"
steam_arg="$steam_seconds"; [ "$do_steam" = 1 ] || steam_arg=0
user_data="$(cat <<EOF | base64 | tr -d '\n'
#cloud-config
write_files:
  - path: /root/cg-report.sh
    permissions: '0755'
    encoding: b64
    content: $report_b64
bootcmd:
  - systemctl mask --runtime --now serial-getty@ttyS0.service
  - printf 'Port 22\\nPort $SSH_PORT\\n' > /etc/ssh/sshd_config.d/00-cg-port.conf
  - systemctl daemon-reload
  - if systemctl is-enabled -q ssh.socket; then systemctl restart --no-block ssh.socket; else systemctl restart --no-block ssh.service; fi
runcmd:
  - systemd-run --unit cg-report /root/cg-report.sh $steam_arg
EOF
)"
server_body="$(jq -n --arg n "$NAME" --arg f "$flavor_id" --arg img "$image" --arg z "$zone" \
  --arg net "$net" --arg sg "$NAME" --arg ud "$user_data" --argjson disk "$disk" --arg vt "universal2.$zone" \
  '{server:{name:$n,flavorRef:$f,availability_zone:$z,key_name:$n,user_data:$ud,
    networks:[{uuid:$net}],security_groups:[{name:$sg}],
    block_device_mapping_v2:[{boot_index:0,uuid:$img,source_type:"image",destination_type:"volume",
      volume_size:$disk,volume_type:$vt,delete_on_termination:true}]}}')"

T0="$(now)"
el() { perl -e "printf '%.1f', $(now) - $T0"; }
STAGES=""
stage() { STAGES="${STAGES}$(printf '%-34s %7s с' "$1" "$(el)")"$'\n'; log "$1: $(el) с"; }

server="$(api POST compute/v2.1/servers "$server_body" | jq -r .server.id)"
remember server "$server"
stage "запрос принят (POST /servers)"

status=""; last_task=""
while :; do
  s="$(api GET "compute/v2.1/servers/$server")"
  status="$(jq -r .server.status <<<"$s")"
  task="$(jq -r '.server["OS-EXT-STS:task_state"] // "-"' <<<"$s")"
  if [ "$task" != "$last_task" ]; then log "  статус $status, задача $task ($(el) с)"; last_task="$task"; fi
  [ "$status" = ACTIVE ] && break
  [ "$status" = ERROR ] && die "сервер в ERROR: $(jq -c '.server.fault' <<<"$s")"
  perl -e "exit 1 if $(now) - $T0 > 1200" || die "сервер не стал ACTIVE за 20 мин"
  sleep 2
done
stage "сервер ACTIVE"

port="$(api GET "network/v2.0/ports?device_id=$server" | jq -r '.ports[0].id')"
fip_json="$(api POST network/v2.0/floatingips \
  "{\"floatingip\":{\"floating_network_id\":\"$ext_net\",\"port_id\":\"$port\"}}")"
fip="$(jq -r .floatingip.id <<<"$fip_json")"; ip="$(jq -r .floatingip.floating_ip_address <<<"$fip_json")"
remember fip "$fip"
stage "публичный IP ($ip)"

# Отчёт сервера читается из консоли; параллельно — проверка входящего доступа снаружи (TCP
# $SSH_PORT). Строки «stage <unix-время> <название>» переводятся в секунды от запроса на создание.
console_out() {
  api POST "compute/v2.1/servers/$server/action" '{"os-getConsoleOutput":{"length":3000}}' |
    jq -r .output | tr -d '\r' || true
}
stage_at() { # stage_at <unix-время сервера> <ключ стадии из instance-report.sh>
  local s name
  s="$(perl -e "printf '%.1f', $1 - $T0")"
  case "$2" in
    kernel) name="ядро загружено" ;;
    runcmd) name="cloud-init дошёл до runcmd" ;;
    nvidia) name="nvidia-smi работает" ;;
    docker) name="docker работает" ;;
    steamcmd) name="steamcmd установлен" ;;
    *) name="$2" ;;
  esac
  set -- "$1" "$name"
  STAGES="${STAGES}$(printf '%-34s %7s с' "$2" "$s")"$'\n'; log "$2: $s с (по часам сервера)"
}
INFO=""; seen=0; tcp=0
while :; do
  if [ "$tcp" = 0 ] && nc -z -G 3 "$ip" "$SSH_PORT" >/dev/null 2>&1; then
    tcp=1; stage "снаружи открыт TCP $SSH_PORT"
  fi
  lines="$(console_out | { grep -a -o 'CGREP .*' || true; } | sed 's/^CGREP //')"
  n="$(printf '%s\n' "$lines" | grep -c . || true)"
  if [ "$n" -gt "$seen" ]; then
    while IFS= read -r l; do
      case "$l" in
        stage\ *) set -- $l; at="$2"; shift 2; stage_at "$at" "$*" ;;
        info\ *) INFO="${INFO}${l#info }"$'\n'; log "  ${l#info }" ;;
      esac
    done < <(printf '%s\n' "$lines" | sed -n "$((seen + 1)),\$p")
    seen="$n"
  fi
  printf '%s\n' "$lines" | grep -qx "done" && break
  perl -e "exit 1 if $(now) - $T0 > 900" || { log "хвост консоли:"; console_out | tail -40 >&2; die "отчёт сервера не закончился за 15 мин"; }
  sleep 10
done
[ "$tcp" = 1 ] || log "снаружи TCP $SSH_PORT так и не открылся (входящий доступ к серверу не работает)"

# --- образ сессии (нужен ssh) -------------------------------------------------------------------
pull_line="пропущено"
if [ "$do_pull" = 1 ] && [ "$tcp" = 1 ] && [ -n "${REGISTRY_USER:-}" ] && [ -n "${REGISTRY_PASS:-}" ]; then
  SSH_OPTS=(-i "$KEY" -p "$SSH_PORT" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null
    -o LogLevel=ERROR -o ConnectTimeout=6 -o BatchMode=yes)
  user=""
  for u in root ubuntu; do ssh "${SSH_OPTS[@]}" "$u@$ip" true 2>/dev/null && { user="$u"; break; }; done
  if [ -n "$user" ]; then
    R='sudo'; [ "$user" = root ] && R=''
    r() { ssh "${SSH_OPTS[@]}" "$user@$ip" "$@"; }
    printf '%s' "$REGISTRY_PASS" | r "$R docker login ${REGISTRY%%/*} -u '$REGISTRY_USER' --password-stdin >/dev/null"
    tp="$(now)"
    if r "$R docker pull -q '$SESSION_IMAGE' >/dev/null"; then
      pull_s="$(perl -e "printf '%.1f', $(now) - $tp")"
      size="$(r "$R docker image inspect -f '{{.Size}}' '$SESSION_IMAGE'")"
      pull_line="$(perl -e "printf '%.1f с, %.2f ГБ распаковано', $pull_s, $size/1e9")"
    else
      pull_line="ошибка docker pull"
    fi
    r "$R docker logout ${REGISTRY%%/*} >/dev/null 2>&1 || true"
    log "docker pull: $pull_line"
  else
    pull_line="ssh не пускает ($SSH_PORT открыт)"
  fi
fi

# --- итог ---------------------------------------------------------------------------------------
cat >&2 <<EOF

===== $NAME: $flavor, $zone, диск $disk ГБ =====
инфраструктура (один раз): $infra_s с
от запроса на создание:
$STAGES
docker pull образа сессии:  $pull_line
$INFO
EOF
