// Phase 8 of docs/plans/c-go-abi3-plan.md: the Go types and functions that a host of ABI 3 has.
//
//   1. a host       in another package, which reads and builds a value of every shape
//   2. names        stable, readable, and apart from each other and from the program's
//   3. fingerprint  the interface's, with the layouts in it
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { join } from 'node:path';
import { emitGoReferenceSource } from '@/src/backends/go/boundary.ts';
import { backendAvailable } from '../backend/backends.ts';
import {
    BINDINGS,
    boundaryOf,
    build,
    checked,
    emit,
    emitted,
    PROGRAM,
    removeStages,
    run,
    stage,
    type Program,
} from './go-reference.ts';

setDefaultTimeout(300_000);
afterAll(removeStages);
const go = backendAvailable('go');

const SHAPES: Program = {
    module: [
        'Probe',
        `type Probe = {}
impl Probe {
    type Id = {n: Int}
    type Pos = {x: Float, y: Float}
    type Msg = [Add(String), Done, Move(Int, Pos), Remove(Int)]
    type View(m) = [Text(String), Column(List(View(m))), Button(String, m)]
    type opaque Token = String
    type opaque Secret = [Hidden(List(Int)), Shown]
    type Tree = [Leaf, Node(Tree, Int, Tree)]
    type Color = [Red, Green, EOF]
    type Model = {
        at: Pos, color: Color, double: Bool, items: Vector(Int), note: Option(Id),
        pair: (Int, String), raw: Vector(U8), tags: List(String), token: Token, tree: Tree,
    }
    alias Err = [Bad(Model), Worse]
    token :: (String) => Token
    fn token(text) { Token.(text) }
    hosted step :: (mut ~Model, Msg, mut Model) ={Err}> mut Model
    hosted pick :: (Secret, {left: Int, right: String}, {b: [A(Int), B]}) => Option((Int, Pos))
}
`,
    ],
    app: `import pf.Probe
sum :: (Probe.Tree) => Int
fn sum(tree) {
    match tree {
        Leaf -> 0
        Node(left, n, right) -> sum(left) + n + sum(right)
    }
}
join :: (List(String)) => String
fn join(xs) {
    match xs {
        [] -> "."
        [x, ...rest] -> "\${x}\${join(rest)}"
    }
}
count :: (List(Probe.View(Probe.Msg))) => Int
fn count(xs) {
    match xs {
        [] -> 0
        [x, ...rest] -> sizeOf(x) + count(rest)
    }
}
sizeOf :: (Probe.View(Probe.Msg)) => Int
fn sizeOf(view) {
    match view {
        Column(children) -> 1 + count(children)
        _ -> 1
    }
}
sample :: () => Probe.Model
fn sample() {
    {
        at: {x: 1.5, y: 2.5}, color: EOF, double: true, items: [:3, 4, 5:], note: Some({n: 7}),
        pair: (8, "eight"), raw: [:U8.fromInteger(0), U8.fromInteger(255):], tags: ["a", "b"], token: Probe.token("t"),
        tree: Node(Node(Leaf, 1, Leaf), 2, Leaf),
    }
}
show :: (Probe.Model) => String
fn show(m) {
    let color = match m.color { Red -> "red"
      Green -> "green"
      EOF -> "eof" }
    let note = match m.note { Some(id) -> id.n
      None -> 0 }
    let (n, name) = m.pair
    "\${m.at.x} \${m.at.y} \${color} \${m.double} \${Vector.size(~m.items)} \${note} \${n} \${name} \${Vector.size(~m.raw)} \${join(m.tags)} \${sum(m.tree)}"
}`,
    exports: ['show', 'sample', 'sizeOf'],
};

