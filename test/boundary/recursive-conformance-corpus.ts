// The recursive-conformance corpus and its one expected transcript, shared by
// recursive-conformance.test.ts (every profile) and the Chromium page test of the direct Wasm
// browser profile, so both prove the same program and the same text.
import { wasmTarget } from '@/src/backend/target.ts';
import { emitBoundary, type EmittedBoundary } from '@/src/boundary/index.ts';
import { defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { buildBoundaryFixture } from './fixture.ts';

// ---------------------------------------------------------------------------------------------
// The corpus. Types declared in an impl are public; the checked-error alias names `Lookup.Tree`.

export const CORPUS = `alias HostError = [Broken(String), Bad(Lookup.Tree)]
type Lookup := {}
impl Lookup {
    type Tree := [Leaf(Int), Branch(List(Tree))]
    type Chain := [End, Link(Int, Chain)]
    type A := [X(Int), Y(B)]
    type B := [Z, W(A)]
    type Msg := [Add(String), Done, Remove(Int)]
    type Node(m) := [Text(String), Column(List(Node(m))), Button(String, m)]
    tree :: (mut Tree) => mut Tree
    fn tree(mut t) { t }
    view :: (mut Node(Msg)) => mut Node(Msg)
    fn view(mut n) { n }
    failing :: (mut Int) ={HostError}> mut Tree
    fn failing(mut n) { Leaf(n) }
}

appTree :: (mut Lookup.Tree) => mut Lookup.Tree
fn appTree(mut t) { Lookup.tree(t) }
appChain :: (mut Lookup.Chain) => mut Lookup.Chain
fn appChain(mut c) { c }
appGrow :: (mut Lookup.Chain) => mut Lookup.Chain
fn appGrow(mut c) { Lookup.Chain.Link(0, c) }
appMutual :: (mut Lookup.A) => mut Lookup.A
fn appMutual(mut a) { a }
appSide :: (mut Lookup.B) => mut Lookup.B
fn appSide(mut b) { b }
appMsg :: (mut Lookup.Msg) => mut Lookup.Msg
fn appMsg(mut m) { m }
appView :: (mut Lookup.Node(Lookup.Msg)) => mut Lookup.Node(Lookup.Msg)
fn appView(mut n) { Lookup.view(n) }
appFailing :: (mut Int) => mut [Fine(Lookup.Tree), Bad(Lookup.Tree), Broke(String)]
fn appFailing(mut n) {
    try { Fine(Lookup.failing(n)) } catch {
        mut Bad(t) -> Bad(t)
        mut Broken(m) -> Broke(m)
    }
}
`;

export const HOSTED = ['tree', 'view', 'failing'];
export const EXPORTS = ['tree', 'chain', 'grow', 'mutual', 'side', 'msg', 'view', 'failing'];
export const pascal = (name: string) => name[0]!.toUpperCase() + name.slice(1);

/** The script every host runs, and the one transcript every profile must print. */
export const EXPECTED = [
    'tree [1 [] [2 [3]] 4] -> [2 [] [3 [4]] 5]',
    'tree host storage freed and producer released after the call: result intact',
    'tree leaf 7 -> 8',
    'tree [] -> []',
    'tree 20000 leaves -> 20000 leaves, first 1, last 20000',
    'mutual X(7) -> X(7)',
    'mutual Y(Z) -> Y(Z)',
    'mutual Y(W(X(8))) -> Y(W(X(8)))',
    'mutual Y(W(Y(W(X(9))))) -> Y(W(Y(W(X(9)))))',
    'side W(X(5)) -> W(X(5))',
    'side Z -> Z',
    'msg Add(milk) -> Add(milk)',
    'msg Done -> Done',
    'msg Remove(7) -> Remove(7)',
    'view Column(Text(title), Button(add, Add(milk)), Column(Button(remove, Remove(7))), Column())',
    '  -> Column(Text(title!), Button(add!, Add(milk)), Column(Button(remove!, Remove(7))), Column())',
    'chain 0 links -> 0 links',
    'chain 5 links -> 5 links',
    'chain 999 links -> 999 links',
    'chain 1000 links -> refused',
    'chain 100000 links -> refused',
    'grow 998 links -> 999 links',
    'grow 999 links -> refused',
    'tree 999 nested branches -> 999 nested branches, leaf 8',
    'tree 1000 nested branches -> refused',
    'tree 100000 nested branches -> refused',
    'tree that lists itself -> refused',
    'chain whose link is itself -> refused',
    'failing 1 -> Bad([1 [2 []] 1])',
    'failing 2 -> Broke(boom)',
    'failing 8 -> Fine(8)',
    'failing 4 -> Bad(999 nested branches)',
    'failing 3 -> refused',
    '',
].join('\n');

/**
 * The direct Wasm product of the corpus (`loader.mjs`, `program.wasm`, ...): the browser profile
 * for a page, the Node profile otherwise. The loader's symbols are `host<Name>` and `app<Name>`.
 */
export function emitDirect(
    profile: 'wasm-direct-node' | 'wasm-direct-browser',
    optimize: boolean,
): EmittedBoundary {
    const fixture = buildBoundaryFixture({
        root: '/main.lm',
        modules: { '/main.lm': 'import Lookup\n()', '/Lookup.lm': CORPUS },
        operations: HOSTED.map((name) => ({
            module: '/Lookup.lm',
            name: `Lookup.${name}`,
            ownerId: 'fixture',
        })),
        exports: EXPORTS.map((name) => ({ name: `app${pascal(name)}` })),
        profile,
        target: wasmTarget(
            profile === 'wasm-direct-browser' ? { runtime: 'wasm-direct-browser' } : {},
        ),
    });
    fixture.spec.bindings = {
        kind: 'parsed',
        file: {
            schemaVersion: 1,
            abiVersion: 1,
            hosted: fixture.operations.map((operation, n) => ({
                operation: operation.id,
                symbol: `host${pascal(HOSTED[n]!)}`,
            })),
            exports: fixture.exports.map((entry, n) => ({
                definition: entry.definition,
                symbol: `app${pascal(EXPORTS[n]!)}`,
            })),
        },
    };
    const checked = fixture.validate();
    if (!checked.ok) throw Error(JSON.stringify(checked.diagnostics));
    return emitBoundary(checked.value, defaultBoundaryTargets, { optimization: { optimize } });
}
