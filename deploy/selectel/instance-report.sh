#!/bin/bash
# Отчёт нового GPU-сервера о себе — запускается на сервере из cloud-init (runcmd через systemd-run),
# его кладёт туда measure-instance-start.sh. Пишет строки с префиксом CGREP в последовательную
# консоль (/dev/ttyS0): их читают через API (os-getConsoleOutput), так что замер не зависит от
# входящего доступа к серверу. Консоль Selectel портит не-ASCII, поэтому вывод — только ASCII.
# Формат строк:
#   stage <unix-время> <ключ>  — момент стадии (часы сервера синхронизированы по NTP);
#   info <текст>               — сведения;
#   done                       — отчёт закончен.
# Консоль открывается заново на каждую строку: agetty на ttyS0 делает vhangup, и долго открытый
# дескриптор умирает (поэтому cloud-init ещё и маскирует serial-getty@ttyS0).
#
#   instance-report.sh [секунд-на-steam=120]
set -u
steam_seconds="${1:-120}"
to_console() {
  local l LC_ALL=C
  while IFS= read -r l; do
    l="${l//[!\ -~]/?}"
    printf 'CGREP %s\n' "$l" >>/root/cg-report.log
    { printf 'CGREP %s\r\n' "$l" >/dev/ttyS0; } 2>/dev/null || true
  done
}
exec > >(to_console) 2>&1

stage() { echo "stage $(date +%s.%N) $*"; }
info() { echo "info $*"; }

echo "stage $(date -d "$(uptime -s)" +%s) kernel"
stage runcmd
info "os: $(. /etc/os-release; echo "$PRETTY_NAME"), kernel $(uname -r)"
info "listen tcp: $(ss -ltnH | awk '{print $4}' | sort -u | tr '\n' ' ')"
info "addr: $(ip -4 -o a | awk '{print $2"="$4}' | tr '\n' ' ') route: $(ip r | awk 'NR==1')"
info "egress ip: $(curl -s -m 8 https://api.ipify.org || echo NO-INTERNET)"

until nvidia-smi -L >/dev/null 2>&1; do sleep 1; done
stage nvidia
until docker info >/dev/null 2>&1; do sleep 1; done
stage docker

info "CPU: $(lscpu | awk -F: '/Model name/{gsub(/^ +/,"",$2); print $2; exit}') x $(nproc)"
info "MHz: $(lscpu | awk -F: '/CPU max MHz|CPU MHz/{gsub(/^ +/,"",$2); printf "%s=%s ", $1, $2}') cpuinfo: $(awk -F: '/cpu MHz/{print $2; exit}' /proc/cpuinfo)"
info "ram: $(free -g | awk '/Mem:/{print $2" GB"}'), disk: $(df -h / | awk 'NR==2{print $2" total, "$4" free"}')"
info "GPU: $(nvidia-smi --query-gpu=name,driver_version,memory.total,pstate --format=csv,noheader)"
info "nvidia_drm modeset=$(cat /sys/module/nvidia_drm/parameters/modeset 2>/dev/null || echo none), nvidia-ctk: $(nvidia-ctk --version 2>/dev/null | head -1 || echo none)"
info "libnvidia-allocator: $(ls /usr/lib/x86_64-linux-gnu/libnvidia-allocator.so.* 2>/dev/null | head -1 || echo none)"
info "docker $(docker version -f '{{.Server.Version}}' 2>/dev/null), runtimes: $(docker info -f '{{range $k, $v := .Runtimes}}{{$k}} {{end}}' 2>/dev/null)"
info "sha256 1 thread (openssl speed 16KB blocks, KB/s): $(openssl speed -seconds 3 -bytes 16384 sha256 2>/dev/null | awk '/^sha256/{print $2}')"
info "disk write 2GB direct: $(dd if=/dev/zero of=/root/cg-dd bs=1M count=2048 oflag=direct 2>&1 | tail -1 | awk -F, '{print $NF}')"
info "disk read 2GB direct: $(dd if=/root/cg-dd of=/dev/null bs=1M iflag=direct 2>&1 | tail -1 | awk -F, '{print $NF}')"
rm -f /root/cg-dd

# Скорость скачивания из интернета — драйвер NVIDIA 550 (~300 МБ, CDN NVIDIA).
nv="https://us.download.nvidia.com/XFree86/Linux-x86_64/550.163.01/NVIDIA-Linux-x86_64-550.163.01.run"
info "nvidia cdn download: $(curl -s -o /dev/null -m 120 -w '%{size_download} bytes in %{time_total} s, %{speed_download} B/s' "$nv")"

# Steam: steamcmd, анонимная загрузка выделенного сервера TF2 (app 232250, ~10 ГБ).
if [ "$steam_seconds" -gt 0 ]; then
  export DEBIAN_FRONTEND=noninteractive
  dpkg --add-architecture i386 >/dev/null 2>&1 || true
  (apt-get update -qq && apt-get install -y -qq lib32gcc-s1) >/dev/null 2>&1 || info "apt lib32gcc-s1 failed"
  mkdir -p /root/steamcmd && cd /root/steamcmd || exit 1
  curl -fsSL https://steamcdn-a.akamaihd.net/client/installer/steamcmd_linux.tar.gz | tar xz
  ./steamcmd.sh +quit >/dev/null 2>&1 || true
  stage steamcmd
  (timeout "$steam_seconds" ./steamcmd.sh +force_install_dir /root/st +login anonymous \
    +app_update 232250 +quit >/root/steamcmd.log 2>&1 || true) &
  samples=""
  for _ in $(seq 1 $((steam_seconds / 10))); do
    sleep 10
    b=$(du -sb /root/st 2>/dev/null | awk '{print $1}')
    samples="$samples $(( ${b:-0} / 1048576 ))"
  done
  wait
  info "steam MB on disk every 10 s:${samples}"
  info "steamcmd: $(grep -a -E 'Update state|Error|ERROR|Success' /root/steamcmd.log | tail -2 | tr '\n' ' ')"
fi
echo "done"