const HOST = String.raw`package main

import (
	"fmt"
	"os"
	"runtime/debug"

	lm "host/laminar_generated/bindings"
)

type host struct{}

// The program calls neither, but the host needs them.
func (host) ProbeStep(a0 *lm.Probe_Model, a1 lm.Probe_Msg, a2 lm.Probe_Model) lm.LmProbeStepOutcome {
	return lm.LmProbeStepOutcome{}
}
func (host) ProbePick(a0 lm.Probe_Secret, a1 lm.Record_left_right, a2 lm.Record_b) lm.LmProbePickOutcome {
	return lm.LmProbePickOutcome{}
}

func must(ok bool, what string) {
	if !ok {
		panic("FAILED: " + what)
	}
}

func leaf() lm.Probe_Tree { return lm.Probe_Tree_make_Leaf() }
func model(from lm.Probe_Model) lm.Probe_Model {
	tags := lm.List_String_make_cons("a", lm.List_String_make_cons("b", lm.List_String_make_nil()))
	// An opaque value comes from the program: a host has no constructor for one.
	token := *lm.Probe_Model_at_token(&from)
	return lm.Probe_Model_make(lm.Probe_Pos_make(1.5, 2.5), lm.Probe_Color_make_EOF(), true,
		lm.Vector_Int{3, 4, 5}, lm.Option_Probe_Id_make_Some(lm.Probe_Id_make(7)),
		lm.Tuple_Int_String_make(8, "eight"), lm.Vector_U8{0, 255}, tags, token,
		lm.Probe_Tree_make_Node(lm.Probe_Tree_make_Node(leaf(), 1, leaf()), 2, leaf()))
}
func sum(tree lm.Probe_Tree) int64 {
	if tree.Tag == lm.Probe_Tree_Leaf {
		return 0
	}
	return sum(tree.Node.Item0) + tree.Node.Item1 + sum(tree.Node.Item2)
}

// Every member of a model.
func reads(i *lm.Instance) {
	m := model(i.Sample().Value)
	at := lm.Probe_Model_at_at(&m)
	must(*lm.Probe_Pos_at_x(at) == 1.5 && at.Pos.Item1 == 2.5, "at")
	must(lm.Probe_Model_at_color(&m).Tag == lm.Probe_Color_EOF, "color")
	must(*lm.Probe_Model_at_double(&m) && (*lm.Probe_Model_at_items(&m))[2] == 5, "items")
	note := lm.Probe_Model_at_note(&m)
	must(note.Tag == lm.Option_Probe_Id_Some && *lm.Probe_Id_at_n(&note.Some) == 7, "note")
	must(lm.Probe_Model_at_pair(&m).Item0 == 8 && (*lm.Probe_Model_at_raw(&m))[1] == 255, "raw")
	text := ""
	for l := *lm.Probe_Model_at_tags(&m); l.Tag == lm.List_String_cons; l = l.Cons.Item1 {
		text += l.Cons.Item0
	}
	must(text == "ab" && sum(*lm.Probe_Model_at_tree(&m)) == 3, "tags")
}

// The program reads what the host built as it reads its own.
func shows(i *lm.Instance) {
	own := i.Sample().Value
	built := model(own)
	fmt.Println(i.Show(own).Value)
	// A copy may be written, in every box, and the original keeps what it had.
	copied := lm.Probe_Model_dup(built)
	must(copied.Model != built.Model, "the same box")
	(*lm.Probe_Model_at_items(&copied))[0] = 30
	(*lm.Probe_Model_at_raw(&copied))[0] = 9
	lm.Probe_Model_at_tree(&copied).Node.Item0.Node.Item1 = 10
	lm.Probe_Model_at_tags(&copied).Cons.Item1.Cons.Item0 = "z"
	*lm.Probe_Model_at_color(&copied) = lm.Probe_Color_make_Red()
	*lm.Probe_Model_at_note(&copied) = lm.Option_Probe_Id_make_None()
	fmt.Println(i.Show(copied).Value)
	fmt.Println(i.Show(built).Value)
	must((*lm.Probe_Model_at_items(&built))[0] == 3 && (*lm.Probe_Model_at_raw(&built))[0] == 0, "vectors")
}

// A recursive tree with lists, messages in it, and the types of operations that nothing calls.
func views(i *lm.Instance) {
	children := lm.List_Probe_View_Probe_Msg_make_nil()
	for _, view := range []lm.Probe_View_Probe_Msg{
		lm.Probe_View_Probe_Msg_make_Button("go", lm.Probe_Msg_make_Move(2, lm.Probe_Pos_make(0, 1))),
		lm.Probe_View_Probe_Msg_make_Button("add", lm.Probe_Msg_make_Add("x")),
		lm.Probe_View_Probe_Msg_make_Text("hello"),
	} {
		children = lm.List_Probe_View_Probe_Msg_make_cons(view, children)
	}
	view := lm.Probe_View_Probe_Msg_make_Column(children)
	must(i.SizeOf(view).Value == 4, "size")
	last := lm.Probe_View_Probe_Msg_dup(view).Column.Cons.Item1.Cons.Item1.Cons.Item0.Button
	must(last.Item1.Tag == lm.Probe_Msg_Move && last.Item1.Move.Item0 == 2, "message")
	must(*lm.Probe_Pos_at_y(&last.Item1.Move.Item1) == 1, "position")
	fmt.Println(last.Item0, lm.Probe_Msg_make_Remove(3).Remove, lm.Probe_Msg_make_Done().Tag)
	r := lm.Record_left_right_make(5, "right")
	again := lm.Record_left_right_dup(r)
	*lm.Record_left_right_at_left(&again)++
	b := lm.Record_b_make(lm.Union_A_Int_B_make_A(9))
	fmt.Println(r.Item0, again.Item0, *lm.Record_left_right_at_right(&again), lm.Record_b_at_b(&b).A)
	pick := lm.Option_Tuple_Int_Probe_Pos_make_Some(lm.Tuple_Int_Probe_Pos_make(4, lm.Probe_Pos_make(0, 0)))
	bad := lm.Union_Bad_Probe_Model_Worse_make_Bad(model(i.Sample().Value))
	must(pick.Some.Item0 == 4 && *lm.Probe_Model_at_double(&bad.Bad), "constructors")
}

// A list far longer than the stack has frames for.
func lengths(*lm.Instance) {
	debug.SetMaxStack(1 << 20)
	list, tree := lm.List_String_make_nil(), leaf()
	for n := 0; n < 1000000; n++ {
		list = lm.List_String_make_cons("x", list)
		tree = lm.Probe_Tree_make_Node(leaf(), 1, tree)
	}
	copied, other := lm.List_String_dup(list), lm.Probe_Tree_dup(tree)
	must(copied.Cons != list.Cons && copied.Cons.Item1.Cons != list.Cons.Item1.Cons, "shared")
	must(other.Node != tree.Node && other.Node.Item2.Node != tree.Node.Item2.Node, "shared")
	count := 0
	for l := copied; l.Tag == lm.List_String_cons; l = l.Cons.Item1 {
		count++
	}
	for ; other.Tag == lm.Probe_Tree_Node; other = other.Node.Item2 {
		count++
	}
	fmt.Println(count)
}

func main() {
	instance, failure := lm.New(host{})
	must(failure == nil, "New")
	map[string]func(*lm.Instance){
		"reads": reads, "shows": shows, "views": views, "lengths": lengths,
	}[os.Args[1]](instance)
}
`;

