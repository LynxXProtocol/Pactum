#!/usr/bin/env bash
set -euo pipefail

# setup-node supplies Node, whose bundled npm may differ from our project pin.
npm_version=$(node -p "require('./package.json').engines.npm")
if [[ ! "$npm_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Expected an exact npm version in package.json" >&2
  exit 1
fi
if [[ "$(npm --version)" == "$npm_version" ]]; then
  echo "npm $npm_version is already active"
  exit 0
fi
npm_prefix="${RUNNER_TEMP:-/tmp}/pactum-npm"
npm install --global --prefix "$npm_prefix" --engine-strict=false "npm@$npm_version"
"$npm_prefix/bin/npm" --version
test "$("$npm_prefix/bin/npm" --version)" = "$npm_version"
if [[ -n "${GITHUB_PATH:-}" ]]; then
  echo "$npm_prefix/bin" >> "$GITHUB_PATH"
fi
