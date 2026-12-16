#!/bin/sh
# Invoked inside a disposable ARM64 Alpine container by prepare-shell.mjs.
set -eu
apk add --no-cache erofs-utils=1.9.1-r0 >&2
mkdir /tools
apk --root /tools --initdb --keys-dir /etc/apk/keys \
  --repositories-file /etc/apk/repositories --no-cache add \
  python3=3.14.11-r0 uv=0.11.19-r2 >&2
mkdir -p /tools/usr/share/wheels
cd /tools/usr/share/wheels
wheel() {
  wget -q "https://files.pythonhosted.org/packages/$1"
  echo "$2  ${1##*/}" | sha256sum -c - >&2
}
wheel ec/57/56b9bcc3c9c6a792fcbaf139543cee77261f3651ca9da0c93f5c1221264b/python_dateutil-2.9.0.post0-py2.py3-none-any.whl \
  a8b2bc7bffae282281c8140a97d3aa9c14da0b136dfe83f850eea9a5f7470427
wheel b7/ce/149a00dd41f10bc29e5921b496af8b574d8413afcd5e30dfa0ed46c2cc5e/six-1.17.0-py2.py3-none-any.whl \
  4721f391ed90541fddacab5acf947aa0d3dc7d27b2e1e8eda2be8970586c3274
# Only /usr is mounted. Exclude the apk database and its timestamps.
mkfs.erofs -T0 -U4c97b129-7213-4076-b044-68a8d90ca5da -zlz4hc -b4096 \
  /python.erofs /tools/usr >/dev/null
cat /python.erofs
