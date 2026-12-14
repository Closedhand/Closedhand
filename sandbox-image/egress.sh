#!/bin/bash
# The sandbox computer's way out, in Docker: the internet, and of everything
# private only Closedhand's own gateway (GATEWAY_URL) and the name server;
# never this computer's local network, the database, other containers or a
# cloud's metadata service. The Mac's sandbox computer keeps the same rules
# in its VM (desktop/workspace/guest/init.sh).
#
# entrypoint.sh runs this as root before anything else starts. It needs
# NET_ADMIN (docker-compose.yml cap_add), which entrypoint.sh gives up straight
# after. Where the rules can't be set (no NET_ADMIN, as on Railway) it says so
# and the sandbox computer starts as it did before.
set -u
CHAIN=CLOSEDHAND_EGRESS
PRIVATE4="0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.0.0.0/24 192.168.0.0/16 198.18.0.0/15 224.0.0.0/4 240.0.0.0/4"
PRIVATE6="fc00::/7 fe80::/10 fec0::/10 ff00::/8"

say() { echo "[egress] $*" >&2; }

# The first of these that works here: nftables' iptables, or the older one.
pick() { for c in "$@"; do if command -v "$c" >/dev/null 2>&1 && "$c" -w -L OUTPUT -n >/dev/null 2>&1; then echo "$c"; return 0; fi; done; return 1; }

# The gateway's host and port, from GATEWAY_URL (http://bot:3000, or a bare
# 10.0.0.5:3000, or [fd12::1]:3000).
gateway="${GATEWAY_URL:-}"
case "$gateway" in *://*) ;; ?*) gateway="http://$gateway" ;; esac
scheme="${gateway%%://*}"
hostport="${gateway#*://}"; hostport="${hostport%%/*}"
case "$hostport" in
  \[*\]:*) host="${hostport%%]*}"; host="${host#\[}"; port="${hostport##*]:}" ;;
  \[*\]) host="${hostport#\[}"; host="${host%]}"; port="" ;;
  *:*) host="${hostport%:*}"; port="${hostport##*:}" ;;
  *) host="$hostport"; port="" ;;
esac
[ -n "$port" ] || { [ "$scheme" = https ] && port=443 || port=80; }
case "$port" in ''|*[!0-9]*) port="" ;; esac

# Where the gateway is: the whole network it is on when this computer is on
# it too (a container's address there can change when it is made again), or
# just its address when it is further away.
gateway_nets() { # 4 or 6
  local family=$1 addr dev cidr
  [ -n "$host" ] && [ -n "$port" ] || return 0
  for addr in $(getent ahosts "$host" 2>/dev/null | awk '{ print $1 }' | sort -u); do
    case "$addr" in *:*) [ "$family" = 6 ] || continue ;; *) [ "$family" = 4 ] || continue ;; esac
    local route; route=$(ip -o -"$family" route get "$addr" 2>/dev/null) || continue
    if printf '%s' "$route" | grep -q ' via '; then
      [ "$family" = 4 ] && echo "$addr/32" || echo "$addr/128"
      continue
    fi
    dev=$(printf '%s' "$route" | sed -n 's/.* dev \([^ ]*\).*/\1/p')
    cidr=$(ip -o -"$family" addr show dev "$dev" scope global 2>/dev/null | awk '{ print $4; exit }')
    if [ -n "$cidr" ]; then
      python3 -c 'import ipaddress, sys; print(ipaddress.ip_interface(sys.argv[1]).network)' "$cidr"
    else
      [ "$family" = 4 ] && echo "$addr/32" || echo "$addr/128"
    fi
  done
}

name_servers() { # 4 or 6
  awk '$1 == "nameserver" { print $2 }' "${RESOLV_CONF:-/etc/resolv.conf}" 2>/dev/null | while read -r ns; do
    case "$ns" in *:*) [ "$1" = 6 ] && echo "$ns" ;; *) [ "$1" = 4 ] && echo "$ns" ;; esac
  done
}

# Builds the whole chain first and puts it in the way out last, so a rule
# that fails leaves nothing half done.
apply() { # tool family private-ranges
  local ipt=$1 family=$2 ranges=$3 net ns range
  "$ipt" -w -N "$CHAIN" 2>/dev/null || "$ipt" -w -F "$CHAIN" || return 1
  "$ipt" -w -A "$CHAIN" -o lo -j RETURN || return 1
  "$ipt" -w -A "$CHAIN" -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN || return 1
  # Finding neighbours and routers is ICMPv6 to link-local and multicast.
  if [ "$family" = 6 ]; then "$ipt" -w -A "$CHAIN" -p ipv6-icmp -j RETURN || return 1; fi
  for ns in $(name_servers "$family"); do
    "$ipt" -w -A "$CHAIN" -d "$ns" -p udp --dport 53 -j RETURN || return 1
    "$ipt" -w -A "$CHAIN" -d "$ns" -p tcp --dport 53 -j RETURN || return 1
  done
  for net in $(gateway_nets "$family"); do
    "$ipt" -w -A "$CHAIN" -d "$net" -p tcp --dport "$port" -j RETURN || return 1
  done
  for range in $ranges; do "$ipt" -w -A "$CHAIN" -d "$range" -j REJECT || return 1; done
  "$ipt" -w -C OUTPUT -j "$CHAIN" 2>/dev/null || "$ipt" -w -I OUTPUT 1 -j "$CHAIN" || return 1
}

undo() { "$1" -w -D OUTPUT -j "$CHAIN" 2>/dev/null; "$1" -w -F "$CHAIN" 2>/dev/null; "$1" -w -X "$CHAIN" 2>/dev/null; return 0; }

if ipt=$(pick iptables iptables-legacy); then
  if apply "$ipt" 4 "$PRIVATE4"; then
    say "only the internet${port:+ and the gateway} are reachable"
  else
    undo "$ipt"; say "could not set the rules; the local network stays reachable"
  fi
else
  say "no permission to set rules (NET_ADMIN); the local network stays reachable"
fi
if ip6t=$(pick ip6tables ip6tables-legacy); then
  apply "$ip6t" 6 "$PRIVATE6" || { undo "$ip6t"; say "could not set the IPv6 rules"; }
fi
exit 0
