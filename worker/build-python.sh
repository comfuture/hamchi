#!/bin/sh
# Invoked inside a disposable ARM64 Alpine container by prepare-shell.mjs.
set -eu
apk add --no-cache erofs-utils=1.9.1-r0 >&2
mkdir /tools
apk --root /tools --initdb --keys-dir /etc/apk/keys \
  --repositories-file /etc/apk/repositories --no-cache add \
  python3=3.14.11-r0 uv=0.11.19-r2 curl=8.23.0-r0 >&2
mkfs.erofs -T0 -U4c97b129-7213-4076-b044-68a8d90ca5da -zlz4hc -b4096 \
  /python.erofs /tools/usr >/dev/null
cat /python.erofs
