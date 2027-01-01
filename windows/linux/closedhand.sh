# The jobs the Windows app has its Linux do, one at a time: closedhand.sh <job>.
# A job that takes a while prints "at <MB downloaded> <MB on disk>" as it goes,
# and "downloading" once there turns out to be something to download.
set -e
cd /closedhand
REPO=https://github.com/Closedhand/Closedhand
SANDBOX=ghcr.io/closedhand/closedhand-sandbox:latest

# The newest release, by where its page leads: GitHub's API counts requests.
newest() { curl -fsS -o /dev/null -w '%{redirect_url}' "$REPO/releases/latest" | sed -n 's#.*/tag/\(v[0-9.]*\)$#\1#p'; }

# Its files, all fetched before any is put in place, so a lost connection
# changes nothing.
fetch() {
  tag=$(newest); [ -n "$tag" ] || { echo "The newest version could not be found."; return 1; }
  rm -rf new; mkdir -p new/migrations
  for f in docker-compose.yml .env.example migrations/000_baseline_schema.sql; do
    curl -fsSL --retry 4 "https://raw.githubusercontent.com/Closedhand/Closedhand/$tag/$f" -o "new/$f"
  done
  echo "$tag" > new/version
}
place() { cp -r new/. . && rm -rf new; }

# Ten minutes with nothing moving is a connection that dropped without saying:
# ended, and tried once more. Layers already here are kept.
moved() { echo "$(awk 'NR > 2 && $1 !~ /^(lo|docker|br-|veth)/ { b += $2 } END { print int(b / 1000000) }' /proc/net/dev) $(df -m / | awk 'END { print $3 }')"; }
pull() {
  from=$(moved | cut -d' ' -f1); echo "at 0 0" > at; told=
  for try in 1 2; do
    docker compose --progress plain pull "$@" > pull.log 2>&1 &
    job=$!; was=; still=0
    while kill -0 $job 2>/dev/null; do
      if [ -z "$told" ] && grep -q "Pulling fs layer" pull.log; then told=1; echo "downloading"; fi
      now=$(moved); echo "at $(( ${now% *} - from )) ${now#* }" | tee at
      if [ "$now" = "$was" ]; then still=$((still + 1)); else still=0; was=$now; fi
      [ $still -lt 300 ] || kill $job
      sleep 2
    done
    if wait $job; then return 0; fi
    sleep 5
  done
  tail -n 3 pull.log; return 1
}

here() { docker image inspect "$1" >/dev/null 2>&1; }
# Until the sandbox computer has been downloaded, sandbox-soon answers for it.
# bridge_token is how the Windows app and Closedhand know each other.
up() {
  [ -s secrets/bridge_token ] || openssl rand -hex 24 | tr -d '\n' > secrets/bridge_token
  if here $SANDBOX; then
    docker compose --profile soon rm -sf sandbox-soon
    docker compose up -d --remove-orphans db bot webapp sandbox
  else
    [ -f at ] || echo "at 0 0" > at
    docker compose --profile soon up -d db bot webapp sandbox-soon
  fi
}

# Between replies: the bot's health says when it is busy. One that does not
# answer isn't busy, and an update may be what it needs.
busy() {
  ip=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}' closedhand-bot-1 2>/dev/null | cut -d' ' -f1)
  [ -n "$ip" ] && curl -fsS --max-time 5 "http://$ip:3000/health" 2>/dev/null | grep -q '"busy": *true'
}
# Whether anything runs on other than its image's newest download.
behind() {
  for c in $(docker compose ps -q); do
    ref=$(docker inspect -f '{{.Config.Image}}' "$c")
    [ "$(docker inspect -f '{{.Image}}' "$c")" = "$(docker image inspect -f '{{.Id}}' "$ref" 2>/dev/null)" ] || return 0
  done
  return 1
}

case "$1" in
  fetch|place|up) "$1" ;;
  ready) for i in $(seq 90); do docker info >/dev/null 2>&1 && exit 0; sleep 1; done; tail -n 5 /var/log/dockerd.log; exit 1 ;;
  first) pull db bot webapp ;;
  sandbox) here $SANDBOX || pull sandbox; up ;;
  update)
    fetch
    pull db bot webapp sandbox
    if [ "$(cat new/version)" = "$(cat version)" ] && ! behind; then rm -rf new; echo "newest"; exit 0; fi
    # Looked at once a minute, for up to an hour; then the next day's look.
    n=0; while busy; do echo "waiting"; n=$((n + 1)); [ $n -le 60 ] || exit 0; sleep 60; done
    echo "installing"
    place; up
    docker image prune -f >/dev/null
    echo "updated" ;;
  stop) docker compose --profile soon stop -t "${2:-10}" ;;
  logs) tail -n 30 /var/log/dockerd.log; docker compose ps -a; docker compose logs --no-color --tail 40 ;;
esac
