// Golden snapshots of `emitBoundary`'s current output, one case per profile family: the emitted
// file inventory (path, role, sha256, bytes), `loweringFingerprint`, `abiFingerprint` and the
// full recipe. These snapshots pin the output that the boundary target registry refactor
// (docs/done/boundary-target-registry.md) must keep byte-identical through phase 6. If a phase
// changes a snapshot, the recipe or the emitted bytes changed; that is a deliberate-output
// change and the snapshot must be reviewed, never blindly updated.
//
// Every case uses `optimization: { optimize: false }` and the fixed `check-only` target from
// `contractCheckTarget`, so nothing host-dependent (toolchain versions, output directories)
// reaches the snapshot.
import { describe, expect, it } from 'bun:test';
import { emitBoundary, type EmittedBoundary } from '@/src/boundary/index.ts';
import type { BindingFileInput, BoundaryProfile, ValidatedBoundary } from '@/src/boundary/types.ts';
import { isDirectWasmProfile } from '@/src/boundary/types.ts';
import { defaultBoundaryTargets, hostInterpreterSource } from '@/src/boundary-targets.ts';
import { contractCheckTarget } from '@/src/platform-target.ts';
import { buildBoundaryFixture } from './fixture.ts';
import { boundaryEffectAliases } from './helpers.ts';

/** Nominal records (`type X := {...}`) are single-case union layouts the direct Wasm wire model
 * leaves to a later stage; the direct-Wasm variants declare them as structural aliases. */
const structuralRecords = (source: string): string =>
    source.replace(/type (Inner|Empty|Payload) := /g, 'type $1 = ');

const SCALAR_MODULE = `type Lookup := {}
impl Lookup {
    plain :: (mut Int) => mut Int
    fn plain(mut n) { n }
}

appPlain :: (mut Int) => mut Int
fn appPlain(mut n) { Lookup.plain(n) }
`;

const UNION_LIST_MODULE = `alias HostError = [Broken(String), Rejected([Found(String), Missing])]
type Lookup := {}
impl Lookup {
    bytes :: (mut [Bytes(Vector(U8)), Empty]) => mut [Bytes(Vector(U8)), Empty]
    fn bytes(mut value) { value }
    pair :: (mut [Pair(String, String, Int), None]) => mut [Pair(String, String, Int), None]
    fn pair(mut value) { value }
    record :: (mut {first: String, id: Int, hit: [Found(String), Missing]}) => mut {first: String, id: Int, hit: [Found(String), Missing]}
    fn record(mut value) { value }
    nested :: (mut [Outer([Inner(String, Int), Nothing]), Bare(String)]) => mut [Outer([Inner(String, Int), Nothing]), Bare(String)]
    fn nested(mut value) { value }
}

appBytes :: (mut [Bytes(Vector(U8)), Empty]) => mut [Bytes(Vector(U8)), Empty]
fn appBytes(mut value) { Lookup.bytes(value) }
appPair :: (mut [Pair(String, String, Int), None]) => mut [Pair(String, String, Int), None]
fn appPair(mut value) { Lookup.pair(value) }
appRecord :: (mut {first: String, id: Int, hit: [Found(String), Missing]}) => mut {first: String, id: Int, hit: [Found(String), Missing]}
fn appRecord(mut value) { Lookup.record(value) }
appNested :: (mut [Outer([Inner(String, Int), Nothing]), Bare(String)]) => mut [Outer([Inner(String, Int), Nothing]), Bare(String)]
fn appNested(mut value) { Lookup.nested(value) }
`;

const RECURSIVE_MODULE = `alias HostError = [Broken(String), Bad(Lookup.Tree)]
type Lookup := {}
impl Lookup {
    type Tree := [Leaf(Int), Branch(List(Tree))]
    type Chain := [End, Link(Int, Chain)]
    tree :: (mut Tree) => mut Tree
    fn tree(mut t) { t }
    chain :: (mut Chain) => mut Chain
    fn chain(mut c) { c }
    failing :: (mut Int) ={HostError}> mut Tree
    fn failing(mut n) { Leaf(n) }
}

appTree :: (mut Lookup.Tree) => mut Lookup.Tree
fn appTree(mut t) { Lookup.tree(t) }
appChain :: (mut Lookup.Chain) => mut Lookup.Chain
fn appChain(mut c) { Lookup.chain(c) }
appFailing :: (mut Int) => mut [Ok(Lookup.Tree), Broken(String)]
fn appFailing(mut n) {
    try { Ok(Lookup.failing(n)) } catch {
        mut Broken(message) -> Broken(message)
        mut Bad(tree) -> Ok(tree)
    }
}
echoTree :: (mut Lookup.Tree) => mut Lookup.Tree
fn echoTree(mut t) { t }
`;

