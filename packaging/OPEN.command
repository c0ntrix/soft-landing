#!/bin/bash
set -eu
landing_root="$(cd "$(dirname "$0")" && pwd)"
/bin/bash "$landing_root/soft-landing/open.sh" || {
  if [ -t 0 ]; then read -r -p 'Press Enter to close: ' landing_answer || true; fi
  exit 1
}
