#!/usr/bin/env bash
set -euo pipefail

example=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
repo=$(cd -- "$example/../.." && pwd)
work=$(mktemp -d "${TMPDIR:-/tmp}/laminar-lean-checker.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
toolchain=$(cat "$example/lean-toolchain")
elan_bin=${ELAN:-elan}

cd -- "$repo"
bun run laminar test "$example/checker.lm" --target reference --type-errors strict
bun run laminar emit "$example/checker.lm" --target lean --definition infer -o "$work/GeneratedChecker.lean"
cp -- "$example/Soundness.lean" "$work/Soundness.lean"

cd -- "$work"
"$elan_bin" run --install "$toolchain" lean -DwarningAsError=true -o GeneratedChecker.olean GeneratedChecker.lean
LEAN_PATH="$work" "$elan_bin" run "$toolchain" lean -DwarningAsError=true Soundness.lean
