#!/bin/bash
set -euo pipefail
# INSTALL sources this file to reuse the verification step only.
landing_root="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
landing_runtime="$landing_root/skills/soft-landing/app/runtime"
if [ "$(uname -s)" != Darwin ]; then printf 'This package requires macOS.\n' >&2; exit 1; fi
if [ ! -f "$landing_runtime/arch.txt" ]; then
  printf 'Extract the entire macOS release ZIP into a new folder and try again.\n' >&2
  exit 1
fi
landing_arch="$(uname -m)"
# Terminal can run under Rosetta on Apple silicon.
if [ "$(/usr/sbin/sysctl -n hw.optional.arm64 2>/dev/null || true)" = 1 ]; then landing_arch=arm64; fi
if [ "$(cat "$landing_runtime/arch.txt")" != "$landing_arch" ]; then
  if [ "$landing_arch" = arm64 ]; then landing_zip=macos-arm64; else landing_zip=macos-x64; fi
  printf 'This package does not match your Mac. Download the ZIP ending in %s.zip.\n' "$landing_zip" >&2
  exit 1
fi
# shasum -c alone would accept a truncated list missing an entry.
if ! (
  cd "$landing_root" || exit 1
  files=(open.cjs install.cjs skills/soft-landing/app/runtime/node)
  for file in "${files[@]}" install.sha256; do
    [ -f "$file" ] && [ ! -L "$file" ] || exit 1
  done
  /usr/bin/shasum -a 256 "${files[@]}" | /usr/bin/cmp -s - install.sha256
); then
  printf 'The installer or bundled runtime is missing or damaged. Download and extract the entire ZIP again.\n' >&2
  exit 1
fi
# Some ZIP tools discard execute permissions.
if [ ! -x "$landing_runtime/node" ]; then chmod u+x "$landing_runtime/node"; fi
if [ "${1:-}" != --verify-only ]; then
  exec "$landing_runtime/node" "$landing_root/open.cjs"
fi
