import { expect, it } from 'bun:test';
import { stringify } from '../parser-generator/lexer.ts';
import { lconcrete, printConcreteProgram } from '../src/concrete-ir/print-concrete.ts';
import { compileConcreteProgram } from '../src/concrete-ir/lower-concrete.ts';
import { cTestTarget } from './backend/test-target.ts';
import { typedProgram } from './backend/typed-program.ts';
import type { ConcreteBlock, ConcreteInstruction } from '../src/concrete-ir/concrete-ir.ts';
const compile = (text: string) => {
    const p = typedProgram(text);
    return compileConcreteProgram(p, cTestTarget('test'), [
        { unit: p.units.at(-1)!.id, arguments: [] },
    ]);
};
const walk = (b: ConcreteBlock): ConcreteInstruction[] =>
    b.instructions.flatMap((i) => [
        i,
        ...(i.op === 'scope'
            ? walk(i.body)
            : i.op === 'case'
              ? i.cases.flatMap((c) => walk(c.body))
              : []),
    ]);
it('prints generic variants with compact cross-references through lexer nodes', () => {
    const p = compile('fn id(mut x) x\n(id(1), id(true))');
    const text = stringify(lconcrete(p));
    expect(printConcreteProgram(p)).toBe(text);
    expect(text).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "i686-unknown-linux-gnu" 32bit little c11 native
      toolchain clang "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L3, L4, L2, L5)
          abis (abi0, abi1, abi2, abi3)
          code (id0, id1, entry0)
      }
      layouts {
          L0 = unit
          L1 = bool
          L2 = i64
          L3 = record {
              item0: L2
              item1: L1
          }
          L4 = record environment
          L5 = record callable {
              environment: ptr<void>
              dispose: code<abi1>
          }
      }
      abis {
          abi0 = (env: ptr<void>, L1) -> L1
          abi1 = (env: ptr<void>) -> L0
          abi2 = (env: ptr<void>, L2) -> L2
          abi3 = (env: ptr<void>) -> L3
      }
      wrappers {
          wrap0 : abi1 env L4 = dispose () drop-captures-and-free
          wrap1 : abi1 env L4 = dispose () drop-captures-and-free
          wrap2 : abi2 env L4 = invoke id0 transfer-captures-and-free
          wrap3 : abi0 env L4 = invoke id1 transfer-captures-and-free
          wrap4 : abi1 env L4 = dispose () drop-captures-and-free
          wrap5 : abi1 env L4 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L5 env L4 {dispose wrap4}
          callable1 : L5 env L4 {dispose wrap1}
          callable2 : L5 env L4 {dispose wrap5}
          callable3 : L5 env L4 {dispose wrap0}
      }
      fn id0($x: L2) : abi2 env L4 {
          %0: L2 = move $x
          return %0 : L2
          cleanup {drop $x}
      }
      fn id1($x: L1) : abi0 env L4 {
          %0: L1 = move $x
          return %0 : L1
          cleanup {drop $x}
      }
      fn entry0() : abi3 env L0 {
          %0: L5 = make-callable callable2 {}
          %1: L2 = 1
          %2: L2 = %0(%1) via wrap2 : abi2
          %3: L5 = make-callable callable1 {}
          %4: L1 = true
          %5: L1 = %3(%4) via wrap3 : abi0
          %6: L3 = (%2, %5)
          return %6 : L3
      }"
    `);
});
it('prints nested lens topology, loans, and deferred restoration cleanup', () => {
    const p = compile(
        'fn first(mut ~(x, y)) ~x\n{let mut pair = ((1, 2), 3)\n first(~pair) := true\n pair}',
    );
    const text = printConcreteProgram(p);
    expect(text).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "i686-unknown-linux-gnu" 32bit little c11 native
      toolchain clang "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L2, L4, L5, L3, L7, L8, L9, L10, L6, L11)
          abis (abi0, abi1, abi2, abi3, abi4, abi5)
          code (first0, entry0)
      }
      layouts {
          L0 = record thin {
              read: ptr<L10>
              replacement: ptr<L7>
              restore: code<abi2>
              context: ptr<void>
          }
          L1 = unit
          L2 = record thin {
              read: ptr<L6>
              restore: code<abi3>
              context: ptr<void>
          }
          L3 = record thin {
              read: ptr<L9>
              replacement: ptr<L5>
              restore: code<abi4>
              context: ptr<void>
          }
          L4 = record scattered {
              item0: L3
              item1: L2
              restore: code<abi2>
              context: ptr<void>
          }
          L5 = bool
          L6 = i64
          L7 = record {
              item0: L5
              item1: L6
          }
          L8 = record environment
          L9 = record {
              item0: L6
              item1: L6
          }
          L10 = record {
              item0: L9
              item1: L6
          }
          L11 = record callable {
              environment: ptr<void>
              dispose: code<abi0>
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L1
          abi1 = (env: ptr<void>, L4) -> L3
          abi2 = (env: ptr<void>, L7) -> L1
          abi3 = (env: ptr<void>, L6) -> L1
          abi4 = (env: ptr<void>, L5) -> L1
          abi5 = (env: ptr<void>) -> L7
      }
      wrappers {
          wrap0 : abi1 env L8 = invoke first0 transfer-captures-and-free
          wrap1 : abi0 env L8 = dispose () drop-captures-and-free
          wrap2 : abi0 env L8 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L11 env L8 {dispose wrap1}
          callable1 : L11 env L8 {dispose wrap2}
      }
      fn first0(lens $p0 ($p0.0, $p0.1): L4) : abi1 env L8 {
          %0: L3 = acquire $p0.0
          return %0 : L3
          cleanup after-restore {restored $p0 : (Bool, Int)}
      }
      fn entry0() : abi5 env L1 {
          %0: L6 = 1
          %1: L6 = 2
          %2: L9 = (%0, %1)
          %3: L6 = 3
          %4: L10 = (%2, %3)
          %5: L7 = scope {
              bind $pair = %4
              %6: L0 = acquire $pair
              %7: L11 = make-callable callable1 {}
              %8: L3 = %7(%6) via wrap0 : abi1
              %9: L5 = true
              %10: L9 = swap(%8, %9)
              %11: L7 = scope {
                  bind _ = %10
                  %12: L7 = move $pair
                  return %12 : L7
              }
              return %11 : L7
              cleanup {drop $pair}
          }
          return %5 : L7
      }"
    `);
    const alias = printConcreteProgram(compile('{let mut x = 1\n {let y = ~x\n y := 2}\n x}'));
    expect(alias).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "i686-unknown-linux-gnu" 32bit little c11 native
      toolchain clang "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L2)
          abis (abi0, abi1)
          code (entry0)
      }
      layouts {
          L0 = unit
          L1 = record thin {
              read: ptr<L2>
              restore: code<abi1>
              context: ptr<void>
          }
          L2 = i64
      }
      abis {
          abi0 = (env: ptr<void>) -> L2
          abi1 = (env: ptr<void>, L2) -> L0
      }
      wrappers {}
      callables {}
      fn entry0() : abi0 env L0 {
          %0: L2 = 1
          %1: L2 = scope {
              bind $x = %0
              %2: L1 = acquire $x
              %3: L2 = scope {
                  borrow loan0 = %2
                  %4: L1 = acquire $x@loan0
                  %5: L2 = 2
                  %6: L2 = swap(%4, %5)
                  return %6 : L2
                  cleanup {release loan0}
              }
              %7: L2 = scope {
                  bind _ = %3
                  %8: L2 = move $x
                  return %8 : L2
              }
              return %7 : L2
              cleanup {drop $x}
          }
          return %1 : L2
      }"
    `);
});
it('prints captures and disposer contracts for affine closures', () => {
    const text = printConcreteProgram(compile('{let mut x = 1\n let mut f = fn (()) x\n f(())}'));
    expect(text).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "i686-unknown-linux-gnu" 32bit little c11 native
      toolchain clang "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L2, L3, L1, L4)
          abis (abi0, abi1, abi2)
          code (lambda0, entry0)
      }
      layouts {
          L0 = unit
          L1 = i64
          L2 = record environment {capture0: L1}
          L3 = record environment
          L4 = record callable {
              environment: ptr<void>
              dispose: code<abi0>
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L0
          abi1 = (env: ptr<void>) -> L1
          abi2 = (env: ptr<void>, L0) -> L1
      }
      wrappers {
          wrap0 : abi0 env L2 = dispose (L1) drop-captures-and-free
          wrap1 : abi2 env L2 = invoke lambda0 transfer-captures-and-free
          wrap2 : abi0 env L3 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L4 env L3 {dispose wrap2}
          callable1 : L4 env L2 {dispose wrap0}
      }
      fn lambda0((): L0) : abi2 env L2 captures (capture0 $x: L1) {
          %0: L1 = move $x
          return %0 : L1
          cleanup {drop $x}
      }
      fn entry0() : abi1 env L0 {
          %0: L1 = 1
          %1: L1 = scope {
              bind $x = %0
              %2: L1 = move $x
              %3: L4 = make-callable callable1 {capture0 <- %2}
              %4: L1 = scope {
                  bind $f = %3
                  %5: L4 = move $f
                  %6: L0 = ()
                  %7: L1 = %5(%6) via wrap1 : abi2
                  return %7 : L1
                  cleanup {drop $f}
              }
              return %4 : L1
              cleanup {drop $x}
          }
          return %1 : L1
      }"
    `);
});
it('prints all concrete instructions: scalar', () => {
    const p = compile('{let mut x = 1\n x + 2}'),
        before = JSON.stringify(p);
    expect(printConcreteProgram(p)).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "i686-unknown-linux-gnu" 32bit little c11 native
      toolchain clang "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L2, L3)
          abis (abi0, abi1, abi2)
          code (entry0)
      }
      layouts {
          L0 = unit
          L1 = record environment
          L2 = i64
          L3 = record callable {
              environment: ptr<void>
              dispose: code<abi0>
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L0
          abi1 = (env: ptr<void>) -> L2
          abi2 = (env: ptr<void>, L2, L2) -> L2
      }
      wrappers {
          wrap0 : abi0 env L1 = dispose () drop-captures-and-free
          wrap1 : abi0 env L1 = dispose () drop-captures-and-free
          wrap2 : abi2 env L1 = native "native/+" no-environment
      }
      callables {
          callable0 : L3 env L1 {dispose wrap0}
          callable1 : L3 env L1 {dispose wrap1}
      }
      fn entry0() : abi1 env L0 {
          %0: L2 = 1
          %1: L2 = scope {
              bind $x = %0
              %2: L2 = move $x
              %3: L2 = 2
              %4: L2 = native/+(%2, %3) via wrap2 : abi2
              return %4 : L2
              cleanup {drop $x}
          }
          return %1 : L2
      }"
    `);
    expect(JSON.stringify(p)).toBe(before);
});
it('prints all concrete instructions: tuple', () => {
    const p = compile('(1, true, ())'),
        before = JSON.stringify(p);
    expect(printConcreteProgram(p)).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "i686-unknown-linux-gnu" 32bit little c11 native
      toolchain clang "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L2, L3)
          abis (abi0)
          code (entry0)
      }
      layouts {
          L0 = unit
          L1 = bool
          L2 = i64
          L3 = record {
              item0: L2
              item1: L1
              item2: L0
          }
      }
      abis {abi0 = (env: ptr<void>) -> L3}
      wrappers {}
      callables {}
      fn entry0() : abi0 env L0 {
          %0: L2 = 1
          %1: L1 = true
          %2: L0 = ()
          %3: L3 = (%0, %1, %2)
          return %3 : L3
      }"
    `);
    expect(JSON.stringify(p)).toBe(before);
});
it('prints all concrete instructions: generic-calls', () => {
    const p = compile('fn id(mut x) x\n(id(1), id(true))'),
        before = JSON.stringify(p);
    expect(printConcreteProgram(p)).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "i686-unknown-linux-gnu" 32bit little c11 native
      toolchain clang "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L3, L4, L2, L5)
          abis (abi0, abi1, abi2, abi3)
          code (id0, id1, entry0)
      }
      layouts {
          L0 = unit
          L1 = bool
          L2 = i64
          L3 = record {
              item0: L2
              item1: L1
          }
          L4 = record environment
          L5 = record callable {
              environment: ptr<void>
              dispose: code<abi1>
          }
      }
      abis {
          abi0 = (env: ptr<void>, L1) -> L1
          abi1 = (env: ptr<void>) -> L0
          abi2 = (env: ptr<void>, L2) -> L2
          abi3 = (env: ptr<void>) -> L3
      }
      wrappers {
          wrap0 : abi1 env L4 = dispose () drop-captures-and-free
          wrap1 : abi1 env L4 = dispose () drop-captures-and-free
          wrap2 : abi2 env L4 = invoke id0 transfer-captures-and-free
          wrap3 : abi0 env L4 = invoke id1 transfer-captures-and-free
          wrap4 : abi1 env L4 = dispose () drop-captures-and-free
          wrap5 : abi1 env L4 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L5 env L4 {dispose wrap4}
          callable1 : L5 env L4 {dispose wrap1}
          callable2 : L5 env L4 {dispose wrap5}
          callable3 : L5 env L4 {dispose wrap0}
      }
      fn id0($x: L2) : abi2 env L4 {
          %0: L2 = move $x
          return %0 : L2
          cleanup {drop $x}
      }
      fn id1($x: L1) : abi0 env L4 {
          %0: L1 = move $x
          return %0 : L1
          cleanup {drop $x}
      }
      fn entry0() : abi3 env L0 {
          %0: L5 = make-callable callable2 {}
          %1: L2 = 1
          %2: L2 = %0(%1) via wrap2 : abi2
          %3: L5 = make-callable callable1 {}
          %4: L1 = true
          %5: L1 = %3(%4) via wrap3 : abi0
          %6: L3 = (%2, %5)
          return %6 : L3
      }"
    `);
    expect(JSON.stringify(p)).toBe(before);
});
it('prints all concrete instructions: annotated-generic', () => {
    const p = compile('id :: (mut a) => mut a\nfn id(mut x) x\nid(2)'),
        before = JSON.stringify(p);
    expect(printConcreteProgram(p)).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "i686-unknown-linux-gnu" 32bit little c11 native
      toolchain clang "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L2, L3)
          abis (abi0, abi1, abi2)
          code (id0, entry0)
      }
      layouts {
          L0 = unit
          L1 = record environment
          L2 = i64
          L3 = record callable {
              environment: ptr<void>
              dispose: code<abi0>
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L0
          abi1 = (env: ptr<void>) -> L2
          abi2 = (env: ptr<void>, L2) -> L2
      }
      wrappers {
          wrap0 : abi0 env L1 = dispose () drop-captures-and-free
          wrap1 : abi0 env L1 = dispose () drop-captures-and-free
          wrap2 : abi2 env L1 = invoke id0 transfer-captures-and-free
      }
      callables {
          callable0 : L3 env L1 {dispose wrap1}
          callable1 : L3 env L1 {dispose wrap0}
      }
      fn id0($x: L2) : abi2 env L1 {
          %0: L2 = move $x
          return %0 : L2
          cleanup {drop $x}
      }
      fn entry0() : abi1 env L0 {
          %0: L3 = make-callable callable0 {}
          %1: L2 = 2
          %2: L2 = %0(%1) via wrap2 : abi2
          return %2 : L2
      }"
    `);
    expect(JSON.stringify(p)).toBe(before);
});
it('prints all concrete instructions: narrow-contract', () => {
    const p = compile('id :: (mut Float) => mut Float\nfn id(mut x) x\nid(2)'),
        before = JSON.stringify(p);
    expect(printConcreteProgram(p)).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "i686-unknown-linux-gnu" 32bit little c11 native
      toolchain clang "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L2, L3)
          abis (abi0, abi1, abi2)
          code (id0, entry0)
      }
      layouts {
          L0 = unit
          L1 = f64
          L2 = record environment
          L3 = record callable {
              environment: ptr<void>
              dispose: code<abi2>
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L1
          abi1 = (env: ptr<void>, L1) -> L1
          abi2 = (env: ptr<void>) -> L0
      }
      wrappers {
          wrap0 : abi1 env L2 = invoke id0 transfer-captures-and-free
          wrap1 : abi2 env L2 = dispose () drop-captures-and-free
          wrap2 : abi2 env L2 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L3 env L2 {dispose wrap1}
          callable1 : L3 env L2 {dispose wrap2}
      }
      fn id0($x: L1) : abi1 env L2 {
          %0: L1 = move $x
          return %0 : L1
          cleanup {drop $x}
      }
      fn entry0() : abi0 env L0 {
          %0: L3 = make-callable callable1 {}
          %1: L1 = 2
          %2: L1 = %0(%1) via wrap0 : abi1
          return %2 : L1
      }"
    `);
    expect(JSON.stringify(p)).toBe(before);
});
it('prints all concrete instructions: thin-update', () => {
    const p = compile('fn inc(mut ~x) {x := x + 1}\n{let mut x = 1\n inc(~x)\n x}'),
        before = JSON.stringify(p);
    expect(printConcreteProgram(p)).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "i686-unknown-linux-gnu" 32bit little c11 native
      toolchain clang "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L2, L3, L4, L5)
          abis (abi0, abi1, abi2, abi3, abi4)
          code (inc0, entry0)
      }
      layouts {
          L0 = record thin {
              read: ptr<L1>
              replacement: ptr<L4>
              restore: code<abi4>
              context: ptr<void>
          }
          L1 = unit
          L2 = record thin {
              read: ptr<L4>
              restore: code<abi4>
              context: ptr<void>
          }
          L3 = record environment
          L4 = i64
          L5 = record callable {
              environment: ptr<void>
              dispose: code<abi1>
          }
      }
      abis {
          abi0 = (env: ptr<void>, L2) -> L1
          abi1 = (env: ptr<void>) -> L1
          abi2 = (env: ptr<void>) -> L4
          abi3 = (env: ptr<void>, L4, L4) -> L4
          abi4 = (env: ptr<void>, L4) -> L1
      }
      wrappers {
          wrap0 : abi1 env L3 = dispose () drop-captures-and-free
          wrap1 : abi1 env L3 = dispose () drop-captures-and-free
          wrap2 : abi1 env L3 = dispose () drop-captures-and-free
          wrap3 : abi0 env L3 = invoke inc0 transfer-captures-and-free
          wrap4 : abi3 env L3 = native "native/+" no-environment
          wrap5 : abi1 env L3 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L5 env L3 {dispose wrap2}
          callable1 : L5 env L3 {dispose wrap0}
          callable2 : L5 env L3 {dispose wrap5}
          callable3 : L5 env L3 {dispose wrap1}
      }
      fn inc0(lens $p0 $p0: L2) : abi0 env L3 {
          %0: L0 = acquire $p0
          %1: L4 = move $p0
          %2: L4 = 1
          %3: L4 = native/+(%1, %2) via wrap4 : abi3
          %4: L1 = swap(%0, %3)
          return %4 : L1
          cleanup {restored $p0 : Int}
      }
      fn entry0() : abi2 env L1 {
          %0: L4 = 1
          %1: L4 = scope {
              bind $x = %0
              %2: L2 = acquire $x
              %3: L5 = make-callable callable3 {}
              %4: L1 = %3(%2) via wrap3 : abi0
              %5: L4 = scope {
                  bind _ = %4
                  %6: L4 = move $x
                  return %6 : L4
              }
              return %5 : L4
              cleanup {drop $x}
          }
          return %1 : L4
      }"
    `);
    expect(JSON.stringify(p)).toBe(before);
});
it('prints all concrete instructions: scattered-update', () => {
    const p = compile(
            'fn inc(mut ~(x, y)) {x := x + 1}\n{let mut a = 1\n let mut b = 2\n inc(~(a, b))\n (a, b)}',
        ),
        before = JSON.stringify(p);
    expect(printConcreteProgram(p)).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "i686-unknown-linux-gnu" 32bit little c11 native
      toolchain clang "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L2, L3, L5, L4, L6, L7)
          abis (abi0, abi1, abi2, abi3, abi4, abi5)
          code (inc0, entry0)
      }
      layouts {
          L0 = record thin {
              read: ptr<L1>
              replacement: ptr<L4>
              restore: code<abi2>
              context: ptr<void>
          }
          L1 = unit
          L2 = record thin {
              read: ptr<L4>
              restore: code<abi2>
              context: ptr<void>
          }
          L3 = record environment
          L4 = i64
          L5 = record {
              item0: L4
              item1: L4
          }
          L6 = record callable {
              environment: ptr<void>
              dispose: code<abi0>
          }
          L7 = record scattered {
              item0: L2
              item1: L2
              restore: code<abi3>
              context: ptr<void>
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L1
          abi1 = (env: ptr<void>, L4, L4) -> L4
          abi2 = (env: ptr<void>, L4) -> L1
          abi3 = (env: ptr<void>, L5) -> L1
          abi4 = (env: ptr<void>) -> L5
          abi5 = (env: ptr<void>, L7) -> L1
      }
      wrappers {
          wrap0 : abi0 env L3 = dispose () drop-captures-and-free
          wrap1 : abi0 env L3 = dispose () drop-captures-and-free
          wrap2 : abi5 env L3 = invoke inc0 transfer-captures-and-free
          wrap3 : abi1 env L3 = native "native/+" no-environment
          wrap4 : abi0 env L3 = dispose () drop-captures-and-free
          wrap5 : abi0 env L3 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L6 env L3 {dispose wrap5}
          callable1 : L6 env L3 {dispose wrap0}
          callable2 : L6 env L3 {dispose wrap4}
          callable3 : L6 env L3 {dispose wrap1}
      }
      fn inc0(lens $p0 ($p0.0, $p0.1): L7) : abi5 env L3 {
          %0: L0 = acquire $p0.0
          %1: L4 = move $p0.0
          %2: L4 = 1
          %3: L4 = native/+(%1, %2) via wrap3 : abi1
          %4: L1 = swap(%0, %3)
          return %4 : L1
          cleanup {restored $p0 : (Int, Int)}
      }
      fn entry0() : abi4 env L1 {
          %0: L4 = 1
          %1: L5 = scope {
              bind $a = %0
              %2: L4 = 2
              %3: L5 = scope {
                  bind $b = %2
                  %4: L2 = acquire $a
                  %5: L2 = acquire $b
                  %6: L7 = lens-tuple(%4, %5)
                  %7: L6 = make-callable callable3 {}
                  %8: L1 = %7(%6) via wrap2 : abi5
                  %9: L5 = scope {
                      bind _ = %8
                      %10: L4 = move $a
                      %11: L4 = move $b
                      %12: L5 = (%10, %11)
                      return %12 : L5
                  }
                  return %9 : L5
                  cleanup {drop $b}
              }
              return %3 : L5
              cleanup {drop $a}
          }
          return %1 : L5
      }"
    `);
    expect(JSON.stringify(p)).toBe(before);
});
it('prints all concrete instructions: thin-pair-update', () => {
    const p = compile('fn inc(mut ~(x, y)) {x := x + 1}\n{let mut x = (1, 2)\n inc(~x)\n x}'),
        before = JSON.stringify(p);
    expect(printConcreteProgram(p)).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "i686-unknown-linux-gnu" 32bit little c11 native
      toolchain clang "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L2, L3, L4, L6, L5, L7, L8)
          abis (abi0, abi1, abi2, abi3, abi4, abi5)
          code (inc0, entry0)
      }
      layouts {
          L0 = record thin {
              read: ptr<L1>
              replacement: ptr<L5>
              restore: code<abi2>
              context: ptr<void>
          }
          L1 = unit
          L2 = record thin {
              read: ptr<L5>
              restore: code<abi2>
              context: ptr<void>
          }
          L3 = record environment
          L4 = record thin {
              read: ptr<L6>
              restore: code<abi3>
              context: ptr<void>
          }
          L5 = i64
          L6 = record {
              item0: L5
              item1: L5
          }
          L7 = record callable {
              environment: ptr<void>
              dispose: code<abi0>
          }
          L8 = record scattered {
              item0: L2
              item1: L2
              restore: code<abi3>
              context: ptr<void>
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L1
          abi1 = (env: ptr<void>, L5, L5) -> L5
          abi2 = (env: ptr<void>, L5) -> L1
          abi3 = (env: ptr<void>, L6) -> L1
          abi4 = (env: ptr<void>) -> L6
          abi5 = (env: ptr<void>, L8) -> L1
      }
      wrappers {
          wrap0 : abi0 env L3 = dispose () drop-captures-and-free
          wrap1 : abi0 env L3 = dispose () drop-captures-and-free
          wrap2 : abi5 env L3 = invoke inc0 transfer-captures-and-free
          wrap3 : abi1 env L3 = native "native/+" no-environment
          wrap4 : abi0 env L3 = dispose () drop-captures-and-free
          wrap5 : abi0 env L3 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L7 env L3 {dispose wrap5}
          callable1 : L7 env L3 {dispose wrap0}
          callable2 : L7 env L3 {dispose wrap4}
          callable3 : L7 env L3 {dispose wrap1}
      }
      fn inc0(lens $p0 ($p0.0, $p0.1): L8) : abi5 env L3 {
          %0: L0 = acquire $p0.0
          %1: L5 = move $p0.0
          %2: L5 = 1
          %3: L5 = native/+(%1, %2) via wrap3 : abi1
          %4: L1 = swap(%0, %3)
          return %4 : L1
          cleanup {restored $p0 : (Int, Int)}
      }
      fn entry0() : abi4 env L1 {
          %0: L5 = 1
          %1: L5 = 2
          %2: L6 = (%0, %1)
          %3: L6 = scope {
              bind $x = %2
              %4: L4 = acquire $x
              %5: L7 = make-callable callable3 {}
              %6: L1 = %5(%4) via wrap2 : abi5
              %7: L6 = scope {
                  bind _ = %6
                  %8: L6 = move $x
                  return %8 : L6
              }
              return %7 : L6
              cleanup {drop $x}
          }
          return %3 : L6
      }"
    `);
    expect(JSON.stringify(p)).toBe(before);
});
it('prints all concrete instructions: branch', () => {
    const p = compile('{let mut x = 1\n match true {true -> x; false -> 2}}'),
        before = JSON.stringify(p);
    expect(printConcreteProgram(p)).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "i686-unknown-linux-gnu" 32bit little c11 native
      toolchain clang "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1)
          abis (abi0)
          code (entry0)
      }
      layouts {
          L0 = unit
          L1 = i64
      }
      abis {abi0 = (env: ptr<void>) -> L1}
      wrappers {}
      callables {}
      fn entry0() : abi0 env L0 {
          %0: L1 = 1
          %1: L1 = scope {
              bind $x = %0
              %2: L1 = scope {
                  %3: L1 = move $x
                  return %3 : L1
              }
              return %2 : L1
              cleanup {drop $x}
          }
          return %1 : L1
      }"
    `);
    expect(JSON.stringify(p)).toBe(before);
});
it('prints all concrete instructions: recursion', () => {
    const p = compile('fn count(mut n) (match dup(~n) {0 -> 0; _ -> count(n - 1)})\ncount(3)'),
        before = JSON.stringify(p);
    expect(printConcreteProgram(p)).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "i686-unknown-linux-gnu" 32bit little c11 native
      toolchain clang "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L2, L3)
          abis (abi0, abi1, abi2, abi3)
          code (count0, entry0)
      }
      layouts {
          L0 = unit
          L1 = record environment
          L2 = i64
          L3 = record callable {
              environment: ptr<void>
              dispose: code<abi0>
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L0
          abi1 = (env: ptr<void>) -> L2
          abi2 = (env: ptr<void>, L2) -> L2
          abi3 = (env: ptr<void>, L2, L2) -> L2
      }
      wrappers {
          wrap0 : abi3 env L1 = native "native/-" no-environment
          wrap1 : abi0 env L1 = dispose () drop-captures-and-free
          wrap2 : abi0 env L1 = dispose () drop-captures-and-free
          wrap3 : abi2 env L1 = invoke count0 transfer-captures-and-free
          wrap4 : abi0 env L1 = dispose () drop-captures-and-free
          wrap5 : abi0 env L1 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L3 env L1 {dispose wrap5}
          callable1 : L3 env L1 {dispose wrap4}
          callable2 : L3 env L1 {dispose wrap1}
          callable3 : L3 env L1 {dispose wrap2}
      }
      fn count0($n: L2) : abi2 env L1 {
          %0: L2 = scalar-read $n
          %1: L2 = match %0 {
              0 -> {
                  %2: L2 = 0
                  return %2 : L2
                  cleanup {drop $n}
              }
              _ -> {
                  %3: L3 = make-callable callable0 {}
                  %4: L2 = move $n
                  %5: L2 = 1
                  %6: L2 = native/-(%4, %5) via wrap0 : abi3
                  %7: L2 = %3(%6) via wrap3 : abi2
                  return %7 : L2
              }
          }
          return %1 : L2
          cleanup {drop $n}
      }
      fn entry0() : abi1 env L0 {
          %0: L3 = make-callable callable0 {}
          %1: L2 = 3
          %2: L2 = %0(%1) via wrap3 : abi2
          return %2 : L2
      }"
    `);
    expect(JSON.stringify(p)).toBe(before);
});
it('prints all concrete instructions: type-changing-slot', () => {
    const p = compile('{let mut x = 1\n x := true\n x}'),
        before = JSON.stringify(p);
    expect(printConcreteProgram(p)).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "i686-unknown-linux-gnu" 32bit little c11 native
      toolchain clang "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L2, L3)
          abis (abi0, abi1)
          code (entry0)
      }
      layouts {
          L0 = unit
          L1 = bool
          L2 = i64
          L3 = record thin {
              read: ptr<L2>
              replacement: ptr<L1>
              restore: code<abi0>
              context: ptr<void>
          }
      }
      abis {
          abi0 = (env: ptr<void>, L1) -> L0
          abi1 = (env: ptr<void>) -> L1
      }
      wrappers {}
      callables {}
      fn entry0() : abi1 env L0 {
          %0: L2 = 1
          %1: L1 = scope {
              bind $x = %0
              %2: L3 = acquire $x
              %3: L1 = true
              %4: L2 = swap(%2, %3)
              %5: L1 = scope {
                  bind _ = %4
                  %6: L1 = move $x
                  return %6 : L1
              }
              return %5 : L1
              cleanup {drop $x}
          }
          return %1 : L1
      }"
    `);
    expect(JSON.stringify(p)).toBe(before);
});
it('prints all concrete instructions: returned-focus', () => {
    const p = compile('{let mut x = (1, 2)\n fst(~x) := true\n x}'),
        before = JSON.stringify(p);
    expect(printConcreteProgram(p)).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "i686-unknown-linux-gnu" 32bit little c11 native
      toolchain clang "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L2, L4, L5, L6, L3, L7, L8)
          abis (abi0, abi1, abi2, abi3, abi4)
          code (entry0)
      }
      layouts {
          L0 = unit
          L1 = bool
          L2 = record thin {
              read: ptr<L6>
              replacement: ptr<L4>
              restore: code<abi1>
              context: ptr<void>
          }
          L3 = i64
          L4 = record {
              item0: L1
              item1: L3
          }
          L5 = record environment
          L6 = record {
              item0: L3
              item1: L3
          }
          L7 = record thin {
              read: ptr<L3>
              replacement: ptr<L1>
              restore: code<abi3>
              context: ptr<void>
          }
          L8 = record callable {
              environment: ptr<void>
              dispose: code<abi0>
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L0
          abi1 = (env: ptr<void>, L4) -> L0
          abi2 = (env: ptr<void>, L2) -> L7
          abi3 = (env: ptr<void>, L1) -> L0
          abi4 = (env: ptr<void>) -> L4
      }
      wrappers {
          wrap0 : abi2 env L5 = native "native/fst" no-environment
          wrap1 : abi0 env L5 = dispose () drop-captures-and-free
          wrap2 : abi0 env L5 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L8 env L5 {dispose wrap2}
          callable1 : L8 env L5 {dispose wrap1}
      }
      fn entry0() : abi4 env L0 {
          %0: L3 = 1
          %1: L3 = 2
          %2: L6 = (%0, %1)
          %3: L4 = scope {
              bind $x = %2
              %4: L2 = acquire $x
              %5: L8 = make-callable callable0 {}
              %6: L7 = %5(%4) via wrap0 : abi2
              %7: L1 = true
              %8: L3 = swap(%6, %7)
              %9: L4 = scope {
                  bind _ = %8
                  %10: L4 = move $x
                  return %10 : L4
              }
              return %9 : L4
              cleanup {drop $x}
          }
          return %3 : L4
      }"
    `);
    expect(JSON.stringify(p)).toBe(before);
});
it('prints all concrete instructions: nested-shape', () => {
    const p = compile(
            'fn set(mut ~(x, y)) {x := true}\n{let mut a = (1, 2)\n let mut b = 3\n set(~(a, b))\n (a, b)}',
        ),
        before = JSON.stringify(p);
    expect(printConcreteProgram(p)).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "i686-unknown-linux-gnu" 32bit little c11 native
      toolchain clang "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L3, L4, L2, L6, L7, L8, L5, L9)
          abis (abi0, abi1, abi2, abi3, abi4, abi5)
          code (set0, entry0)
      }
      layouts {
          L0 = unit
          L1 = record thin {
              read: ptr<L5>
              restore: code<abi3>
              context: ptr<void>
          }
          L2 = record thin {
              read: ptr<L8>
              replacement: ptr<L4>
              restore: code<abi4>
              context: ptr<void>
          }
          L3 = record scattered {
              item0: L2
              item1: L1
              restore: code<abi1>
              context: ptr<void>
          }
          L4 = bool
          L5 = i64
          L6 = record {
              item0: L4
              item1: L5
          }
          L7 = record environment
          L8 = record {
              item0: L5
              item1: L5
          }
          L9 = record callable {
              environment: ptr<void>
              dispose: code<abi0>
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L0
          abi1 = (env: ptr<void>, L6) -> L0
          abi2 = (env: ptr<void>, L3) -> L8
          abi3 = (env: ptr<void>, L5) -> L0
          abi4 = (env: ptr<void>, L4) -> L0
          abi5 = (env: ptr<void>) -> L6
      }
      wrappers {
          wrap0 : abi0 env L7 = dispose () drop-captures-and-free
          wrap1 : abi2 env L7 = invoke set0 transfer-captures-and-free
          wrap2 : abi0 env L7 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L9 env L7 {dispose wrap2}
          callable1 : L9 env L7 {dispose wrap0}
      }
      fn set0(lens $p0 ($p0.0, $p0.1): L3) : abi2 env L7 {
          %0: L2 = acquire $p0.0
          %1: L4 = true
          %2: L8 = swap(%0, %1)
          return %2 : L8
          cleanup {restored $p0 : (Bool, Int)}
      }
      fn entry0() : abi5 env L0 {
          %0: L5 = 1
          %1: L5 = 2
          %2: L8 = (%0, %1)
          %3: L6 = scope {
              bind $a = %2
              %4: L5 = 3
              %5: L6 = scope {
                  bind $b = %4
                  %6: L2 = acquire $a
                  %7: L1 = acquire $b
                  %8: L3 = lens-tuple(%6, %7)
                  %9: L9 = make-callable callable1 {}
                  %10: L8 = %9(%8) via wrap1 : abi2
                  %11: L6 = scope {
                      bind _ = %10
                      %12: L4 = move $a
                      %13: L5 = move $b
                      %14: L6 = (%12, %13)
                      return %14 : L6
                  }
                  return %11 : L6
                  cleanup {drop $b}
              }
              return %5 : L6
              cleanup {drop $a}
          }
          return %3 : L6
      }"
    `);
    expect(JSON.stringify(p)).toBe(before);
});
it('prints all concrete instructions: closure', () => {
    const p = compile('{let mut x = 1\n let mut f = fn (()) x\n f(())}'),
        before = JSON.stringify(p);
    expect(printConcreteProgram(p)).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "i686-unknown-linux-gnu" 32bit little c11 native
      toolchain clang "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L2, L3, L1, L4)
          abis (abi0, abi1, abi2)
          code (lambda0, entry0)
      }
      layouts {
          L0 = unit
          L1 = i64
          L2 = record environment {capture0: L1}
          L3 = record environment
          L4 = record callable {
              environment: ptr<void>
              dispose: code<abi0>
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L0
          abi1 = (env: ptr<void>) -> L1
          abi2 = (env: ptr<void>, L0) -> L1
      }
      wrappers {
          wrap0 : abi0 env L2 = dispose (L1) drop-captures-and-free
          wrap1 : abi2 env L2 = invoke lambda0 transfer-captures-and-free
          wrap2 : abi0 env L3 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L4 env L3 {dispose wrap2}
          callable1 : L4 env L2 {dispose wrap0}
      }
      fn lambda0((): L0) : abi2 env L2 captures (capture0 $x: L1) {
          %0: L1 = move $x
          return %0 : L1
          cleanup {drop $x}
      }
      fn entry0() : abi1 env L0 {
          %0: L1 = 1
          %1: L1 = scope {
              bind $x = %0
              %2: L1 = move $x
              %3: L4 = make-callable callable1 {capture0 <- %2}
              %4: L1 = scope {
                  bind $f = %3
                  %5: L4 = move $f
                  %6: L0 = ()
                  %7: L1 = %5(%6) via wrap1 : abi2
                  return %7 : L1
                  cleanup {drop $f}
              }
              return %4 : L1
              cleanup {drop $x}
          }
          return %1 : L1
      }"
    `);
    expect(JSON.stringify(p)).toBe(before);
});
it('prints all concrete instructions: capture-restore', () => {
    const p = compile(
            '{let mut x = 1\n let mut f = {let y = ~x\n let mut f = fn (()) y\n y := 2\n f}\n (f(()), x)}',
        ),
        before = JSON.stringify(p);
    expect(printConcreteProgram(p)).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "i686-unknown-linux-gnu" 32bit little c11 native
      toolchain clang "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L2, L4, L5, L6, L7, L3)
          abis (abi0, abi1, abi2, abi3)
          code (lambda0, entry0)
      }
      layouts {
          L0 = record thin {
              read: ptr<L1>
              replacement: ptr<L3>
              restore: code<abi1>
              context: ptr<void>
          }
          L1 = unit
          L2 = record thin {
              read: ptr<L3>
              restore: code<abi1>
              context: ptr<void>
          }
          L3 = i64
          L4 = record environment {capture0: L3}
          L5 = record callable {
              environment: ptr<void>
              dispose: code<abi0>
              invoke0: code<abi2>
          }
          L6 = record environment
          L7 = record {
              item0: L3
              item1: L3
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L1
          abi1 = (env: ptr<void>, L3) -> L1
          abi2 = (env: ptr<void>, L1) -> L3
          abi3 = (env: ptr<void>) -> L7
      }
      wrappers {
          wrap0 : abi0 env L4 = dispose (L3) drop-captures-and-free
          wrap1 : abi2 env L4 = invoke lambda0 transfer-captures-and-free
          wrap2 : abi0 env L6 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L5 env L4 {
              dispose wrap0
              invoke0 = wrap1 : abi2
          }
          callable1 : L5 env L6 {
              dispose wrap2
              invoke0 : abi2
          }
      }
      fn lambda0((): L1) : abi2 env L4 captures (capture0 $y: L3) {
          %0: L3 = move $y
          return %0 : L3
          cleanup {drop $y}
      }
      fn entry0() : abi3 env L1 {
          %0: L3 = 1
          %1: L7 = scope {
              bind $x = %0
              %2: L2 = acquire $x
              %3: L5 = scope {
                  borrow loan0 = %2
                  %4: L3 = move $x@loan0
                  %5: L5 = make-callable callable0 {capture0 <- %4}
                  %6: L5 = scope {
                      bind $f = %5
                      %7: L0 = acquire $x@loan0
                      %8: L3 = 2
                      %9: L1 = swap(%7, %8)
                      %10: L5 = scope {
                          bind _ = %9
                          %11: L5 = move $f
                          return %11 : L5
                      }
                      return %10 : L5
                      cleanup {drop $f}
                  }
                  return %6 : L5
                  cleanup {release loan0}
              }
              %12: L7 = scope {
                  bind $f_1 = %3
                  %13: L5 = move $f_1
                  %14: L1 = ()
                  %15: L3 = %13.invoke0(%14) : abi2
                  %16: L3 = move $x
                  %17: L7 = (%15, %16)
                  return %17 : L7
                  cleanup {drop $f_1}
              }
              return %12 : L7
              cleanup {drop $x}
          }
          return %1 : L7
      }"
    `);
    expect(JSON.stringify(p)).toBe(before);
});
it('can show original identities and source origins for debugging', () => {
    const p = compile('fn id(mut x) x\nid(1)');
    const text = printConcreteProgram(p, { ids: 'full', origins: true });
    for (const code of p.code) expect(text).toContain(`fn ${code.id}(`);
    expect(text).toContain('@ "unit/expression/0/n0"');
    expect(text).toContain('"unit/definition/id/n0/function"');
    expect(text).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "i686-unknown-linux-gnu" 32bit little c11 native
      toolchain clang "test" features ()
      entries (
          entry_f9fce5f317baaca63f35d125efd6780992eb11d32930ee2e257db4076405dded
      )
      forward {
          layouts (
              layout_3c9ab90247926c8b6aba8a7ffd3dac23179b948db21d3642f5748dd21587592b, layout_a9cdaea4a9a3d47614045da466d21d2dc55affaa5220ea2f2dae58dd8b4e98f3, layout_dca7b66396e6911995d4df3d357bcf734269c15a8a6b68d1167e49516252c0b4, layout_fa50e1490e551cccca0d196c1e58bf7f35f0ce5d7b860a43949964f75ac1fbde
          )
          abis (
              abi_3794417b600ec8dcb337e1bb54105c28d162a948c4c474c45da5902001e24a32, abi_5c6c42bbf61479688cf8ff60b6891629e8a2a47f0b699740f29eb5446fdb2f6a, abi_6766b622f9c06ffe17643dca37f6cb0dcecef04e7f952cc5d3be8d22ebccbf00
          )
          code (
              code_9fcbdebe0bbc3c9a7f83f3255f061a8c81644225d04d7ce8b9fe3dc4cffcb866, entry_f9fce5f317baaca63f35d125efd6780992eb11d32930ee2e257db4076405dded
          )
      }
      layouts {
          layout_3c9ab90247926c8b6aba8a7ffd3dac23179b948db21d3642f5748dd21587592b = unit
          layout_a9cdaea4a9a3d47614045da466d21d2dc55affaa5220ea2f2dae58dd8b4e98f3 = record environment
          layout_dca7b66396e6911995d4df3d357bcf734269c15a8a6b68d1167e49516252c0b4 = i64
          layout_fa50e1490e551cccca0d196c1e58bf7f35f0ce5d7b860a43949964f75ac1fbde = record callable {
              environment: ptr<void>
              dispose: code<
                  abi_3794417b600ec8dcb337e1bb54105c28d162a948c4c474c45da5902001e24a32
              >
          }
      }
      abis {
          abi_3794417b600ec8dcb337e1bb54105c28d162a948c4c474c45da5902001e24a32 = (env: ptr<void>) -> layout_3c9ab90247926c8b6aba8a7ffd3dac23179b948db21d3642f5748dd21587592b
          abi_5c6c42bbf61479688cf8ff60b6891629e8a2a47f0b699740f29eb5446fdb2f6a = (env: ptr<void>) -> layout_dca7b66396e6911995d4df3d357bcf734269c15a8a6b68d1167e49516252c0b4
          abi_6766b622f9c06ffe17643dca37f6cb0dcecef04e7f952cc5d3be8d22ebccbf00 = (
              env: ptr<void>, layout_dca7b66396e6911995d4df3d357bcf734269c15a8a6b68d1167e49516252c0b4
          ) -> layout_dca7b66396e6911995d4df3d357bcf734269c15a8a6b68d1167e49516252c0b4
      }
      wrappers {
          wrapper_157894ad3ba0dd6a55eee72e5c569581fd5926e67b25de5e1678a20b2e3e64a5 : abi_3794417b600ec8dcb337e1bb54105c28d162a948c4c474c45da5902001e24a32 env layout_a9cdaea4a9a3d47614045da466d21d2dc55affaa5220ea2f2dae58dd8b4e98f3 = dispose () drop-captures-and-free
          wrapper_8d753ce1271dc6e7d34d237a3904dcc02c5093fa000915f481913354622ca992 : abi_3794417b600ec8dcb337e1bb54105c28d162a948c4c474c45da5902001e24a32 env layout_a9cdaea4a9a3d47614045da466d21d2dc55affaa5220ea2f2dae58dd8b4e98f3 = dispose () drop-captures-and-free
          wrapper_b0e6edaaabf24b7d4f5ecf6e4e255762830504259af961d27a7a618c962a3c71 : abi_6766b622f9c06ffe17643dca37f6cb0dcecef04e7f952cc5d3be8d22ebccbf00 env layout_a9cdaea4a9a3d47614045da466d21d2dc55affaa5220ea2f2dae58dd8b4e98f3 = invoke code_9fcbdebe0bbc3c9a7f83f3255f061a8c81644225d04d7ce8b9fe3dc4cffcb866 transfer-captures-and-free
      }
      callables {
          callable_bae5833ed663279b504d38d3c761b42f1caeac0531e308c97dc829be47fdee58 : layout_fa50e1490e551cccca0d196c1e58bf7f35f0ce5d7b860a43949964f75ac1fbde env layout_a9cdaea4a9a3d47614045da466d21d2dc55affaa5220ea2f2dae58dd8b4e98f3 {
              dispose wrapper_8d753ce1271dc6e7d34d237a3904dcc02c5093fa000915f481913354622ca992
          }
          callable_bd9b8fa7f82bf3e3b3083c588afa5ab2caf5a682a43c18f3d2f5b6ca114262c8 : layout_fa50e1490e551cccca0d196c1e58bf7f35f0ce5d7b860a43949964f75ac1fbde env layout_a9cdaea4a9a3d47614045da466d21d2dc55affaa5220ea2f2dae58dd8b4e98f3 {
              dispose wrapper_157894ad3ba0dd6a55eee72e5c569581fd5926e67b25de5e1678a20b2e3e64a5
          }
      }
      fn code_9fcbdebe0bbc3c9a7f83f3255f061a8c81644225d04d7ce8b9fe3dc4cffcb866(
          unit/definition/id/p1: layout_dca7b66396e6911995d4df3d357bcf734269c15a8a6b68d1167e49516252c0b4
      ) : abi_6766b622f9c06ffe17643dca37f6cb0dcecef04e7f952cc5d3be8d22ebccbf00 env layout_a9cdaea4a9a3d47614045da466d21d2dc55affaa5220ea2f2dae58dd8b4e98f3 source "spec_5bda2cd3b03adfe18582a50f4d3ec0f9670456dcc935df6b85a9fc0960061fe4" "unit/definition/id/n0/function" {
          unit/definition/id/v0: layout_dca7b66396e6911995d4df3d357bcf734269c15a8a6b68d1167e49516252c0b4 = move unit/definition/id/p1 @ "unit/definition/id/n2"
          return unit/definition/id/v0 : layout_dca7b66396e6911995d4df3d357bcf734269c15a8a6b68d1167e49516252c0b4
          cleanup {drop unit/definition/id/p1}
      }
      fn entry_f9fce5f317baaca63f35d125efd6780992eb11d32930ee2e257db4076405dded() : abi_5c6c42bbf61479688cf8ff60b6891629e8a2a47f0b699740f29eb5446fdb2f6a env layout_3c9ab90247926c8b6aba8a7ffd3dac23179b948db21d3642f5748dd21587592b source "spec_34204aa451b2e98bb24260bf10b031fa3840158fbb26e9a5c17b11984168799c" {
          unit/expression/0/v0: layout_fa50e1490e551cccca0d196c1e58bf7f35f0ce5d7b860a43949964f75ac1fbde = make-callable callable_bae5833ed663279b504d38d3c761b42f1caeac0531e308c97dc829be47fdee58 {} @ "unit/expression/0/n2"
          unit/expression/0/v1: layout_dca7b66396e6911995d4df3d357bcf734269c15a8a6b68d1167e49516252c0b4 = 1 @ "unit/expression/0/n1"
          unit/expression/0/v2: layout_dca7b66396e6911995d4df3d357bcf734269c15a8a6b68d1167e49516252c0b4 = unit/expression/0/v0(unit/expression/0/v1) via wrapper_b0e6edaaabf24b7d4f5ecf6e4e255762830504259af961d27a7a618c962a3c71 : abi_6766b622f9c06ffe17643dca37f6cb0dcecef04e7f952cc5d3be8d22ebccbf00 @ "unit/expression/0/n0"
          return unit/expression/0/v2 : layout_dca7b66396e6911995d4df3d357bcf734269c15a8a6b68d1167e49516252c0b4
      }"
    `);
});
it('preserves special numeric payloads', () => {
    const p = structuredClone(compile('(1, 2, 3, 4)'));
    const constants = p.code.flatMap((c) => walk(c.body)).filter((i) => i.op === 'constant');
    const values = ['NaN', 'Infinity', '-Infinity', '-0'] as const;
    constants.forEach((i, n) => {
        if (i.op === 'constant') i.value = { number: values[n]! };
    });
    const text = printConcreteProgram(p);
    expect(text).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "i686-unknown-linux-gnu" 32bit little c11 native
      toolchain clang "test" features ()
      entries (entry0)
      forward {
          layouts (L1, L2, L0)
          abis (abi0)
          code (entry0)
      }
      layouts {
          L0 = i64
          L1 = record {
              item0: L0
              item1: L0
              item2: L0
              item3: L0
          }
          L2 = unit
      }
      abis {abi0 = (env: ptr<void>) -> L1}
      wrappers {}
      callables {}
      fn entry0() : abi0 env L2 {
          %0: L0 = NaN
          %1: L0 = Infinity
          %2: L0 = -Infinity
          %3: L0 = -0
          %4: L1 = (%0, %1, %2, %3)
          return %4 : L1
      }"
    `);
});
it('prints stable aliases after a JSON round trip', () => {
    const p = compile('fn count(mut n) (match dup(~n) {0 -> 0; _ -> count(n - 1)})\ncount(3)');
    const text = printConcreteProgram(p);
    expect(text).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "i686-unknown-linux-gnu" 32bit little c11 native
      toolchain clang "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L2, L3)
          abis (abi0, abi1, abi2, abi3)
          code (count0, entry0)
      }
      layouts {
          L0 = unit
          L1 = record environment
          L2 = i64
          L3 = record callable {
              environment: ptr<void>
              dispose: code<abi0>
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L0
          abi1 = (env: ptr<void>) -> L2
          abi2 = (env: ptr<void>, L2) -> L2
          abi3 = (env: ptr<void>, L2, L2) -> L2
      }
      wrappers {
          wrap0 : abi3 env L1 = native "native/-" no-environment
          wrap1 : abi0 env L1 = dispose () drop-captures-and-free
          wrap2 : abi0 env L1 = dispose () drop-captures-and-free
          wrap3 : abi2 env L1 = invoke count0 transfer-captures-and-free
          wrap4 : abi0 env L1 = dispose () drop-captures-and-free
          wrap5 : abi0 env L1 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L3 env L1 {dispose wrap5}
          callable1 : L3 env L1 {dispose wrap4}
          callable2 : L3 env L1 {dispose wrap1}
          callable3 : L3 env L1 {dispose wrap2}
      }
      fn count0($n: L2) : abi2 env L1 {
          %0: L2 = scalar-read $n
          %1: L2 = match %0 {
              0 -> {
                  %2: L2 = 0
                  return %2 : L2
                  cleanup {drop $n}
              }
              _ -> {
                  %3: L3 = make-callable callable0 {}
                  %4: L2 = move $n
                  %5: L2 = 1
                  %6: L2 = native/-(%4, %5) via wrap0 : abi3
                  %7: L2 = %3(%6) via wrap3 : abi2
                  return %7 : L2
              }
          }
          return %1 : L2
          cleanup {drop $n}
      }
      fn entry0() : abi1 env L0 {
          %0: L3 = make-callable callable0 {}
          %1: L2 = 3
          %2: L2 = %0(%1) via wrap3 : abi2
          return %2 : L2
      }"
    `);
    expect(printConcreteProgram(JSON.parse(JSON.stringify(p)))).toBe(text);
});
it('keeps shadowed and already suffixed source place names distinct', () => {
    const text = printConcreteProgram(
        compile('{let mut x = 1\n let mut x_1 = 2\n {let mut x = 3\n (x, x_1)}}'),
    );
    const bindings = [...text.matchAll(/bind (\$[a-zA-Z0-9_]+)/g)].map((m) => m[1]);
    expect(bindings).toHaveLength(3);
    expect(new Set(bindings).size).toBe(3);
    expect(text).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "i686-unknown-linux-gnu" 32bit little c11 native
      toolchain clang "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L2, L1)
          abis (abi0)
          code (entry0)
      }
      layouts {
          L0 = unit
          L1 = i64
          L2 = record {
              item0: L1
              item1: L1
          }
      }
      abis {abi0 = (env: ptr<void>) -> L2}
      wrappers {}
      callables {}
      fn entry0() : abi0 env L0 {
          %0: L1 = 1
          %1: L2 = scope {
              bind $x = %0
              %2: L1 = 2
              %3: L2 = scope {
                  bind $x_1 = %2
                  %4: L1 = 3
                  %5: L2 = scope {
                      bind $x_2 = %4
                      %6: L1 = move $x_2
                      %7: L1 = move $x_1
                      %8: L2 = (%6, %7)
                      return %8 : L2
                      cleanup {drop $x_2}
                  }
                  return %5 : L2
                  cleanup {drop $x_1}
              }
              return %3 : L2
              cleanup {drop $x}
          }
          return %1 : L2
      }"
    `);
});

it('prints checked-error ABIs, handlers, and unwind edges', () => {
    const program = compile('fn fail(mut n) {throw Bad(n)}\ntry {fail(1)} catch {mut Bad(n) -> n}');
    expect(program.abis.some((a) => a.error)).toBe(true);
    const text = printConcreteProgram(program);
    expect(text).toMatch(/throws L[0-9]+/);
    expect(text).toContain('try {');
    expect(text).toContain('catch ');
    expect(text).toContain('throw ');
    expect(text).toContain('unwind {');
});