for (const optimize of [false, true])
    describe.skipIf(!go)(`a Go host of values (optimized=${optimize})`, () => {
        let root: string;
        beforeAll(() => {
            root = build(emitted(SHAPES, { optimization: { optimize } }), HOST);
        });
        const scenarios = {
            reads: '',
            shows: [
                '1.5 2.5 eof true 3 7 8 eight 2 ab. 3\n',
                '1.5 2.5 red true 3 0 8 eight 2 az. 12\n',
                '1.5 2.5 eof true 3 7 8 eight 2 ab. 3\n',
            ].join(''),
            views: 'go 3 1\n5 6 right 9\n',
            lengths: '2000000\n',
        };
        for (const [scenario, printed] of Object.entries(scenarios))
            it(scenario, () => {
                const out = run(root, join(root, 'host'), [scenario]);
                expect([out.stderr, out.status, out.stdout]).toEqual(['', 0, printed]);
            });
    });

const bindings = (program: Program): string => emitted(program)[BINDINGS]!;
/** The published types that are structs, in order. */
const types = (text: string): string[] =>
    [...text.matchAll(/^type ([A-Z]\w*) struct/gm)]
        .map((m) => m[1]!)
        .filter((name) => !['Fatal', 'Instance'].includes(name));
/** Compiles the package. */
const compiles = (program: Program, options = {}) => {
    const root = stage({ ...emitted(program, options), 'go.mod': 'module host\n\ngo 1.24\n' });
    checked(root, 'go', ['vet', './...']);
};

