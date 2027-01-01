# Docker's engine, until the app stops Linux. The app keeps this running under
# a wsl.exe with no window: while that runs, Windows keeps this Linux on.
if docker info >/dev/null 2>&1; then exec tail -f /dev/null; fi

# The engine in a group of its own, so the memory it only holds files in can
# be asked for apart from the containers' (give_back). With a memory limit on
# it, unpacking a download stood still, so it has none.
G=/sys/fs/cgroup
if [ -w $G/cgroup.subtree_control ]; then
  mkdir -p $G/engine
  for p in $(cat $G/cgroup.procs); do echo "$p" > $G/engine/cgroup.procs; done 2>/dev/null
  echo +memory > $G/cgroup.subtree_control 2>/dev/null
fi
# What is unpacked goes to the disk as it comes, so its memory can go back.
echo 67108864 > /proc/sys/vm/dirty_background_bytes
echo 268435456 > /proc/sys/vm/dirty_bytes

# Files Linux has read stay in memory until something wants the room, and
# Windows cannot see that they could go: on a PC with 8 GB that was 2 GB of
# it. The coldest go first; where Linux cannot say which those are, all of
# them, once there are a lot. Whole blocks are what goes back to Windows.
cached() { awk '/^Cached:/ { print int($2 / 1024) }' /proc/meminfo; }
give_back() {
  [ "$(cached)" -ge 550 ] || return 0
  for d in docker engine; do
    over=$(awk '/^file / { print int($2 / 1048576) - 200 }' $G/$d/memory.stat 2>/dev/null)
    [ "${over:-0}" -le 50 ] || echo "${over}M swappiness=0" > $G/$d/memory.reclaim
  done 2>/dev/null
  [ "$(cached)" -le 800 ] || echo 1 > /proc/sys/vm/drop_caches
  echo 1 > /proc/sys/vm/compact_memory
}
( while sleep 20; do give_back; done ) &

rm -f /var/run/docker.pid
exec nice -n 5 dockerd --log-opt max-size=10m --log-opt max-file=3 > /var/log/dockerd.log 2>&1
