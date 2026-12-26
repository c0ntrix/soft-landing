#!/bin/bash
set -eu
landing_root="$(cd "$(dirname "$0")" && pwd)"
landing_exit=0
/bin/bash "$landing_root/install.sh" || landing_exit=$?
if [ "$landing_exit" -ne 0 ]; then
  printf '\nInstallation did not complete. Please read the message above.\n'
fi
if [ -t 0 ]; then read -r -p 'Press Enter to close: ' landing_answer || true; fi
exit "$landing_exit"
