/**
 * Record field defaults on every execution backend (docs/plans/record-field-defaults-plan.md,
 * stage 4). The samples are values only: defaults lower as ordinary constants, constructors
 * and records, so every backend must agree with the reference evaluator without a
 * default-specific path.
 */
import type { ExecutionSample } from './execution-samples.ts';

export const recordDefaultSamples: ExecutionSample[] = [
    {
        name: 'defaults of every literal shape',
        source: `type Color := [Red, Green]
type Box := { b: Bool = false, i: Int = -3, u: U64 = 18446744073709551615, f: Float = -0.0, c: Char = 'x', s: String = "hi\\n" }
type C := {
  color: Color = Color.Green,
  opt: Option(Int) = Some(7),
  list: List(Int) = [1, 2],
  vec: Vector(Int) = [:3, 4:],
  tup: (Int, Bool) = (3, true),
  rec: {a: Int} = {a: 9},
  box: Box = Box.{b: true},
  n: Int,
}
{ let c = C.{n: 0}
  let Box.{b, i, u, f, c: ch, s} = c.box
  (match c.color { Red -> 0; Green -> 1 }, match c.opt { None -> 0; Some(x) -> x }, c.list, c.vec, c.tup, c.rec.a, b, i, "\${u}", ch, s, f) }`,
        expected: [
            1,
            7,
            [1, 2],
            [3, 4],
            [3, true],
            9,
            true,
            -3,
            '18446744073709551615',
            'x',
            'hi\n',
            { number: '-0' },
        ],
    },
    {
        name: 'explicit values win, including zero, false and None',
        source: `type C := {a: Int = 1, b: Bool = true, o: Option(Int) = None}
{ let c = C.{a: 0, b: false, o: Some(9)}
 (c.a, c.b, match c.o { None -> 0; Some(x) -> x }) }`,
        expected: [0, false, 9],
    },
    {
        // A backend that lowered a default differently from the same written literal would
        // disagree here, even though both constructions look alike in the source.
        name: 'a default lowers like the literal it stands for',
        source: `type S := {w: U32 = 800, t: String = "x", o: Option(Int) = None, req: Bool}
{ let a = S.{req: true}
  let b = S.{w: 800, t: "x", o: None, req: true}
  (a.w, a.t, match a.o { None -> true; Some(_) -> false }, b.w, b.t, match b.o { None -> true; Some(_) -> false }) }`,
        expected: [800, 'x', true, 800, 'x', true],
    },
    {
        name: 'nested defaults and construction through an alias',
        source: `type P := {x: Int = 1, y: Int = 2, req: Int}
type A = P
fn make(): A { {req: 3} }
{ let a = make()
 (a.x, a.y, a.req) }`,
        expected: [1, 2, 3],
    },
    {
        name: 'integer defaults keep their exact text',
        source: `type Nums := {u8: U8 = 255, u32: U32 = 4294967295, u64: U64 = 18446744073709551615, i: Int = -9007199254740991, marker: Bool}
{ let n = Nums.{marker: true}
 "\${n.u8}/\${n.u32}/\${n.u64}/\${n.i}" }`,
        expected: '255/4294967295/18446744073709551615/-9007199254740991',
    },
    {
        name: 'an opaque type fills its own defaults',
        source: `type opaque O := {n: Int = 7, m: Int}
impl O {
 fn reveal(o: O) { let O.{n, m: _} = o
 n }
 fn make() { O.{m: 1} }
}
O.reveal(O.make())`,
        expected: 7,
    },
    {
        name: 'defaults are filled in dual mode too',
        source: `// laminar: dual
type P := {x: Int = 1, y: Int}
{ let mut p = P.{y: 2}
  p.x := 9
  (p.x, p.y) }`,
        expected: [9, 2],
    },
];
