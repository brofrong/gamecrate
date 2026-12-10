#!/bin/bash
# Доходят ли входящие SYN до гостя Selectel: tcpdump их видит, а ssh не подключается — режет
# гость; не видит — сеть Selectel. Вывод идёт в последовательную консоль, чтобы работать без
# входящего доступа; только ASCII — консоль Selectel портит остальное.
#   netdiag.sh <tcp-порт> [секунд=900] [ip, с которого стучатся снаружи]
set -u
port="${1:?порт}"
seconds="${2:-900}"
watch="${3:-}"
to_console() {
  local l LC_ALL=C
  while IFS= read -r l; do
    l="${l//[!\ -~]/?}"
    printf 'CGNET %s\n' "$l" >>/root/cg-netdiag.log
    { printf 'CGNET %s\r\n' "$l" >/dev/ttyS0; } 2>/dev/null || true
  done
}
exec > >(to_console) 2>&1

echo "start uptime=$(cut -d' ' -f1 /proc/uptime)"
echo "addr: $(ip -4 -o a | awk '{print $2"="$4}' | tr '\n' ' ') route: $(ip r | awk 'NR==1')"
echo "egress ip: $(curl -s -m 8 https://api.ipify.org || echo NO-INTERNET)"
echo "ufw: $(ufw status 2>/dev/null | head -1 || echo none)"
echo "iptables INPUT: $(iptables -S INPUT 2>/dev/null | tr '\n' ';' || echo none)"
echo "nft tables: $(nft list tables 2>/dev/null | tr '\n' ';' || echo none)"
nft list ruleset 2>/dev/null | grep -Ei 'drop|reject|policy' | head -20 | sed 's/^/nft: /'
have_tcpdump=1
command -v tcpdump >/dev/null 2>&1 || { have_tcpdump=0; echo "no tcpdump"; }

end=$(( $(date +%s) + seconds ))
while [ "$(date +%s)" -lt "$end" ]; do
  listen="$(ss -ltnH "sport = :$port" | wc -l)"
  ssh_state="$(systemctl is-active ssh.socket 2>/dev/null)/$(systemctl is-active ssh.service 2>/dev/null)"
  syn="n/a"; icmp="n/a"; extra=""
  if [ "$have_tcpdump" = 1 ]; then
    cap=/root/cg-netdiag.cap
    timeout 20 tcpdump -ni eth0 -q -tt "tcp port $port and tcp[tcpflags] & tcp-syn != 0" >"$cap" 2>/dev/null
    syn="$(grep -c "\.$port: " "$cap")"
    synack="$(grep -c "\.$port > " "$cap")"
    top="$(grep "\.$port: " "$cap" | awk '{print $3}' | sed 's/\.[0-9]*$//' | sort | uniq -c | sort -rn | head -3 | awk '{printf "%s:%s ", $2, $1}')"
    extra=" synack_out=$synack top_src=[$top]"
    if [ -n "$watch" ]; then
      extra="$extra watch_syn=$(grep -c "IP $watch\.[0-9]* > .*\.$port: " "$cap") watch_synack=$(grep -c "\.$port > $watch\." "$cap")"
    fi
    rm -f "$cap"
    icmp="$(timeout 5 tcpdump -ni eth0 -q "icmp[icmptype] = icmp-echo" 2>/dev/null | wc -l)"
  else
    sleep 20
  fi
  nst="$(nstat -az TcpExtListenOverflows TcpExtListenDrops TcpExtSyncookiesSent TcpExtTCPReqQFullDrop 2>/dev/null | awk 'NR>1{printf "%s=%s ", $1, $2}')"
  echo "t=$(cut -d' ' -f1 /proc/uptime) listen:$port=$listen ssh=$ssh_state syn_in_20s=$syn icmp_in_5s=$icmp$extra $nst"
done
echo "done"
