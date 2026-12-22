#!/bin/sh
# Run with sh from any directory. Don't inherit the invoking Orca session or its credentials.
set -eu
repo=$(CDPATH='' cd -- "$(dirname -- "$0")/../../../.." && pwd -P)
lab="${ORCA_TERN_LAB_DIR:-$HOME/.orca-tern-lab}"
case "$lab" in /*) ;; *) echo 'ORCA_TERN_LAB_DIR must be an absolute path' >&2; exit 2 ;; esac
base_path="$HOME/.orca-tern-lab/tools/node_modules/.bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
mkdir -p -m 700 "$lab/home" "$lab/profile" "$lab/codex"
cd "$repo"
PATH="$base_path" node config/scripts/development/setup/prepare-tern-lab.mjs
exec env -i HOME="$lab/home" USER="$(id -un)" LOGNAME="$(id -un)" SHELL=/bin/zsh \
  PATH="$base_path" LANG="${LANG:-en_US.UTF-8}" TMPDIR="${TMPDIR:-/tmp}" \
  ORCA_TERN_KIRO_JOURNAL_HOME="${ORCA_TERN_KIRO_JOURNAL_HOME-${KIRO_HOME:-$HOME/.kiro}}" \
  ORCA_DEV_USER_DATA_PATH="$lab/profile" CODEX_HOME="$lab/codex" \
  VITE_ORCA_TERN_LAB=1 ORCA_BACKGROUND_LAUNCH="${ORCA_BACKGROUND_LAUNCH:-0}" \
  VITE_ORCA_TERN_WEB_ORIGINS="${ORCA_TERN_WEB_ORIGINS:-}" \
  ORCA_SKIP_DEV_WEB_PREPARE=1 ORCA_PNPM_GLOBAL_VIRTUAL_STORE=0 \
  HUSKY=0 pnpm dev
