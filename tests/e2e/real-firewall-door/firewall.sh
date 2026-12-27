#!/bin/bash
# firewall.sh <step> [ports], as root on a throwaway Ubuntu machine: real firewalls and a real Tailscale network, served on
# the machine itself with no account. Its second node, in a network namespace, is the other device.
set -euo pipefail
PARTS=$(cd "$(dirname "$0")" && pwd)
ACT=/usr/share/polkit-1/actions
HEADSCALE=0.29.9
off() { systemctl stop firewalld 2>/dev/null || true; ufw --force disable >/dev/null 2>&1 || true; }
network() {
  curl -fsSL https://tailscale.com/install.sh | sh >/tmp/tailscale-install.log 2>&1 || { tail -20 /tmp/tailscale-install.log; exit 1; }
  curl -fsSL -o /usr/local/bin/headscale "https://github.com/juanfont/headscale/releases/download/v$HEADSCALE/headscale_${HEADSCALE}_linux_$(dpkg --print-architecture)"
  chmod +x /usr/local/bin/headscale
  mkdir -p /etc/headscale /var/lib/headscale; cp "$PARTS/headscale.yaml" /etc/headscale/config.yaml
  ip netns add device
  ip link add door0 type veth peer name door1; ip link set door1 netns device
  ip addr add 10.9.0.1/24 dev door0; ip link set door0 up
  ip -n device addr add 10.9.0.2/24 dev door1; ip -n device link set door1 up; ip -n device link set lo up
  systemd-run --quiet --unit=network-control headscale serve
  for _ in $(seq 30); do headscale users list >/dev/null 2>&1 && break; sleep 1; done
  systemd-run --quiet --unit=network-device ip netns exec device tailscaled --state=mem: --socket=/run/device.sock --port=41700
  headscale users create lab >/dev/null
  local key; key=$(headscale preauthkeys create --user 1 --reusable --expiration 2h | tail -1)
  tailscale up --login-server http://10.9.0.1:8080 --authkey "$key" --accept-dns=false --hostname=studio --timeout 60s
  ip netns exec device tailscale --socket=/run/device.sock up --login-server http://10.9.0.1:8080 --authkey "$key" --accept-dns=false --hostname=device --timeout 60s
  local at; at=$(tailscale ip -4)
  for _ in $(seq 30); do ip netns exec device tailscale --socket=/run/device.sock ping -c 1 --until-direct=false "$at" >/tmp/first-ping 2>&1 && break; sleep 1; done
  cat /tmp/first-ping
}
# This computer's plain page at its Tailscale address, which the other device must get while no firewall is on.
plain() {
  local at code; at=$(tailscale ip -4)
  systemctl is-active --quiet plain-page || { mkdir -p /tmp/plain; systemd-run --quiet --collect --unit=plain-page python3 -m http.server 47999 --bind "$at" --directory /tmp/plain; }
  for _ in $(seq 10); do
    code=$(ip netns exec device curl -s -o /dev/null -m 5 -w '%{http_code}' "http://$at:47999/" || true)
    [ "$code" = 200 ] && { echo "with no firewall on, the other device gets a plain page: $code"; return; }
    sleep 1
  done
  echo "with no firewall on, the other device gets no plain page: $code"; diagnose; exit 1
}
# The Tailscale app itself answers a TSMP ping, so it says whether the network carries traffic whatever a firewall does.
# With no relay between the two, the first packets after a quiet minute can be lost, and the next try comes 5 seconds on.
reach() {
  local at; at=$(tailscale ip -4)
  for n in $(seq 60); do
    ip netns exec device tailscale --socket=/run/device.sock ping --tsmp -c 1 --timeout 2s "$at" >/tmp/reach 2>&1 && { echo "the Tailscale network carries traffic at try $n: $(tail -1 /tmp/reach)"; return; }
    sleep 1
  done
  echo "the Tailscale network carries no traffic: $(tail -2 /tmp/reach)"; diagnose; exit 1
}
diagnose() {
  local at; at=$(tailscale ip -4)
  set +e
  echo "== this computer's peers"; tailscale status 2>&1 | head -12
  echo "== the other device's peers"; ip netns exec device tailscale --socket=/run/device.sock status 2>&1 | head -12
  echo "== the other device's routes"; ip netns exec device ip rule; ip -n device route show table 52
  echo "== listening"; ss -ltnp | grep -E ':(47623|47624|47999) '
  echo "== zones"; firewall-cmd --get-active-zones 2>&1
  echo "== packet rules"; nft list ruleset 2>&1 | grep -nE 'hook input|door0|tailscale0|4762[34]|41641|reject|invalid' | head -60
  echo "== packets while the other device dials 47999 and 47624"
  timeout 14 tcpdump -lni any 'tcp portrange 47623-47999 or udp port 41641 or icmp' >/tmp/packets 2>&1 & sleep 1
  for p in 47999 47624; do ip netns exec device curl -svk -o /dev/null -m 6 "http://$at:$p/" 2>&1 | grep '^\*' | head -5; done
  wait $!; head -60 /tmp/packets
  echo "== what Tailscale wrote, here and there"; journalctl -u tailscaled -n 25 --no-pager -o cat; journalctl -u network-device -n 25 --no-pager -o cat
  set -e
}
# What the kernel's INPUT chain holds, as iptables and nft print it; Tailscale writes its rules with either.
chain() { iptables -S INPUT 2>&1; nft list chain ip filter INPUT 2>&1 || true; }
case "$1" in
  setup)
    export DEBIAN_FRONTEND=noninteractive
    command -v firewall-cmd >/dev/null && command -v ufw >/dev/null || (apt-get update && apt-get install -y firewalld ufw iptables curl tcpdump python3-dbus python3-gi polkitd) >/tmp/apt.log 2>&1 || { tail -20 /tmp/apt.log; exit 1; }
    off
    id person >/dev/null 2>&1 || useradd -m -s /bin/bash -G sudo person
    ip netns list | grep -q '^device' || network
    tailscale set --netfilter-mode=on
    # The wire the test's Tailscale network runs over; only what comes out of tailscale0 is for a firewall to judge.
    firewall-offline-cmd --zone=trusted --query-interface=door0 >/dev/null || firewall-offline-cmd --zone=trusted --add-interface=door0
    reach; plain
    . /etc/os-release; echo "$PRETTY_NAME, Tailscale $(tailscale version | head -1), firewalld $(dpkg-query -W -f '${Version}' firewalld), $(ufw version | head -1), $(pkcheck --version)"
    ;;
  rules) # Tailscale's own packet rules: on, as it sets them, nodivert, or off
    # Tailscale writes them again only when the mode changes, and a firewall started since may have cleared them.
    tailscale set --netfilter-mode=off 2>&1; sleep 1
    tailscale set --netfilter-mode="$2" 2>&1; sleep 2
    echo "NetfilterMode $(tailscale debug prefs | grep -o '"NetfilterMode": [0-9]*' | grep -o '[0-9]*$'); the INPUT chain:"; chain
    if [ "$2" = on ]; then chain | grep -q ts-input; else ! chain | grep -q ts-input; fi
    ;;
  shipped-policy) # the one Ubuntu's package picks, which asks for an administrator's password
    off; systemctl start firewalld
    grep -A8 'FirewallD1.config.info"' $ACT/org.fedoraproject.FirewallD1.policy | grep allow_
    ;;
  firewalld) # its desktop policy, from the same package, letting in the ports named
    off
    rm -f $ACT/org.fedoraproject.FirewallD1.policy
    cp $ACT/org.fedoraproject.FirewallD1.desktop.policy.choice $ACT/org.fedoraproject.FirewallD1.policy
    systemctl restart polkit; systemctl start firewalld; sleep 2
    for p in 47623 47624; do firewall-cmd --quiet --permanent --remove-port=$p/tcp || true; done
    for p in ${2:-}; do firewall-cmd --quiet --permanent --add-port=$p/tcp; done
    firewall-cmd --quiet --reload
    echo "firewalld in zone $(firewall-cmd --get-default-zone), tailscale0 in $(firewall-cmd --get-zone-of-interface=tailscale0 2>/dev/null || echo the default zone), lets in: $(firewall-cmd --list-ports); door0 in $(firewall-cmd --get-zone-of-interface=door0)"
    [ "$(firewall-cmd --get-zone-of-interface=door0)" = trusted ]
    echo "with firewalld running, the INPUT chain:"; chain; chain | grep -q ts-input
    ;;
  ufw)
    off
    ufw --force reset >/dev/null; ufw allow 22/tcp >/dev/null; ufw allow in on door0 >/dev/null
    for p in ${2:-}; do ufw allow "$p/tcp" >/dev/null; done
    ufw --force enable >/dev/null; ufw status
    ;;
  reach) reach ;;
  diagnose) diagnose ;;
  off) off ;;
esac
