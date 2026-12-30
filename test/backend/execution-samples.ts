/** Shared behavioral corpus; expected results are preserved across the ABI migration. */
import { demandSamples } from './demand-samples.ts';
import { enabledMigrationSamples } from './abi-migration-samples.ts';
import { deferredStorageSamples } from './deferred-storage-samples.ts';
import { lensStorageJoinSamples } from './lens-storage-join-samples.ts';
import { storageJoinSamples } from './storage-join-samples.ts';
import { aggregateResultSamples } from './aggregate-result-samples.ts';
import { aggregateJoinSamples } from './aggregate-join-samples.ts';
import { callableFocusSamples } from './callable-focus-samples.ts';
import { callableStorageSamples } from './callable-storage-samples.ts';
import { lensResultSamples } from './lens-result-samples.ts';
import { callableResultSamples } from './callable-result-samples.ts';
import { nativeJoinSamples } from './native-join-samples.ts';
import { borrowedPatternSamples } from './borrowed-pattern-samples.ts';
import { aslensSamples } from './aslens-samples.ts';
import { lensBranchSamples } from './lens-branch-samples.ts';
import { computedAliases } from './computed-alias-samples.ts';
import { capturedCleanupSamples } from './captured-cleanup-samples.ts';
import { callableJoinSamples } from './callable-join-samples.ts';
import { indirectCallSamples, unconstrainedClosureSamples } from './indirect-call-samples.ts';
import { phase5Samples } from '../c/phase5-samples.ts';
import { backendCorpus } from './corpus.ts';
import { nominalSamples } from './nominal-samples.ts';
import { aslensNominalSamples, borrowedNominalSamples } from './nominal-pattern-samples.ts';
import { stringSamples } from './string-samples.ts';
import { runtimeImportSamples } from './runtime-import-samples.ts';
import { vectorSamples } from './vector-samples.ts';
import { rangeSamples } from './range-samples.ts';
import { sharedClosureSamples } from './shared-closure-samples.ts';
import { scalarCopySamples } from './scalar-copy-samples.ts';
import { elementFieldSamples } from './element-field-samples.ts';
/** Host I/O samples give their stdin and expected output; others perform no I/O. */
export type ExecutionSample = {
    name: string;
    source: string;
    expected: unknown;
    stdin?: string;
    output?: string;
    /** Bytes written to a fresh output path supplied on stdin. */
    fileBytes?: number[];
};
export const samples: ExecutionSample[] = [
    {
        name: 'focus: literal field of a constructor lens',
        source: 'fn pick(mut ~a) ~{Some(a)}\n{\n    let mut x = 1\n    let mut r = match ~pick(~x) {\n        Some(1) -> 10\n        Some(y) -> {\n            y := 5\n            20\n        }\n        None -> 30\n    }\n    (r, x)\n}\n',
        expected: [10, 1],
    },
    {
        name: 'focus: tuple inside a constructor lens',
        source: 'fn pick(mut ~a) ~{Some(a)}\n{\n    let mut x = (1, 2)\n    match ~pick(~x) {\n        Some((a, b)) -> {\n            a = a + 40\n            b = b + 1\n        }\n        None -> ()\n    }\n    x\n}\n',
        expected: [41, 3],
    },
    {
        name: 'focus: nested constructor under a constructor lens',
        source: 'fn pick(mut ~a) ~{Some(a)}\n{\n    let mut x = Some(1)\n    let mut r = match ~pick(~x) {\n        Some(Some(y)) -> {\n            y := 7\n            1\n        }\n        Some(None) -> 2\n        None -> 3\n    }\n    (r, x)\n}\n',
        expected: [1, { kind: 'variant', name: 'Some', items: [7] }],
    },
    {
        name: 'focus: nested list pattern under a constructor lens',
        source: 'type Row(a) = [Row(a, a)]\nfn pick(mut ~a) ~{Some(a)}\n{\n    let mut x = Row.Row([1, 2], [3])\n    let mut r = match ~pick(~x) {\n        Some(Row.Row([h, ...t], other)) -> {\n            h = h + 100\n            other := [9]\n            1\n        }\n        Some(Row.Row([], other)) -> 2\n        None -> 3\n    }\n    (r, x)\n}\n',
        expected: [1, { kind: 'variant', name: 'Row', items: [[101, 2], [9]] }],
    },
    {
        name: 'focus: literal test over a two-field constructor lens',
        source: 'type Two(a) = [Both(a, a), One(a)]\nfn view(mut ~a, mut ~b) ~{Two.Both(a, b)}\n{\n    let mut x = 1\n    let mut y = 2\n    match ~view(~x, ~y) {\n        Two.Both(7, b) -> {\n            b := 0\n            ()\n        }\n        Two.Both(1, b) -> {\n            b = b + 20\n            ()\n        }\n        _ -> ()\n    }\n    (x, y)\n}\n',
        expected: [1, 22],
    },
    {
        name: 'focus: nested borrows of a list',
        source: 'fn second(mut ~xs) {\n    match ~xs {\n        [a, ...rest] -> {\n            match ~rest {\n                [b, ...more] -> {\n                    b = b + a * 10\n                    a = 0\n                }\n                [] -> {\n                    a := 99\n                    ()\n                }\n            }\n        }\n        [] -> ()\n    }\n}\n{\n    let mut x = [1, 2, 3]\n    let mut y = [7]\n    second(~x)\n    second(~y)\n    (x, y)\n}\n',
        expected: [[0, 12, 3], [99]],
    },
    {
        name: 'focus: record fields in a boxed case',
        source: 'type Box(a) = [Full({items: List(a), name: String}), Empty]\nfn push(mut ~b, mut v) {\n    match ~b {\n        Box.Full({name, items}) -> {\n            let mut old = items\n            items = [v, ...old]\n        }\n        Box.Empty -> ()\n    }\n}\n{\n    let mut b = Box.Full({name: "n", items: [1]})\n    push(~b, 2)\n    push(~b, 3)\n    b\n}\n',
        expected: { kind: 'variant', name: 'Full', items: [[[3, 2, 1], 'n']] },
    },
    {
        name: 'focus: literals beside a field that changes type',
        source: 'type Row(a, b) = [Row(a, b, String)]\n{\n    let mut r = Row.Row(1, 2, "tag")\n    let mut a = {\n        match ~r {\n            Row.Row(1, b, "tag") -> {\n                b = b + 5\n                1\n            }\n            Row.Row(x, y, z) -> 2\n        }\n    }\n    let mut s = Row.Row(3, 4, "x")\n    match ~s {\n        Row.Row(_, b, tag) -> { b := true }\n    }\n    (a, r, s)\n}\n',
        expected: [
            1,
            { kind: 'variant', name: 'Row', items: [1, 7, 'tag'] },
            { kind: 'variant', name: 'Row', items: [3, true, 'x'] },
        ],
    },
    {
        name: 'focus: a boxed field that grows needs a larger box',
        source: 'fn widen(mut ~xs) {\n    match ~xs {\n        [] -> ()\n        [h, ...t] -> {\n            h = (dup(~h), dup(~h), h)\n            widen(~t)\n        }\n    }\n}\n{\n    let mut x = [1, 2]\n    widen(~x)\n    x\n}\n',
        expected: [
            [1, 1, 1],
            [2, 2, 2],
        ],
    },
    {
        name: 'focus: a boxed field that shrinks keeps its box',
        source: 'fn flags(mut ~xs) {\n    match ~xs {\n        [] -> ()\n        [h, ...t] -> {\n            h := true\n            flags(~t)\n        }\n    }\n}\n{\n    let mut x = [(1, 2, 3), (0, 5, 6)]\n    flags(~x)\n    x\n}\n',
        expected: [true, true],
    },
    {
        name: 'focus: write a boxed payload tail',
        source: `type Nums = [End, Num(Int, Nums)]
fn cut(mut ~ns) {
    match ~ns {
        Nums.End -> ()
        Nums.Num(_, rest) -> {
            rest = Nums.End
            ()
        }
    }
}
{
    let mut v = Nums.Num(1, Nums.End)
    cut(~v)
    v
}`,
        expected: {
            kind: 'variant',
            name: 'Num',
            items: [1, { kind: 'variant', name: 'End', items: [] }],
        },
    },
    {
        name: 'focus: write a boxed list tail',
        source: `fn cut(mut ~xs) {
    match ~xs {
        [] -> ()
        [_, ...rest] -> {
            rest = []
            ()
        }
    }
}
{
    let mut xs = [1, 2]
    cut(~xs)
    xs
}`,
        expected: [1],
    },
    {
        name: 'focus: write both fields of a boxed payload',
        source: `type Nums = [End, Num(Int, Nums)]
fn cut(mut ~ns) {
    match ~ns {
        Nums.End -> ()
        Nums.Num(head, rest) -> {
            head = 2
            rest = Nums.End
            ()
        }
    }
}
{
    let mut v = Nums.Num(1, Nums.End)
    cut(~v)
    v
}`,
        expected: {
            kind: 'variant',
            name: 'Num',
            items: [2, { kind: 'variant', name: 'End', items: [] }],
        },
    },
    ...enabledMigrationSamples,
    ...demandSamples,
    ...deferredStorageSamples,
    ...lensStorageJoinSamples,
    ...storageJoinSamples,
    ...aggregateResultSamples,
    ...aggregateJoinSamples,
    ...callableFocusSamples,
    ...callableStorageSamples,
    // Phase 7 runtime data: nominal unions and strings.
    ...backendCorpus,
    ...nominalSamples.map((s) => ({ ...s, name: `nominal: ${s.name}` })),
    ...[...borrowedNominalSamples, ...aslensNominalSamples].map(([name, source, expected]) => ({
        name: `nominal pattern: ${name}`,
        source,
        expected,
    })),
    ...stringSamples.map((s) => ({ ...s, name: `string: ${s.name}` })),
    ...runtimeImportSamples.map((s) => ({ ...s, name: `import: ${s.name}` })),
    ...vectorSamples.map((s) => ({ ...s, name: `vector: ${s.name}` })),
    ...sharedClosureSamples.map((s) => ({ ...s, name: `shared closure: ${s.name}` })),
    ...rangeSamples,
    ...scalarCopySamples,
    ...elementFieldSamples,
    ...capturedCleanupSamples,
    ...indirectCallSamples,
    ...unconstrainedClosureSamples,
    ...callableJoinSamples,
    ...nativeJoinSamples,
    ...callableResultSamples,
    ...lensResultSamples,
    ...phase5Samples,
    ...computedAliases,
    ...lensBranchSamples,
    ...borrowedPatternSamples.map((s) => ({ ...s, name: `borrowed: ${s.name}` })),
    ...aslensSamples.map((s) => ({ ...s, name: `aslens: ${s.name}` })),
    {
        name: 'lexical-alias',
        source: '{let mut x = 1\n {let y = ~x\n y = y + 1}\n x}',
        expected: 2,
    },
    { name: 'empty-swap', source: '{let mut x = 1\n x = x + 1}', expected: null },
    {
        name: 'full-swap-order',
        source: '{let mut x = 1\n (x := 2, x := 3, x)}',
        expected: [1, 2, 3],
    },
    { name: 'nested-swap-order', source: '{let mut x = 1\n (x := (x := 2), x)}', expected: [2, 1] },
    { name: 'double-division', source: '3.0 / 2.0', expected: 1.5 },
    { name: 'nan', source: '0.0 / 0.0', expected: { number: 'NaN' } },
    { name: 'infinity', source: '1.0 / 0.0', expected: { number: 'Infinity' } },
    { name: 'negative-zero', source: '0.0 / (0.0 - 1.0)', expected: { number: '-0' } },
];
