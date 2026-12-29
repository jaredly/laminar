// Platform unions 07 stage 5: the `Option(t)` corpus and its one expected transcript, shared by
// option-conformance.test.ts (every profile). `Option` is an ordinary nominal sum, so the corpus
// passes options through hosted operations (the host transforms some of them), exported operations
// (the program copies them) and checked-error payloads.
//
// Each hosted operation is declared with a placeholder body; the host implements it. The host
// transforms are: `maybe` maps None to Some("from-host") and Some(s) to Some(s + "!"); `record`
// adds one to `n` and to every `Some` in `kids`; `failing` raises the declared errors listed in
// the host of each profile; the other hosted operations copy their argument unchanged.
import { wasmTarget } from '@/src/backend/target.ts';
import { emitBoundary, type BoundaryProfile, type EmittedBoundary } from '@/src/boundary/index.ts';
import { defaultBoundaryTargets } from '@/src/boundary-targets.ts';
import { buildBoundaryFixture, type BuildBoundaryFixtureInput } from './fixture.ts';

export const CORPUS = `alias HostError = [Broken(Option(String)), Bad(Option(Lookup.Tree))]
type Lookup = {}
impl Lookup {
    type Tree = [Leaf(Int), Branch(List(Tree))]
    type Rec = {name: Option(String), n: Int, kids: List(Option(Int))}
    type Shape = [Plain(Option(String)), Boxed(Option(Option(String))), Empty]
    type Chain = [End, Link(Int, Option(Chain))]
    maybe :: (Option(String)) => Option(String)
    fn maybe(o) { o }
    nested :: (Option(Option(String))) => Option(Option(String))
    fn nested(o) { o }
    record :: (Rec) => Rec
    fn record(r) { r }
    shape :: (Shape) => Shape
    fn shape(s) { s }
    tree :: (Option(Tree)) => Option(Tree)
    fn tree(t) { t }
    chain :: (Chain) => Chain
    fn chain(c) { c }
    failing :: (Int) ={HostError}> Option(Tree)
    fn failing(n) { Some(Leaf(n)) }
}
appMaybe :: (Option(String)) => Option(String)
fn appMaybe(o) { Lookup.maybe(o) }
appNested :: (Option(Option(String))) => Option(Option(String))
fn appNested(o) { Lookup.nested(o) }
appRecord :: (Lookup.Rec) => Lookup.Rec
fn appRecord(r) { Lookup.record(r) }
appShape :: (Lookup.Shape) => Lookup.Shape
fn appShape(s) { Lookup.shape(s) }
appTree :: (Option(Lookup.Tree)) => Option(Lookup.Tree)
fn appTree(t) { Lookup.tree(t) }
appChain :: (Lookup.Chain) => Lookup.Chain
fn appChain(c) { Lookup.chain(c) }
appFailing :: (Int) => [Fine(Option(Lookup.Tree)), Bad(Option(Lookup.Tree)), Broke(Option(String))]
fn appFailing(n) {
    try { Fine(Lookup.failing(n)) } catch {
        Bad(t) -> Bad(t)
        Broken(m) -> Broke(m)
    }
}
`;

/** Hosted operations, in the order the hosts declare them. */
export const HOSTED = ['maybe', 'nested', 'record', 'shape', 'tree', 'chain', 'failing'];
/** Exported operations; `app<Name>` in the program. */
export const EXPORTS = HOSTED;
export const pascal = (name: string) => name[0]!.toUpperCase() + name.slice(1);

/** The script every host runs, and the one transcript every profile must print. */
export const EXPECTED = [
    'maybe None -> Some(from-host)',
    'maybe Some(hi) -> Some(hi!)',
    'maybe Some() -> Some(!)',
    'nested None -> None',
    'nested Some(None) -> Some(None)',
    'nested Some(Some(inner)) -> Some(Some(inner))',
    'nested Some(invalid inner tag) -> refused',
    'nested invalid outer tag -> refused',
    'record {name: Some(x), n: 1, kids: [None, Some(2)]} -> {name: Some(x), n: 2, kids: [None, Some(3)]}',
    'record {name: None, n: 0, kids: []} -> {name: None, n: 1, kids: []}',
    'shape Plain(Some(p)) -> Plain(Some(p))',
    'shape Plain(None) -> Plain(None)',
    'shape Boxed(Some(None)) -> Boxed(Some(None))',
    'shape Boxed(None) -> Boxed(None)',
    'shape Empty -> Empty',
    'tree None -> None',
    'tree Some([1 [] [2 [3]] 4]) -> Some([1 [] [2 [3]] 4])',
    'tree host storage freed and producer released after the call: result intact',
    'tree Some(7) -> Some(7)',
    'tree Some([]) -> Some([])',
    'tree that lists itself -> refused',
    'chain End -> End',
    'chain 3 links -> Link(1, Some(Link(2, Some(Link(3, None)))))',
    'failing 0 -> Fine(None)',
    'failing 1 -> Bad(Some([1 [2 []] 1]))',
    'failing 2 -> Broke(Some(boom))',
    'failing 3 -> Broke(None)',
    'failing 4 -> Bad(None)',
    'failing 5 -> Fine(Some(5))',
    '',
].join('\n');

/** The fixture for one profile; the caller sets the bindings file and validates. */
export function fixtureFor(
    profile: BoundaryProfile,
    target: BuildBoundaryFixtureInput['target'],
    assembly?: BuildBoundaryFixtureInput['assembly'],
) {
    return buildBoundaryFixture({
        root: '/main.lm',
        modules: { '/main.lm': 'import Lookup\n()', '/Lookup.lm': CORPUS },
        operations: HOSTED.map((name) => ({
            module: '/Lookup.lm',
            name: `Lookup.${name}`,
            ownerId: 'fixture',
        })),
        exports: EXPORTS.map((name) => ({ name: `app${pascal(name)}` })),
        profile,
        target,
        ...(assembly ? { assembly } : {}),
    });
}

/** The direct Wasm product of the corpus: `wasm-direct-node` or `wasm-direct-browser`. */
export function emitDirect(
    profile: 'wasm-direct-node' | 'wasm-direct-browser',
    optimize: boolean,
): EmittedBoundary {
    const fixture = fixtureFor(
        profile,
        wasmTarget(profile === 'wasm-direct-browser' ? { runtime: 'wasm-direct-browser' } : {}),
    );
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
