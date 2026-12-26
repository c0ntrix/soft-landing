#!/bin/bash
set -eu
landing_root="$(cd "$(dirname "$0")" && pwd)"
landing_installer="$landing_root/soft-landing/install.cjs"
landing_runtime="$landing_root/soft-landing/skills/soft-landing/app/runtime"
landing_skill_root="${SOFT_LANDING_SKILL_ROOT:-${CODEX_HOME:-$HOME/.codex}/skills}"
landing_shortcuts="${SOFT_LANDING_SHORTCUT_DIR:-$HOME/Desktop}"
landing_target="$landing_skill_root/soft-landing"
landing_shortcut="$landing_shortcuts/Soft Landing.command"

if [ "$(uname -s)" != Darwin ]; then printf 'This package requires macOS.\n' >&2; exit 1; fi
if [ ! -f "$landing_installer" ] || [ ! -f "$landing_runtime/arch.txt" ]; then
  printf 'Extract the entire macOS release ZIP into a new folder, then open INSTALL.command.\n' >&2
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
if [ ! -f "$landing_runtime/node" ] || [ -L "$landing_runtime/node" ] ||
   ! (cd "$landing_runtime" && /usr/bin/shasum -a 256 --status -c node.sha256); then
  printf 'The bundled runtime is missing or damaged. Download and extract the entire ZIP again.\n' >&2
  exit 1
fi
# Some ZIP tools discard execute permissions.
if [ ! -x "$landing_runtime/node" ]; then chmod u+x "$landing_runtime/node"; fi
# A truncated installer can be valid JavaScript that exits 0 without installing anything.
if ! "$landing_runtime/node" -e "
  const fs = require('node:fs');
  try {
    const expected = JSON.parse(fs.readFileSync(process.argv[2]))['soft-landing/install.cjs'];
    if (require('node:crypto').hash('sha256', fs.readFileSync(process.argv[1])) !== expected) process.exit(1);
  } catch { process.exit(1); }
" "$landing_installer" "$landing_root/CONTENTS.sha256.json"; then
  printf 'The installer is missing or damaged. Extract the entire ZIP into a new folder and try again.\n' >&2
  exit 1
fi
"$landing_runtime/node" "$landing_installer" "$landing_skill_root"

# Keep the desktop launcher on this installation even if a profile alias moves.
landing_menu="$(cd -P -- "$landing_target/app" && pwd -P)/Start-Soft-Landing.command"
if [ ! -e "$landing_shortcut" ] && [ ! -L "$landing_shortcut" ] &&
   mkdir -p "$landing_shortcuts" 2>/dev/null && ln -s "$landing_menu" "$landing_shortcut" 2>/dev/null; then
  printf 'Open the menu by double-clicking %s\n' "$landing_shortcut"
else
  # Apple Bash 3.2 can emit partial UTF-8 bytes for %q in a Unicode locale.
  LC_ALL=C
  printf 'Desktop launcher unavailable. Existing files were left in place.\nOpen the menu by running this in Terminal\n  /bin/bash %q\n' "$landing_menu"
fi
printf '\nInstallation finished offline. Choose option 1 (Check setup) in the menu to verify Codex sign-in and quota.\n'
printf '\nTry the menu option "View a paused example (offline)" without a Codex account.\n'
printf 'In a new Codex task, type "Use $soft-landing to check my setup."\n'
