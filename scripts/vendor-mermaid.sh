#!/usr/bin/env bash
# Reproduce the checked-in official Mermaid distribution. No package lifecycle scripts run.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
mode="${1:-}"
if [[ -n "$mode" && "$mode" != --check ]]; then echo "Usage: $0 [--check]" >&2; exit 2; fi
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
(
  cd "$tmp"
  npm pack mermaid@11.17.2 --registry=https://registry.npmjs.org --ignore-scripts --silent >/dev/null
)
archive="$tmp/mermaid-11.17.2.tgz"
expected='V6K3C8EBdEsPFZXSKMJe6ppQOENxuHARr9GvHX4hh47lAbhMRD9qf4oEK7LoaRQxULMa80/qt5gHO73aCleBBg=='
actual="$(openssl dgst -sha512 -binary "$archive" | openssl base64 -A)"
[[ "$actual" == "$expected" ]] || { echo 'Mermaid package integrity mismatch' >&2; exit 1; }
tar -xzf "$archive" -C "$tmp" package/dist/mermaid.min.js package/LICENSE
asset="$tmp/package/dist/mermaid.min.js"
[[ "$(shasum -a 256 "$asset" | awk '{print $1}')" == 581ed7d74bd9048d0e3a91363927d72ef22942d7722546b27f7cc29e35390eb8 ]] || { echo 'Mermaid asset integrity mismatch' >&2; exit 1; }
if [[ "$mode" == --check ]]; then
  cmp "$asset" "$root/vendor/mermaid/mermaid.min.js"
  cmp "$tmp/package/LICENSE" "$root/vendor/mermaid/LICENSE"
  echo 'Mermaid vendored asset and license verified.'
else
  cp "$asset" "$root/vendor/mermaid/mermaid.min.js"
  cp "$tmp/package/LICENSE" "$root/vendor/mermaid/LICENSE"
  echo 'Mermaid vendored asset and license updated.'
fi
