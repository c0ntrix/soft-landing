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
printf '\nCodex skill installed offline. Add this to your next prompt\n'
printf '  Use Soft Landing. Save my place at each milestone.\n'
printf 'To save right now, try "$soft-landing save my place."\n'
printf 'Automatic quota checks require the plugin. See INSTALL.md in the ZIP.\n'
printf '\nIf the skill is missing, restart Codex and reopen the same chat.\n'
printf 'Menu options    1  Check Codex connection    6  View a paused example (offline)\n'
