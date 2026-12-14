import { buildBoundaryFixture } from '../../src/boundary/index.ts';
import { wasmTarget } from '../../src/backend/target.ts';
import { boundaryEffectAliases, cNativeTarget } from './helpers.ts';

const cTarget = cNativeTarget;

export const HOST_MODULE = `
type HostError = [BadRecord({code: U32, message: String}), Empty]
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
    transform :: (Payload) ={HostError, !Stdout}> Payload
    fn transform(value) { value }
    failWith :: (U32) ={HostError}> ()
    fn failWith(n) { () }
    noop :: () => ()
    fn noop() { () }
}

run :: (Host.Payload) ={HostError}> Host.Payload
fn run(value) { Host.transform(value) }

recover :: (U32) => {ok: Bool, code: Int, message: String}
fn recover(n) {
    try {
        Host.failWith(n)
        {ok: true, code: 0, message: ""}
    } catch {
        BadRecord(e) -> {ok: false, code: Int.fromInteger(e.code), message: e.message}
        Empty -> {ok: false, code: 999, message: "empty"}
    }
}

throwOwn :: (U32) ={HostError}> U32
fn throwOwn(n) {
    if dup(~n) == 0 then n else throw BadRecord({code: n, message: "own"})
}

fatal :: () => ()
fn fatal() { Host.noop() }
`;

export const SECRET_MODULE = `
type opaque Secret := { x: Int }
impl Secret {
    make :: (Int) => Secret
    fn make(x) { if dup(~x) < 0 then Secret.{x: 0} else Secret.{x: x} }
    reveal :: (Secret) => { x: Int }
    fn reveal(s) { let Secret.{x} = s\n {x: x} }
}
revealSecret :: (Int) => { x: Int }
fn revealSecret(x) { Secret.reveal(Secret.make(x)) }
`;

export const MAIN_MODULE = `import Host
import Secret
()`;

/**
 * Nominal records (`type X := {...}`) are single-case union layouts, which the direct Wasm wire
 * model leaves to stage 3; the wasm variant declares the same records as structural aliases.
 */
const structuralRecords = (source: string): string =>
    source.replace(/type (Inner|Empty|Payload) := /g, 'type $1 = ');

export function buildRich(
    profile: 'c-native' | 'go-native' | 'wasm-direct-node' = 'c-native',
    target = profile === 'wasm-direct-node' ? wasmTarget() : cTarget,
    mode: 'pure' | 'dual' = 'pure',
) {
    const fixture = buildBoundaryFixture({
        effectAliases: boundaryEffectAliases,
        root: '/app/main.lm',
        modules: {
            '/app/main.lm': MAIN_MODULE,
            '/app/Host.lm': (() => {
                const source =
                    mode === 'dual' ? HOST_MODULE.replace('dup(~n)', 'dup(n)') : HOST_MODULE;
                return profile === 'wasm-direct-node' ? structuralRecords(source) : source;
            })(),
            '/app/Secret.lm':
                mode === 'dual' ? SECRET_MODULE.replace('dup(~x)', 'dup(x)') : SECRET_MODULE,
        },
        operations: [
            { module: '/app/Host.lm', name: 'Host.transform', ownerId: 'fixture' },
            { module: '/app/Host.lm', name: 'Host.failWith', ownerId: 'fixture' },
            { module: '/app/Host.lm', name: 'Host.noop', ownerId: 'fixture' },
        ],
        exports: [
            { name: 'run' },
            { name: 'recover' },
            { name: 'throwOwn' },
            { name: 'fatal' },
            { name: 'revealSecret' },
        ],
        profile,
        target,
        mode,
    });
    fixture.spec.bindings = {
        kind: 'parsed',
        file: {
            schemaVersion: 1,
            abiVersion: 1,
            hosted: fixture.operations.map((op, i) => ({
                operation: op.id,
                symbol: profile === 'go-native' ? `Op${i}` : `host_${i}`,
            })),
            exports: fixture.exports.map((entry, i) => ({
                definition: entry.definition,
                symbol:
                    profile === 'c-native'
                        ? `app_${i}`
                        : profile === 'wasm-direct-node'
                          ? ['run', 'recover', 'throwOwn', 'fatal', 'revealSecret'][i]!
                          : ['Run', 'Recover', 'ThrowOwn', 'FatalEntry', 'RevealSecret'][i]!,
            })),
        },
    };
    return fixture;
}