describe('names', () => {
    const entry = (type: string, app = '', probe = ''): Program => ({
        app: `import pf.Probe\n${app}\nf :: (${type}) => Int\nfn f(x) { 0 }`,
        exports: ['f'],
        module: ['Probe', `type Probe = {}\nimpl Probe {\n${probe}\n}\n`],
    });

    it('follow from the types, whatever else the program has', () => {
        const model = 'type M = {a: Int, s: String}';
        const alone = types(bindings(entry('Probe.M', '', model)));
        expect(alone).toEqual(['Tuple_Int_String', 'Probe_M']);
        const crowded = entry(
            'Probe.M',
            `type Other = {b: Bool}
type Tuple_Int_String = [Clash]
g :: (Other, Tuple_Int_String) => Int
fn g(m, t) { 1 }
h :: () => Int
fn h() { g({b: true}, Clash) }`,
            model,
        );
        expect(types(bindings(crowded))).toEqual(alone);
        if (go) compiles(crowded);
    });

    it('tell apart types that would share one, and keep those of the bindings', () => {
        const program = entry(
            '(Unit, List(()), A_B, A(B), Host, Status, V1)',
            `type Unit = [Tank, Ship]
type A(b) = [A(b)]
type B = [B]
type A_B = [C]
type Host = {tag: Int}
type Status = [StatusOk, Tag(Int), Item0(Int)]
type V1 = [L1(Int), A1]`,
        );
        const names = types(bindings(program));
        expect(new Set(names).size).toBe(names.length);
        for (const name of ['Unit', 'Host', 'Status'])
            expect(
                names.filter((n) => RegExp(`^${name}_[0-9a-f]{8}$`).test(n)),
                name,
            ).toHaveLength(1);
        expect(names.filter((name) => /^A_B_[0-9a-f]{8}$/.test(name))).toHaveLength(2);
        if (go) compiles(program);
    });

    it('are exported only for what is published', () => {
        const program = emitted(SHAPES)[PROGRAM]!;
        const own = [...program.matchAll(/^(?:type|const|var|func) ([A-Z]\w*)/gm)].map(
            (m) => m[1]!,
        );
        // Copies need the program's own functions.
        expect(own.length).toBeGreaterThan(0);
        for (const name of own) expect(name).toEndWith('_dup');
    });

    it('are not taken from what Go or a function uses', () => {
        const program = entry(
            '(Probe.R, Kind)',
            'type Kind = [Tag(Int), Len(Int), Type(String), Range(Int, String)]',
            `type R = {dup: Int, make: Int, value: T, string: String, len: Int, type: Int}
             type T = [Func(Int), Nil, Map(String, Int)]`,
        );
        const text = bindings(program);
        expect(text).toContain('func Probe_R_at_type(value *Probe_R) *int64');
        if (go) compiles(program);
    });

    it('publish what an opaque type holds by value, with no way to make it', () => {
        const text = bindings(SHAPES);
        expect(text).toContain('// Opaque in Laminar: ');
        expect(text).toContain('type Probe_Secret struct {');
        expect(text).not.toContain('Probe_Secret_make');
        expect(text).toContain('type List_Int struct {');
        expect(text).not.toContain('List_Int_make');
    });

    it('publish a function, but only the record of one that an opaque type hides', () => {
        const hidden = 'type opaque F = [F((Int) ={![]}> Int)]';
        expect(bindings(entry('(Int) ={![]}> Int'))).toContain('type Fn_Int_to_Int_outcome = ');
        const text = bindings(entry('Probe.F', '', hidden));
        expect(text).toContain('type Hidden_Fn_Int_to_Int struct {');
        expect(text).not.toContain('Fn_Int_to_Int_outcome');
    });
});

describe('the interface fingerprint', () => {
    const token = (backing: string): Program => ({
        app: 'import pf.Probe\nf :: (Probe.Token) => Int\nfn f(x) { 0 }',
        exports: ['f'],
        module: ['Probe', `type Probe = {}\nimpl Probe {\n    type opaque Token = ${backing}\n}\n`],
    });

    it('has the layouts, which validation does not know', () => {
        const [int, text] = [token('Int'), token('String')];
        expect(boundaryOf(int).abiFingerprint).toBe(boundaryOf(text).abiFingerprint);
        const [a, b] = [emit(int).abiFingerprint, emit(text).abiFingerprint];
        expect(a).toMatch(/^sha256:[0-9a-f]{64}$/);
        expect(a).not.toBe(b);
    });

    it('and the bindings do not depend on how the program is compiled', () => {
        const [plain, optimized] = [false, true].map((optimize) =>
            emitGoReferenceSource(boundaryOf(SHAPES), { optimization: { optimize } }),
        );
        expect(plain!.bindings).toBe(optimized!.bindings);
        expect(plain!.program).not.toBe(optimized!.program);
    });
});
