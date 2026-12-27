#!/usr/bin/env bash
set -euo pipefail

npm_version=$(node -p "require('./package.json').engines.npm")
if [[ "$(npm --version)" == "$npm_version" ]]; then
  exit 0
fi
npm_prefix="${RUNNER_TEMP:?RUNNER_TEMP is required}/pactum-npm"
npm_config_engine_strict=false npm install --global --prefix "$npm_prefix" "npm@$npm_version"
test "$("$npm_prefix/bin/npm" --version)" = "$npm_version"
echo "$npm_prefix/bin" >> "${GITHUB_PATH:?GITHUB_PATH is required}"
