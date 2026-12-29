#!/usr/bin/env bash
set -euo pipefail

example=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
repo=$(cd -- "$example/../.." && pwd)
work=$(mktemp -d "${TMPDIR:-/tmp}/laminar-lean-checker.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
toolchain=$(cat "$example/lean-toolchain")
elan_bin=${ELAN:-elan}

cd -- "$repo"
bun test ./test/lean-linear-examples.test.ts

emit() {
    bun run laminar emit "$example/$1.lm" --target lean --type-errors strict \
        --definition "$2" -o "$work/$3.lean"
}

emit checker infer GeneratedChecker
emit environment insertAndLookup GeneratedEnvironment
emit pair-lens replaceFirst GeneratedPairLens
emit scanner scanOrRecover GeneratedScanner
emit loops anyInList GeneratedListLoop
emit loops anyInTree GeneratedTreeWalk
emit loops anyOnStack GeneratedStackWalk
emit ../state/Item Item.Edit.apply GeneratedItem
bun "$repo/examples/state/emit-seq-proof.ts" > "$work/GeneratedSeq.lean"

cd -- "$work"
"$elan_bin" run --install "$toolchain" lean --version

check_proof() {
    "$elan_bin" run "$toolchain" lean -DwarningAsError=true -o "$1.olean" "$1.lean"
    local proof="${2##*/}.lean"
    cp -- "$example/$2.lean" "$proof"
    LEAN_PATH="$work" "$elan_bin" run "$toolchain" lean -DwarningAsError=true "$proof"
}

check_proof GeneratedChecker Soundness
check_proof GeneratedEnvironment Environment
check_proof GeneratedPairLens PairLens
check_proof GeneratedScanner Scanner
check_proof GeneratedItem ../state/ItemLaws
check_proof GeneratedSeq ../state/SeqLaws
check_proof GeneratedListLoop ListLoop
check_proof GeneratedTreeWalk TreeWalk
check_proof GeneratedStackWalk StackWalk