const HOSTED_MODULE = `
alias HostError = [BadRecord({code: U32, message: String}), Empty]
type Host := {}
impl Host {
    type Inner := { x: U32 }
    type Empty := {}
    type Payload := {
        u8: U8,
        u32: U32,
        i: Int,
        u64: U64,
        f: Float,
        b: Bool,
        s: String,
        bytes: Vector(U8),
        inner: Inner,
        empty: Empty
    }
    transform :: (mut Payload) ={HostError, !Stdout}> mut Payload
    fn transform(mut value) { value }
    failWith :: (mut U32) ={HostError}> mut ()
    fn failWith(mut n) { () }
    noop :: () => mut ()
    fn noop() { () }
}

run :: (mut Host.Payload) ={HostError}> mut Host.Payload
fn run(mut value) { Host.transform(value) }

recover :: (mut U32) => mut {ok: Bool, code: Int, message: String}
fn recover(mut n) {
    try {
        Host.failWith(n)
        {ok: true, code: 0, message: ""}
    } catch {
        mut BadRecord(e) -> {ok: false, code: Int.fromInteger(e.code), message: e.message}
        Empty -> {ok: false, code: 999, message: "empty"}
    }
}
`;

type CaseName =
    | 'scalar'
    | 'union-list'
    | 'recursive'
    | 'hosted-operations'
    | 'abi3-reference'
    | 'abi3-hosted';

const MODULES: Record<CaseName, string> = {
    scalar: SCALAR_MODULE,
    'union-list': UNION_LIST_MODULE,
    recursive: RECURSIVE_MODULE,
    'hosted-operations': HOSTED_MODULE,
    'abi3-reference': SCALAR_MODULE,
    'abi3-hosted': HOSTED_MODULE,
};

/** The module a case's hosted declarations and root import. */
const CASE_MODULE: Record<CaseName, 'Host' | 'Lookup'> = {
    scalar: 'Lookup',
    'union-list': 'Lookup',
    recursive: 'Lookup',
    'hosted-operations': 'Host',
    'abi3-reference': 'Lookup',
    'abi3-hosted': 'Host',
};

const OPERATIONS: Record<CaseName, { module: string; name: string }[]> = {
    scalar: [{ module: '/app/Lookup.lm', name: 'Lookup.plain' }],
    'union-list': [
        { module: '/app/Lookup.lm', name: 'Lookup.bytes' },
        { module: '/app/Lookup.lm', name: 'Lookup.pair' },
        { module: '/app/Lookup.lm', name: 'Lookup.record' },
        { module: '/app/Lookup.lm', name: 'Lookup.nested' },
    ],
    recursive: [
        { module: '/app/Lookup.lm', name: 'Lookup.tree' },
        { module: '/app/Lookup.lm', name: 'Lookup.chain' },
        { module: '/app/Lookup.lm', name: 'Lookup.failing' },
    ],
    'hosted-operations': [
        { module: '/app/Host.lm', name: 'Host.transform' },
        { module: '/app/Host.lm', name: 'Host.failWith' },
        { module: '/app/Host.lm', name: 'Host.noop' },
    ],
    'abi3-reference': [{ module: '/app/Lookup.lm', name: 'Lookup.plain' }],
    'abi3-hosted': [
        { module: '/app/Host.lm', name: 'Host.transform' },
        { module: '/app/Host.lm', name: 'Host.failWith' },
        { module: '/app/Host.lm', name: 'Host.noop' },
    ],
};

