#!/usr/bin/env bash
set -eu

script_directory=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

if ! command -v node >/dev/null 2>&1; then
  echo "Required command 'node' was not found. Install Node.js 22 or newer first." >&2
  exit 1
fi
if ! command -v npm >/dev/null 2>&1; then
  echo "Required command 'npm' was not found. Install Node.js 22 or newer first." >&2
  exit 1
fi

node_major=$(node -p "Number(process.versions.node.split('.')[0])")
if [ "$node_major" -lt 22 ]; then
  echo "Node.js 22 or newer is required." >&2
  exit 1
fi

if [ "$#" -gt 1 ]; then
  echo "Usage: $0 [path-to-package.tgz]" >&2
  exit 2
fi
if [ "$#" -eq 1 ]; then
  package_path=$1
else
  matches=$(find "$script_directory" -maxdepth 1 -type f -name 'opencode-phase-harness-*.tgz' -print)
  match_count=$(printf '%s\n' "$matches" | sed '/^$/d' | wc -l | tr -d ' ')
  if [ "$match_count" -ne 1 ]; then
    echo "Expected exactly one opencode-phase-harness-*.tgz next to this installer." >&2
    exit 1
  fi
  package_path=$matches
fi

if [ ! -f "$package_path" ]; then
  echo "Package archive not found: $package_path" >&2
  exit 1
fi

npm install --global --no-audit --no-fund --ignore-scripts "$package_path"
hash -r 2>/dev/null || true
if ! command -v oph >/dev/null 2>&1; then
  echo "The oph command was not found after installation. Check npm's global bin directory." >&2
  exit 1
fi
oph --version
echo "OpenCode Phase Harness installed for the current npm global prefix."
