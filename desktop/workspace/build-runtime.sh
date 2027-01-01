#!/bin/bash
# Build on Linux or a Mac with Docker. Docker is a build dependency only.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
OUT=${1:?Pass an output directory}
mkdir -p "$OUT"
OUT=$(cd "$OUT" && pwd)
mkdir "$OUT/.build-lock" || { echo 'A Workspace build already owns this output directory.'; exit 1; }
SOURCE=''
trap 'if [ -n "$SOURCE" ]; then docker rm "$SOURCE" >/dev/null; fi; rmdir "$OUT/.build-lock"' EXIT
IMAGE=closedhand-workspace-vm:build
# Built on the sandbox image of this very commit. On :latest, which is published
# some minutes after a push, a release started sooner went out with the page
# reader of the release before (2026-12-23). The published one has a tag of its
# source (.github/workflows/build-sandbox.yml); without it, it is built here.
sha256() { if command -v sha256sum >/dev/null; then sha256sum; else shasum -a 256; fi; }
SRC=$(cd "$ROOT" && git ls-files -s -- sandbox-image .github/workflows/build-sandbox.yml | sha256 | cut -c1-16)
BASE="ghcr.io/closedhand/closedhand-sandbox:src-$SRC"
if [ -n "$(git -C "$ROOT" status --porcelain -- sandbox-image)" ] || ! docker pull --platform linux/arm64 "$BASE"; then
  BASE=closedhand-sandbox:build
  docker build --platform linux/arm64 -t "$BASE" "$ROOT/sandbox-image"
fi
docker build --platform linux/arm64 --build-arg WORKSPACE_IMAGE="$BASE" -f "$ROOT/desktop/workspace/guest/Dockerfile" -t "$IMAGE" "$ROOT"
# Files are converted in it for real, by the script the bot sends, before it is
# released: a page to Word, and that as a PDF back to Word.
cat "$ROOT/desktop/workspace/try-before.py" "$ROOT/lib/documents-convert.py" "$ROOT/lib/documents-rebuild.py" "$ROOT/lib/documents-sandbox.py" "$ROOT/desktop/workspace/try-after.py" \
  | docker run --rm -i --platform linux/arm64 --entrypoint python3 "$IMAGE" -
SOURCE=$(docker create "$IMAGE")
# Stream the export, avoiding a second multi-gigabyte tar file on the Mac.
docker export "$SOURCE" | docker run --rm -i --platform linux/arm64 --entrypoint /bin/bash \
    -v "$OUT:/out" "$IMAGE" -c '
set -euo pipefail
mkdir /rootfs
tar -xf - -C /rootfs
cmp /rootfs/app/browser_helper.py /rootfs/usr/local/lib/python3.12/browser_helper.py
rm -f /rootfs/etc/resolv.conf
ln -s /run/resolv.conf /rootfs/etc/resolv.conf
# Docker supplies hosts as a mount, so an exported filesystem leaves it empty.
printf "127.0.0.1 localhost\n::1 localhost\n" > /rootfs/etc/hosts
rm -rf /rootfs/boot/* /rootfs/var/cache/apt/* /rootfs/var/log/*
mkdir -p /rootfs/var/log
truncate -s 4G /out/root.ext4
mkfs.ext4 -q -m 0 -d /rootfs /out/root.ext4
cp /boot/vmlinuz-* /out/kernel
cp /boot/initrd.img-* /out/initrd
'
gzip -c "$OUT/root.ext4" > "$OUT/root.ext4.gz.partial"
mv "$OUT/root.ext4.gz.partial" "$OUT/root.ext4.gz"
node "$ROOT/desktop/workspace/write-manifest.js" "$OUT"
