#!/bin/bash
set -euo pipefail
source "$(dirname "$0")/soft-landing/open.sh" --verify-only

landing_skill_root="${SOFT_LANDING_SKILL_ROOT:-${CODEX_HOME:-$HOME/.codex}/skills}"
landing_shortcuts="${SOFT_LANDING_SHORTCUT_DIR:-$HOME/Desktop}"
landing_target="$landing_skill_root/soft-landing"
landing_shortcut="$landing_shortcuts/Soft Landing.command"
"$landing_runtime/node" "$landing_root/install.cjs" "$landing_skill_root"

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
