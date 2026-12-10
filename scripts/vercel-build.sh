#!/usr/bin/env bash
# Static dashboard build for Vercel. Root directory is the repository root.
# No API keys: the page reads public Koios and deployments/preprod.json.
set -euo pipefail

mkdir -p "$HOME/.local/bin"
export PATH="$HOME/.local/bin:$PATH"

if ! command -v aiken >/dev/null 2>&1; then
  curl -fsSL -o /tmp/aiken.tar.gz https://github.com/aiken-lang/aiken/releases/download/v1.1.24/aiken-x86_64-unknown-linux-musl.tar.gz
  tar -xzf /tmp/aiken.tar.gz -C /tmp
  install -m 755 /tmp/aiken-x86_64-unknown-linux-musl/aiken "$HOME/.local/bin/aiken"
fi

if ! command -v just >/dev/null 2>&1; then
  curl -fsSL -o /tmp/just.tar.gz https://github.com/casey/just/releases/download/1.59.0/just-1.59.0-x86_64-unknown-linux-musl.tar.gz
  tar -xzf /tmp/just.tar.gz -C /tmp just
  install -m 755 /tmp/just "$HOME/.local/bin/just"
fi

just build
npm run build --prefix frontend
