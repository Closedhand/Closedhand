#!/bin/bash
# The VM's clock stops while the Mac sleeps and carries on from there when it
# wakes: it was 96 minutes slow after an evening with the lid closed
# (2026-12-22). The Mac's time is the Date on any answer of its gateway, the
# refusal an unsigned request gets included.
while sleep 20; do
    said=$(curl -sI -m 5 http://127.0.0.1:9001/ | tr -d '\r' | sed -n 's/^[Dd]ate: //p')
    [ -n "$said" ] && real=$(date -d "$said" +%s) || continue
    out=$((real - $(date +%s)))
    [ "${out#-}" -gt 2 ] || continue
    date -s "@$real" >/dev/null && echo "[Workspace] The clock was $out s out and is right again"
done