const EXPORTS: Record<CaseName, (profile: BoundaryProfile) => string[]> = {
    scalar: () => ['appPlain'],
    'union-list': () => ['appBytes', 'appPair', 'appRecord', 'appNested'],
    recursive: () => ['appTree', 'appChain', 'appFailing', 'echoTree'],
    // The TS profiles refuse to export a wrapper that can throw a declared hosted error; only
    // the wrapper that catches every error case is emittable there.
    'hosted-operations': (profile) =>
        profile === 'ts-node' || profile === 'ts-browser' ? ['recover'] : ['run', 'recover'],
    'abi3-reference': () => ['appPlain'],
    'abi3-hosted': (profile) =>
        profile === 'ts-node' || profile === 'ts-browser' ? ['recover'] : ['run', 'recover'],
};

const goStyle = (profile: BoundaryProfile): boolean => profile === 'go-native';

function buildCase(name: CaseName, profile: BoundaryProfile): ValidatedBoundary {
    const direct = isDirectWasmProfile(profile);
    const source = direct ? structuralRecords(MODULES[name]) : MODULES[name];
    const abiVersion = name.startsWith('abi3') ? 3 : 1;
    const module = CASE_MODULE[name];
    const fixture = buildBoundaryFixture({
        effectAliases: boundaryEffectAliases,
        root: '/app/main.lm',
        modules: {
            '/app/main.lm': `import ${module}\n()`,
            [`/app/${module}.lm`]: source,
        },
        operations: OPERATIONS[name].map((operation) => ({
            ...operation,
            ownerId: 'golden',
        })),
        exports: EXPORTS[name](profile).map((exportName) => ({ name: exportName })),
        profile,
        target: contractCheckTarget(profile),
        abiVersion,
        // The TS profiles require hosted operations to declare their adapter module; the other
        // profiles emit without an assembly declaration.
        ...(profile === 'ts-node' || profile === 'ts-browser'
            ? {
                  assembly: {
                      root: '/assembly',
                      profile,
                      declaration: {
                          module: 'host/ts',
                          entry: 'driver.ts',
                          operations: 'host.ts',
                      },
                  },
              }
            : {}),
    });
    const go = goStyle(profile);
    const bindings: BindingFileInput = {
        kind: 'parsed',
        file: {
            schemaVersion: 1,
            abiVersion,
            hosted: fixture.operations.map((operation, index) => ({
                operation: operation.id,
                symbol: go ? `Op${index}` : `host_${index}`,
            })),
            exports: fixture.exports.map((entry, index) => ({
                definition: entry.definition,
                symbol: go ? `App${index}` : `app_${index}`,
            })),
        },
    };
    fixture.spec.bindings = bindings;
    const result = fixture.validate();
    if (!result.ok) throw Error(JSON.stringify(result.diagnostics, null, 2));
    return result.value;
}

const ALL_PROFILES: readonly BoundaryProfile[] = [
    'c-native',
    'go-native',
    'ts-node',
    'ts-browser',
    'wasm-direct-node',
    'wasm-direct-browser',
];

/**
 * Which cases each profile must cover. ABI 3 (runtime values by reference) is available only on
 * the TypeScript profiles; every other profile carries the scalar, union/list, recursive and
 * hosted-operation cases.
 */
const COVERAGE: readonly {
    case: CaseName;
    profiles: readonly BoundaryProfile[];
}[] = [
    { case: 'scalar', profiles: ALL_PROFILES },
    { case: 'union-list', profiles: ALL_PROFILES },
    { case: 'recursive', profiles: ALL_PROFILES },
    { case: 'hosted-operations', profiles: ALL_PROFILES },
    { case: 'abi3-reference', profiles: ['ts-node', 'ts-browser'] },
    { case: 'abi3-hosted', profiles: ['ts-node', 'ts-browser'] },
];

const summary = (name: CaseName, emitted: EmittedBoundary) => ({
    case: name,
    profile: emitted.profile,
    inventory: emitted.inventory,
    loweringFingerprint: emitted.loweringFingerprint,
    abiFingerprint: emitted.abiFingerprint,
    recipe: emitted.recipe,
});

describe('emitBoundary golden output', () => {
    for (const { case: name, profiles } of COVERAGE) {
        for (const profile of profiles) {
            it(`${name} on ${profile}`, () => {
                const boundary = buildCase(name, profile);
                const emitted = emitBoundary(boundary, defaultBoundaryTargets, {
                    optimization: { optimize: false },
                    hostInterpreterSource,
                });
                expect(summary(name, emitted)).toMatchSnapshot();
            });
        }
    }
});
