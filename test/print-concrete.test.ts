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
          layouts (L2, L3, L4, L0, L1, L5)
          abis (abi0, abi1, abi2, abi3)
          code (id0, id1, entry0)
      }
      layouts {
          L0 = i64
          L1 = bool
          L2 = record {
              item0: L0
              item1: L1
          }
          L3 = record environment
          L4 = unit
          L5 = record callable {
              environment: ptr<void>
              dispose: code<abi0>
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L4
          abi1 = (env: ptr<void>) -> L2
          abi2 = (env: ptr<void>, L0) -> L0
          abi3 = (env: ptr<void>, L1) -> L1
      }
      wrappers {
          wrap0 : abi0 env L3 = dispose () drop-captures-and-free
          wrap1 : abi0 env L3 = dispose () drop-captures-and-free
          wrap2 : abi2 env L3 = invoke id1 transfer-captures-and-free
          wrap3 : abi0 env L3 = dispose () drop-captures-and-free
          wrap4 : abi3 env L3 = invoke id0 transfer-captures-and-free
          wrap5 : abi0 env L3 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L5 env L3 {dispose wrap5}
          callable1 : L5 env L3 {dispose wrap0}
          callable2 : L5 env L3 {dispose wrap1}
          callable3 : L5 env L3 {dispose wrap3}
      }
      fn id0($x: L1) : abi3 env L3 {
          %0: L1 = move $x
          return %0 : L1
          cleanup {drop $x}
      }
      fn id1($x: L0) : abi2 env L3 {
          %0: L0 = move $x
          return %0 : L0
          cleanup {drop $x}
      }
      fn entry0() : abi1 env L4 {
          %0: L5 = make-callable callable2 {}
          %1: L0 = 1
          %2: L0 = %0(%1) via wrap2 : abi2
          %3: L5 = make-callable callable3 {}
          %4: L1 = true
          %5: L1 = %3(%4) via wrap4 : abi3
          %6: L2 = (%2, %5)
          return %6 : L2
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
          layouts (L0, L1, L4, L5, L6, L7, L9, L3, L2, L10, L11, L8)
          abis (abi0, abi1, abi2, abi3, abi4, abi5)
          code (first0, entry0)
      }
      layouts {
          L0 = record thin {
              read: ptr<L10>
              replacement: ptr<L4>
              restore: code<abi3>
              context: ptr<void>
          }
          L1 = record thin {
              read: ptr<L7>
              replacement: ptr<L2>
              restore: code<abi2>
              context: ptr<void>
          }
          L2 = bool
          L3 = i64
          L4 = record {
              item0: L2
              item1: L3
          }
          L5 = record environment
          L6 = unit
          L7 = record {
              item0: L3
              item1: L3
          }
          L8 = record thin {
              read: ptr<L3>
              restore: code<abi5>
              context: ptr<void>
          }
          L9 = record scattered {
              item0: L1
              item1: L8
              restore: code<abi3>
              context: ptr<void>
          }
          L10 = record {
              item0: L7
              item1: L3
          }
          L11 = record callable {
              environment: ptr<void>
              dispose: code<abi0>
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L6
          abi1 = (env: ptr<void>, L9) -> L1
          abi2 = (env: ptr<void>, L2) -> L6
          abi3 = (env: ptr<void>, L4) -> L6
          abi4 = (env: ptr<void>) -> L4
          abi5 = (env: ptr<void>, L3) -> L6
      }
      wrappers {
          wrap0 : abi0 env L5 = dispose () drop-captures-and-free
          wrap1 : abi0 env L5 = dispose () drop-captures-and-free
          wrap2 : abi1 env L5 = invoke first0 transfer-captures-and-free
      }
      callables {
          callable0 : L11 env L5 {dispose wrap0}
          callable1 : L11 env L5 {dispose wrap1}
      }
      fn first0(lens $p0 ($p0.0, $p0.1): L9) : abi1 env L5 {
          %0: L1 = acquire $p0.0
          return %0 : L1
          cleanup after-restore {restored $p0 : (Bool, Int)}
      }
      fn entry0() : abi4 env L6 {
          %0: L3 = 1
          %1: L3 = 2
          %2: L7 = (%0, %1)
          %3: L3 = 3
          %4: L10 = (%2, %3)
          %5: L4 = scope {
              bind $pair = %4
              %6: L0 = acquire $pair
              %7: L11 = make-callable callable1 {}
              %8: L1 = %7(%6) via wrap2 : abi1
              %9: L2 = true
              %10: L7 = swap(%8, %9)
              %11: L4 = scope {
                  bind _ = %10
                  %12: L4 = move $pair
                  return %12 : L4
              }
              return %11 : L4
              cleanup {drop $pair}
          }
          return %5 : L4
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
          L1 = i64
          L2 = record thin {
              read: ptr<L1>
              restore: code<abi1>
              context: ptr<void>
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L1
          abi1 = (env: ptr<void>, L1) -> L0
      }
      wrappers {}
      callables {}
      fn entry0() : abi0 env L0 {
          %0: L1 = 1
          %1: L1 = scope {
              bind $x = %0
              %2: L2 = acquire $x
              %3: L1 = scope {
                  borrow loan0 = %2
                  %4: L2 = acquire $x@loan0
                  %5: L1 = 2
                  %6: L1 = swap(%4, %5)
                  return %6 : L1
                  cleanup {release loan0}
              }
              %7: L1 = scope {
                  bind _ = %3
                  %8: L1 = move $x
                  return %8 : L1
              }
              return %7 : L1
              cleanup {drop $x}
          }
          return %1 : L1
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
          layouts (L0, L1, L3, L2, L4)
          abis (abi0, abi1, abi2)
          code (lambda0, entry0)
      }
      layouts {
          L0 = record environment
          L1 = unit
          L2 = i64
          L3 = record environment {capture0: L2}
          L4 = record callable {
              environment: ptr<void>
              dispose: code<abi0>
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L1
          abi1 = (env: ptr<void>, L1) -> L2
          abi2 = (env: ptr<void>) -> L2
      }
      wrappers {
          wrap0 : abi0 env L0 = dispose () drop-captures-and-free
          wrap1 : abi1 env L3 = invoke lambda0 transfer-captures-and-free
          wrap2 : abi0 env L3 = dispose (L2) drop-captures-and-free
      }
      callables {
          callable0 : L4 env L3 {dispose wrap2}
          callable1 : L4 env L0 {dispose wrap0}
      }
      fn lambda0((): L1) : abi1 env L3 captures (capture0 $x: L2) {
          %0: L2 = move $x
          return %0 : L2
          cleanup {drop $x}
      }
      fn entry0() : abi2 env L1 {
          %0: L2 = 1
          %1: L2 = scope {
              bind $x = %0
              %2: L2 = move $x
              %3: L4 = make-callable callable0 {capture0 <- %2}
              %4: L2 = scope {
                  bind $f = %3
                  %5: L4 = move $f
                  %6: L1 = ()
                  %7: L2 = %5(%6) via wrap1 : abi1
                  return %7 : L2
                  cleanup {drop $f}
              }
              return %4 : L2
              cleanup {drop $x}
          }
          return %1 : L2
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
          L0 = record environment
          L1 = unit
          L2 = i64
          L3 = record callable {
              environment: ptr<void>
              dispose: code<abi0>
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L1
          abi1 = (env: ptr<void>, L2, L2) -> L2
          abi2 = (env: ptr<void>) -> L2
      }
      wrappers {
          wrap0 : abi0 env L0 = dispose () drop-captures-and-free
          wrap1 : abi0 env L0 = dispose () drop-captures-and-free
          wrap2 : abi1 env L0 = native "native/+" no-environment
      }
      callables {
          callable0 : L3 env L0 {dispose wrap1}
          callable1 : L3 env L0 {dispose wrap0}
      }
      fn entry0() : abi2 env L1 {
          %0: L2 = 1
          %1: L2 = scope {
              bind $x = %0
              %2: L2 = move $x
              %3: L2 = 2
              %4: L2 = native/+(%2, %3) via wrap2 : abi1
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
          layouts (L3, L2, L0, L1)
          abis (abi0)
          code (entry0)
      }
      layouts {
          L0 = i64
          L1 = bool
          L2 = unit
          L3 = record {
              item0: L0
              item1: L1
              item2: L2
          }
      }
      abis {abi0 = (env: ptr<void>) -> L3}
      wrappers {}
      callables {}
      fn entry0() : abi0 env L2 {
          %0: L0 = 1
          %1: L1 = true
          %2: L2 = ()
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
          layouts (L2, L3, L4, L0, L1, L5)
          abis (abi0, abi1, abi2, abi3)
          code (id0, id1, entry0)
      }
      layouts {
          L0 = i64
          L1 = bool
          L2 = record {
              item0: L0
              item1: L1
          }
          L3 = record environment
          L4 = unit
          L5 = record callable {
              environment: ptr<void>
              dispose: code<abi0>
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L4
          abi1 = (env: ptr<void>) -> L2
          abi2 = (env: ptr<void>, L0) -> L0
          abi3 = (env: ptr<void>, L1) -> L1
      }
      wrappers {
          wrap0 : abi0 env L3 = dispose () drop-captures-and-free
          wrap1 : abi0 env L3 = dispose () drop-captures-and-free
          wrap2 : abi2 env L3 = invoke id1 transfer-captures-and-free
          wrap3 : abi0 env L3 = dispose () drop-captures-and-free
          wrap4 : abi3 env L3 = invoke id0 transfer-captures-and-free
          wrap5 : abi0 env L3 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L5 env L3 {dispose wrap5}
          callable1 : L5 env L3 {dispose wrap0}
          callable2 : L5 env L3 {dispose wrap1}
          callable3 : L5 env L3 {dispose wrap3}
      }
      fn id0($x: L1) : abi3 env L3 {
          %0: L1 = move $x
          return %0 : L1
          cleanup {drop $x}
      }
      fn id1($x: L0) : abi2 env L3 {
          %0: L0 = move $x
          return %0 : L0
          cleanup {drop $x}
      }
      fn entry0() : abi1 env L4 {
          %0: L5 = make-callable callable2 {}
          %1: L0 = 1
          %2: L0 = %0(%1) via wrap2 : abi2
          %3: L5 = make-callable callable3 {}
          %4: L1 = true
          %5: L1 = %3(%4) via wrap4 : abi3
          %6: L2 = (%2, %5)
          return %6 : L2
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
          L0 = record environment
          L1 = unit
          L2 = i64
          L3 = record callable {
              environment: ptr<void>
              dispose: code<abi0>
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L1
          abi1 = (env: ptr<void>) -> L2
          abi2 = (env: ptr<void>, L2) -> L2
      }
      wrappers {
          wrap0 : abi0 env L0 = dispose () drop-captures-and-free
          wrap1 : abi0 env L0 = dispose () drop-captures-and-free
          wrap2 : abi2 env L0 = invoke id0 transfer-captures-and-free
      }
      callables {
          callable0 : L3 env L0 {dispose wrap0}
          callable1 : L3 env L0 {dispose wrap1}
      }
      fn id0($x: L2) : abi2 env L0 {
          %0: L2 = move $x
          return %0 : L2
          cleanup {drop $x}
      }
      fn entry0() : abi1 env L1 {
          %0: L3 = make-callable callable1 {}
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
          L0 = record environment
          L1 = unit
          L2 = f64
          L3 = record callable {
              environment: ptr<void>
              dispose: code<abi0>
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L1
          abi1 = (env: ptr<void>) -> L2
          abi2 = (env: ptr<void>, L2) -> L2
      }
      wrappers {
          wrap0 : abi0 env L0 = dispose () drop-captures-and-free
          wrap1 : abi0 env L0 = dispose () drop-captures-and-free
          wrap2 : abi2 env L0 = invoke id0 transfer-captures-and-free
      }
      callables {
          callable0 : L3 env L0 {dispose wrap0}
          callable1 : L3 env L0 {dispose wrap1}
      }
      fn id0($x: L2) : abi2 env L0 {
          %0: L2 = move $x
          return %0 : L2
          cleanup {drop $x}
      }
      fn entry0() : abi1 env L1 {
          %0: L3 = make-callable callable0 {}
          %1: L2 = 2
          %2: L2 = %0(%1) via wrap2 : abi2
          return %2 : L2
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
          L0 = record environment
          L1 = unit
          L2 = i64
          L3 = record callable {
              environment: ptr<void>
              dispose: code<abi0>
          }
          L4 = record thin {
              read: ptr<L1>
              replacement: ptr<L2>
              restore: code<abi4>
              context: ptr<void>
          }
          L5 = record thin {
              read: ptr<L2>
              restore: code<abi4>
              context: ptr<void>
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L1
          abi1 = (env: ptr<void>, L2, L2) -> L2
          abi2 = (env: ptr<void>, L5) -> L1
          abi3 = (env: ptr<void>) -> L2
          abi4 = (env: ptr<void>, L2) -> L1
      }
      wrappers {
          wrap0 : abi0 env L0 = dispose () drop-captures-and-free
          wrap1 : abi2 env L0 = invoke inc0 transfer-captures-and-free
          wrap2 : abi0 env L0 = dispose () drop-captures-and-free
          wrap3 : abi0 env L0 = dispose () drop-captures-and-free
          wrap4 : abi1 env L0 = native "native/+" no-environment
          wrap5 : abi0 env L0 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L3 env L0 {dispose wrap5}
          callable1 : L3 env L0 {dispose wrap3}
          callable2 : L3 env L0 {dispose wrap2}
          callable3 : L3 env L0 {dispose wrap0}
      }
      fn inc0(lens $p0 $p0: L5) : abi2 env L0 {
          %0: L4 = acquire $p0
          %1: L2 = move $p0
          %2: L2 = 1
          %3: L2 = native/+(%1, %2) via wrap4 : abi1
          %4: L1 = swap(%0, %3)
          return %4 : L1
          cleanup {restored $p0 : Int}
      }
      fn entry0() : abi3 env L1 {
          %0: L2 = 1
          %1: L2 = scope {
              bind $x = %0
              %2: L5 = acquire $x
              %3: L3 = make-callable callable0 {}
              %4: L1 = %3(%2) via wrap1 : abi2
              %5: L2 = scope {
                  bind _ = %4
                  %6: L2 = move $x
                  return %6 : L2
              }
              return %5 : L2
              cleanup {drop $x}
          }
          return %1 : L2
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
          layouts (L0, L1, L3, L2, L4, L5, L6, L7)
          abis (abi0, abi1, abi2, abi3, abi4, abi5)
          code (inc0, entry0)
      }
      layouts {
          L0 = record environment
          L1 = unit
          L2 = i64
          L3 = record {
              item0: L2
              item1: L2
          }
          L4 = record callable {
              environment: ptr<void>
              dispose: code<abi0>
          }
          L5 = record thin {
              read: ptr<L1>
              replacement: ptr<L2>
              restore: code<abi5>
              context: ptr<void>
          }
          L6 = record thin {
              read: ptr<L2>
              restore: code<abi5>
              context: ptr<void>
          }
          L7 = record scattered {
              item0: L6
              item1: L6
              restore: code<abi3>
              context: ptr<void>
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L1
          abi1 = (env: ptr<void>) -> L3
          abi2 = (env: ptr<void>, L2, L2) -> L2
          abi3 = (env: ptr<void>, L3) -> L1
          abi4 = (env: ptr<void>, L7) -> L1
          abi5 = (env: ptr<void>, L2) -> L1
      }
      wrappers {
          wrap0 : abi0 env L0 = dispose () drop-captures-and-free
          wrap1 : abi0 env L0 = dispose () drop-captures-and-free
          wrap2 : abi0 env L0 = dispose () drop-captures-and-free
          wrap3 : abi2 env L0 = native "native/+" no-environment
          wrap4 : abi0 env L0 = dispose () drop-captures-and-free
          wrap5 : abi4 env L0 = invoke inc0 transfer-captures-and-free
      }
      callables {
          callable0 : L4 env L0 {dispose wrap4}
          callable1 : L4 env L0 {dispose wrap2}
          callable2 : L4 env L0 {dispose wrap0}
          callable3 : L4 env L0 {dispose wrap1}
      }
      fn inc0(lens $p0 ($p0.0, $p0.1): L7) : abi4 env L0 {
          %0: L5 = acquire $p0.0
          %1: L2 = move $p0.0
          %2: L2 = 1
          %3: L2 = native/+(%1, %2) via wrap3 : abi2
          %4: L1 = swap(%0, %3)
          return %4 : L1
          cleanup {restored $p0 : (Int, Int)}
      }
      fn entry0() : abi1 env L1 {
          %0: L2 = 1
          %1: L3 = scope {
              bind $a = %0
              %2: L2 = 2
              %3: L3 = scope {
                  bind $b = %2
                  %4: L6 = acquire $a
                  %5: L6 = acquire $b
                  %6: L7 = lens-tuple(%4, %5)
                  %7: L4 = make-callable callable3 {}
                  %8: L1 = %7(%6) via wrap5 : abi4
                  %9: L3 = scope {
                      bind _ = %8
                      %10: L2 = move $a
                      %11: L2 = move $b
                      %12: L3 = (%10, %11)
                      return %12 : L3
                  }
                  return %9 : L3
                  cleanup {drop $b}
              }
              return %3 : L3
              cleanup {drop $a}
          }
          return %1 : L3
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
          layouts (L0, L1, L3, L2, L4, L5, L6, L7, L8)
          abis (abi0, abi1, abi2, abi3, abi4, abi5)
          code (inc0, entry0)
      }
      layouts {
          L0 = record environment
          L1 = unit
          L2 = i64
          L3 = record {
              item0: L2
              item1: L2
          }
          L4 = record callable {
              environment: ptr<void>
              dispose: code<abi0>
          }
          L5 = record thin {
              read: ptr<L1>
              replacement: ptr<L2>
              restore: code<abi5>
              context: ptr<void>
          }
          L6 = record thin {
              read: ptr<L2>
              restore: code<abi5>
              context: ptr<void>
          }
          L7 = record scattered {
              item0: L6
              item1: L6
              restore: code<abi3>
              context: ptr<void>
          }
          L8 = record thin {
              read: ptr<L3>
              restore: code<abi3>
              context: ptr<void>
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L1
          abi1 = (env: ptr<void>) -> L3
          abi2 = (env: ptr<void>, L2, L2) -> L2
          abi3 = (env: ptr<void>, L3) -> L1
          abi4 = (env: ptr<void>, L7) -> L1
          abi5 = (env: ptr<void>, L2) -> L1
      }
      wrappers {
          wrap0 : abi0 env L0 = dispose () drop-captures-and-free
          wrap1 : abi0 env L0 = dispose () drop-captures-and-free
          wrap2 : abi0 env L0 = dispose () drop-captures-and-free
          wrap3 : abi2 env L0 = native "native/+" no-environment
          wrap4 : abi0 env L0 = dispose () drop-captures-and-free
          wrap5 : abi4 env L0 = invoke inc0 transfer-captures-and-free
      }
      callables {
          callable0 : L4 env L0 {dispose wrap4}
          callable1 : L4 env L0 {dispose wrap2}
          callable2 : L4 env L0 {dispose wrap0}
          callable3 : L4 env L0 {dispose wrap1}
      }
      fn inc0(lens $p0 ($p0.0, $p0.1): L7) : abi4 env L0 {
          %0: L5 = acquire $p0.0
          %1: L2 = move $p0.0
          %2: L2 = 1
          %3: L2 = native/+(%1, %2) via wrap3 : abi2
          %4: L1 = swap(%0, %3)
          return %4 : L1
          cleanup {restored $p0 : (Int, Int)}
      }
      fn entry0() : abi1 env L1 {
          %0: L2 = 1
          %1: L2 = 2
          %2: L3 = (%0, %1)
          %3: L3 = scope {
              bind $x = %2
              %4: L8 = acquire $x
              %5: L4 = make-callable callable3 {}
              %6: L1 = %5(%4) via wrap5 : abi4
              %7: L3 = scope {
                  bind _ = %6
                  %8: L3 = move $x
                  return %8 : L3
              }
              return %7 : L3
              cleanup {drop $x}
          }
          return %3 : L3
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
          L0 = record environment
          L1 = unit
          L2 = i64
          L3 = record callable {
              environment: ptr<void>
              dispose: code<abi0>
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L1
          abi1 = (env: ptr<void>, L2, L2) -> L2
          abi2 = (env: ptr<void>) -> L2
          abi3 = (env: ptr<void>, L2) -> L2
      }
      wrappers {
          wrap0 : abi0 env L0 = dispose () drop-captures-and-free
          wrap1 : abi0 env L0 = dispose () drop-captures-and-free
          wrap2 : abi0 env L0 = dispose () drop-captures-and-free
          wrap3 : abi1 env L0 = native "native/-" no-environment
          wrap4 : abi3 env L0 = invoke count0 transfer-captures-and-free
          wrap5 : abi0 env L0 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L3 env L0 {dispose wrap5}
          callable1 : L3 env L0 {dispose wrap2}
          callable2 : L3 env L0 {dispose wrap0}
          callable3 : L3 env L0 {dispose wrap1}
      }
      fn count0($n: L2) : abi3 env L0 {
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
                  %6: L2 = native/-(%4, %5) via wrap3 : abi1
                  %7: L2 = %3(%6) via wrap4 : abi3
                  return %7 : L2
              }
          }
          return %1 : L2
          cleanup {drop $n}
      }
      fn entry0() : abi2 env L1 {
          %0: L3 = make-callable callable0 {}
          %1: L2 = 3
          %2: L2 = %0(%1) via wrap4 : abi3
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
          L1 = i64
          L2 = bool
          L3 = record thin {
              read: ptr<L1>
              replacement: ptr<L2>
              restore: code<abi0>
              context: ptr<void>
          }
      }
      abis {
          abi0 = (env: ptr<void>, L2) -> L0
          abi1 = (env: ptr<void>) -> L2
      }
      wrappers {}
      callables {}
      fn entry0() : abi1 env L0 {
          %0: L1 = 1
          %1: L2 = scope {
              bind $x = %0
              %2: L3 = acquire $x
              %3: L2 = true
              %4: L1 = swap(%2, %3)
              %5: L2 = scope {
                  bind _ = %4
                  %6: L2 = move $x
                  return %6 : L2
              }
              return %5 : L2
              cleanup {drop $x}
          }
          return %1 : L2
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
          layouts (L0, L3, L4, L5, L6, L2, L1, L7, L8)
          abis (abi0, abi1, abi2, abi3, abi4)
          code (entry0)
      }
      layouts {
          L0 = record thin {
              read: ptr<L6>
              replacement: ptr<L3>
              restore: code<abi2>
              context: ptr<void>
          }
          L1 = bool
          L2 = i64
          L3 = record {
              item0: L1
              item1: L2
          }
          L4 = record environment
          L5 = unit
          L6 = record {
              item0: L2
              item1: L2
          }
          L7 = record thin {
              read: ptr<L2>
              replacement: ptr<L1>
              restore: code<abi1>
              context: ptr<void>
          }
          L8 = record callable {
              environment: ptr<void>
              dispose: code<abi0>
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L5
          abi1 = (env: ptr<void>, L1) -> L5
          abi2 = (env: ptr<void>, L3) -> L5
          abi3 = (env: ptr<void>, L0) -> L7
          abi4 = (env: ptr<void>) -> L3
      }
      wrappers {
          wrap0 : abi3 env L4 = native "native/fst" no-environment
          wrap1 : abi0 env L4 = dispose () drop-captures-and-free
          wrap2 : abi0 env L4 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L8 env L4 {dispose wrap2}
          callable1 : L8 env L4 {dispose wrap1}
      }
      fn entry0() : abi4 env L5 {
          %0: L2 = 1
          %1: L2 = 2
          %2: L6 = (%0, %1)
          %3: L3 = scope {
              bind $x = %2
              %4: L0 = acquire $x
              %5: L8 = make-callable callable0 {}
              %6: L7 = %5(%4) via wrap0 : abi3
              %7: L1 = true
              %8: L2 = swap(%6, %7)
              %9: L3 = scope {
                  bind _ = %8
                  %10: L3 = move $x
                  return %10 : L3
              }
              return %9 : L3
              cleanup {drop $x}
          }
          return %3 : L3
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
          layouts (L0, L3, L4, L5, L6, L8, L2, L1, L9, L7)
          abis (abi0, abi1, abi2, abi3, abi4, abi5)
          code (set0, entry0)
      }
      layouts {
          L0 = record thin {
              read: ptr<L6>
              replacement: ptr<L1>
              restore: code<abi1>
              context: ptr<void>
          }
          L1 = bool
          L2 = i64
          L3 = record {
              item0: L1
              item1: L2
          }
          L4 = record environment
          L5 = unit
          L6 = record {
              item0: L2
              item1: L2
          }
          L7 = record thin {
              read: ptr<L2>
              restore: code<abi5>
              context: ptr<void>
          }
          L8 = record scattered {
              item0: L0
              item1: L7
              restore: code<abi2>
              context: ptr<void>
          }
          L9 = record callable {
              environment: ptr<void>
              dispose: code<abi0>
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L5
          abi1 = (env: ptr<void>, L1) -> L5
          abi2 = (env: ptr<void>, L3) -> L5
          abi3 = (env: ptr<void>) -> L3
          abi4 = (env: ptr<void>, L8) -> L6
          abi5 = (env: ptr<void>, L2) -> L5
      }
      wrappers {
          wrap0 : abi4 env L4 = invoke set0 transfer-captures-and-free
          wrap1 : abi0 env L4 = dispose () drop-captures-and-free
          wrap2 : abi0 env L4 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L9 env L4 {dispose wrap1}
          callable1 : L9 env L4 {dispose wrap2}
      }
      fn set0(lens $p0 ($p0.0, $p0.1): L8) : abi4 env L4 {
          %0: L0 = acquire $p0.0
          %1: L1 = true
          %2: L6 = swap(%0, %1)
          return %2 : L6
          cleanup {restored $p0 : (Bool, Int)}
      }
      fn entry0() : abi3 env L5 {
          %0: L2 = 1
          %1: L2 = 2
          %2: L6 = (%0, %1)
          %3: L3 = scope {
              bind $a = %2
              %4: L2 = 3
              %5: L3 = scope {
                  bind $b = %4
                  %6: L0 = acquire $a
                  %7: L7 = acquire $b
                  %8: L8 = lens-tuple(%6, %7)
                  %9: L9 = make-callable callable1 {}
                  %10: L6 = %9(%8) via wrap0 : abi4
                  %11: L3 = scope {
                      bind _ = %10
                      %12: L1 = move $a
                      %13: L2 = move $b
                      %14: L3 = (%12, %13)
                      return %14 : L3
                  }
                  return %11 : L3
                  cleanup {drop $b}
              }
              return %5 : L3
              cleanup {drop $a}
          }
          return %3 : L3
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
          layouts (L0, L1, L3, L2, L4)
          abis (abi0, abi1, abi2)
          code (lambda0, entry0)
      }
      layouts {
          L0 = record environment
          L1 = unit
          L2 = i64
          L3 = record environment {capture0: L2}
          L4 = record callable {
              environment: ptr<void>
              dispose: code<abi0>
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L1
          abi1 = (env: ptr<void>, L1) -> L2
          abi2 = (env: ptr<void>) -> L2
      }
      wrappers {
          wrap0 : abi0 env L0 = dispose () drop-captures-and-free
          wrap1 : abi1 env L3 = invoke lambda0 transfer-captures-and-free
          wrap2 : abi0 env L3 = dispose (L2) drop-captures-and-free
      }
      callables {
          callable0 : L4 env L3 {dispose wrap2}
          callable1 : L4 env L0 {dispose wrap0}
      }
      fn lambda0((): L1) : abi1 env L3 captures (capture0 $x: L2) {
          %0: L2 = move $x
          return %0 : L2
          cleanup {drop $x}
      }
      fn entry0() : abi2 env L1 {
          %0: L2 = 1
          %1: L2 = scope {
              bind $x = %0
              %2: L2 = move $x
              %3: L4 = make-callable callable0 {capture0 <- %2}
              %4: L2 = scope {
                  bind $f = %3
                  %5: L4 = move $f
                  %6: L1 = ()
                  %7: L2 = %5(%6) via wrap1 : abi1
                  return %7 : L2
                  cleanup {drop $f}
              }
              return %4 : L2
              cleanup {drop $x}
          }
          return %1 : L2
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
          layouts (L0, L1, L3, L4, L2, L5, L6, L7)
          abis (abi0, abi1, abi2, abi3)
          code (lambda0, entry0)
      }
      layouts {
          L0 = record environment
          L1 = unit
          L2 = i64
          L3 = record {
              item0: L2
              item1: L2
          }
          L4 = record environment {capture0: L2}
          L5 = record thin {
              read: ptr<L1>
              replacement: ptr<L2>
              restore: code<abi3>
              context: ptr<void>
          }
          L6 = record thin {
              read: ptr<L2>
              restore: code<abi3>
              context: ptr<void>
          }
          L7 = record callable {
              environment: ptr<void>
              dispose: code<abi0>
              invoke0: code<abi1>
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L1
          abi1 = (env: ptr<void>, L1) -> L2
          abi2 = (env: ptr<void>) -> L3
          abi3 = (env: ptr<void>, L2) -> L1
      }
      wrappers {
          wrap0 : abi0 env L0 = dispose () drop-captures-and-free
          wrap1 : abi0 env L4 = dispose (L2) drop-captures-and-free
          wrap2 : abi1 env L4 = invoke lambda0 transfer-captures-and-free
      }
      callables {
          callable0 : L7 env L4 {
              dispose wrap1
              invoke0 = wrap2 : abi1
          }
          callable1 : L7 env L0 {
              dispose wrap0
              invoke0 : abi1
          }
      }
      fn lambda0((): L1) : abi1 env L4 captures (capture0 $y: L2) {
          %0: L2 = move $y
          return %0 : L2
          cleanup {drop $y}
      }
      fn entry0() : abi2 env L1 {
          %0: L2 = 1
          %1: L3 = scope {
              bind $x = %0
              %2: L6 = acquire $x
              %3: L7 = scope {
                  borrow loan0 = %2
                  %4: L2 = move $x@loan0
                  %5: L7 = make-callable callable0 {capture0 <- %4}
                  %6: L7 = scope {
                      bind $f = %5
                      %7: L5 = acquire $x@loan0
                      %8: L2 = 2
                      %9: L1 = swap(%7, %8)
                      %10: L7 = scope {
                          bind _ = %9
                          %11: L7 = move $f
                          return %11 : L7
                      }
                      return %10 : L7
                      cleanup {drop $f}
                  }
                  return %6 : L7
                  cleanup {release loan0}
              }
              %12: L3 = scope {
                  bind $f_1 = %3
                  %13: L7 = move $f_1
                  %14: L1 = ()
                  %15: L2 = %13.invoke0(%14) : abi1
                  %16: L2 = move $x
                  %17: L3 = (%15, %16)
                  return %17 : L3
                  cleanup {drop $f_1}
              }
              return %12 : L3
              cleanup {drop $x}
          }
          return %1 : L3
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
          entry_c43a9d3e968fc57a5c740d7d2f5f6c7abedd6d72e7a589dff911d7b4ac127289
      )
      forward {
          layouts (
              layout_54b20b8f77742324e649e7ead4daf0ccd75bd10b977b3b6371685b19de27fb62, layout_64473ae69f8949fa55607ae242d12d27093b59abf5caaf867fcd0a1cc8ee6a14, layout_81b93ed7134369b1985845a00bbf2d00eaad0b15d570bf59d2ba3cb4a66bf71b, layout_a856410f93619fd3c75007d83463e946e5bb472b145eb3e992997cb1d207746a
          )
          abis (
              abi_0692a4f2758c448f167590bab208a0dfbb41843f016bae6e7805f58ca4402c6d, abi_bd5c6296049989c187045a3968fe9cba0b5ce68e67ecabbeb1a4dfd0a7f90cf8, abi_d1359a011bdc009b40ee150c0df5ca3a17baf0731d1b202c5fce6023b0d87924
          )
          code (
              code_87a50eaffe3099be49a6e19de4f804c043a94dd3b71c02a4208eb8e37092c80f, entry_c43a9d3e968fc57a5c740d7d2f5f6c7abedd6d72e7a589dff911d7b4ac127289
          )
      }
      layouts {
          layout_54b20b8f77742324e649e7ead4daf0ccd75bd10b977b3b6371685b19de27fb62 = record environment
          layout_64473ae69f8949fa55607ae242d12d27093b59abf5caaf867fcd0a1cc8ee6a14 = unit
          layout_81b93ed7134369b1985845a00bbf2d00eaad0b15d570bf59d2ba3cb4a66bf71b = i64
          layout_a856410f93619fd3c75007d83463e946e5bb472b145eb3e992997cb1d207746a = record callable {
              environment: ptr<void>
              dispose: code<
                  abi_0692a4f2758c448f167590bab208a0dfbb41843f016bae6e7805f58ca4402c6d
              >
          }
      }
      abis {
          abi_0692a4f2758c448f167590bab208a0dfbb41843f016bae6e7805f58ca4402c6d = (env: ptr<void>) -> layout_64473ae69f8949fa55607ae242d12d27093b59abf5caaf867fcd0a1cc8ee6a14
          abi_bd5c6296049989c187045a3968fe9cba0b5ce68e67ecabbeb1a4dfd0a7f90cf8 = (env: ptr<void>) -> layout_81b93ed7134369b1985845a00bbf2d00eaad0b15d570bf59d2ba3cb4a66bf71b
          abi_d1359a011bdc009b40ee150c0df5ca3a17baf0731d1b202c5fce6023b0d87924 = (
              env: ptr<void>, layout_81b93ed7134369b1985845a00bbf2d00eaad0b15d570bf59d2ba3cb4a66bf71b
          ) -> layout_81b93ed7134369b1985845a00bbf2d00eaad0b15d570bf59d2ba3cb4a66bf71b
      }
      wrappers {
          wrapper_4123f6869b22a76b751b2640cb6ac51068272daa8524936ae1ff8279b4e99b01 : abi_0692a4f2758c448f167590bab208a0dfbb41843f016bae6e7805f58ca4402c6d env layout_54b20b8f77742324e649e7ead4daf0ccd75bd10b977b3b6371685b19de27fb62 = dispose () drop-captures-and-free
          wrapper_4125be421a849e6d1242640798b1a2aa3a600334fdf982213ccb55506c0c27f3 : abi_0692a4f2758c448f167590bab208a0dfbb41843f016bae6e7805f58ca4402c6d env layout_54b20b8f77742324e649e7ead4daf0ccd75bd10b977b3b6371685b19de27fb62 = dispose () drop-captures-and-free
          wrapper_4ced06bd815613a6d9bdb229e708c40b0e4355fa526d1768e93a335eff1711ea : abi_d1359a011bdc009b40ee150c0df5ca3a17baf0731d1b202c5fce6023b0d87924 env layout_54b20b8f77742324e649e7ead4daf0ccd75bd10b977b3b6371685b19de27fb62 = invoke code_87a50eaffe3099be49a6e19de4f804c043a94dd3b71c02a4208eb8e37092c80f transfer-captures-and-free
      }
      callables {
          callable_bd9b8fa7f82bf3e3b3083c588afa5ab2caf5a682a43c18f3d2f5b6ca114262c8 : layout_a856410f93619fd3c75007d83463e946e5bb472b145eb3e992997cb1d207746a env layout_54b20b8f77742324e649e7ead4daf0ccd75bd10b977b3b6371685b19de27fb62 {
              dispose wrapper_4123f6869b22a76b751b2640cb6ac51068272daa8524936ae1ff8279b4e99b01
          }
          callable_c89e290e0cc62982ac5442af7a028785fab157e4f5c7f210f6ce582f9d65bf60 : layout_a856410f93619fd3c75007d83463e946e5bb472b145eb3e992997cb1d207746a env layout_54b20b8f77742324e649e7ead4daf0ccd75bd10b977b3b6371685b19de27fb62 {
              dispose wrapper_4125be421a849e6d1242640798b1a2aa3a600334fdf982213ccb55506c0c27f3
          }
      }
      fn code_87a50eaffe3099be49a6e19de4f804c043a94dd3b71c02a4208eb8e37092c80f(
          unit/definition/id/p1: layout_81b93ed7134369b1985845a00bbf2d00eaad0b15d570bf59d2ba3cb4a66bf71b
      ) : abi_d1359a011bdc009b40ee150c0df5ca3a17baf0731d1b202c5fce6023b0d87924 env layout_54b20b8f77742324e649e7ead4daf0ccd75bd10b977b3b6371685b19de27fb62 source "spec_9522d5b7f05e6e51b3c8f749925b60f18d0c82d28df52987ac27fc701ca45f02" "unit/definition/id/n0/function" {
          unit/definition/id/v0: layout_81b93ed7134369b1985845a00bbf2d00eaad0b15d570bf59d2ba3cb4a66bf71b = move unit/definition/id/p1 @ "unit/definition/id/n2"
          return unit/definition/id/v0 : layout_81b93ed7134369b1985845a00bbf2d00eaad0b15d570bf59d2ba3cb4a66bf71b
          cleanup {drop unit/definition/id/p1}
      }
      fn entry_c43a9d3e968fc57a5c740d7d2f5f6c7abedd6d72e7a589dff911d7b4ac127289() : abi_bd5c6296049989c187045a3968fe9cba0b5ce68e67ecabbeb1a4dfd0a7f90cf8 env layout_64473ae69f8949fa55607ae242d12d27093b59abf5caaf867fcd0a1cc8ee6a14 source "spec_df817f8180dc300900bb4c1a8ef1f61aca443eb718bf4026f4ec95f3f55de15c" {
          unit/expression/0/v0: layout_a856410f93619fd3c75007d83463e946e5bb472b145eb3e992997cb1d207746a = make-callable callable_c89e290e0cc62982ac5442af7a028785fab157e4f5c7f210f6ce582f9d65bf60 {} @ "unit/expression/0/n2"
          unit/expression/0/v1: layout_81b93ed7134369b1985845a00bbf2d00eaad0b15d570bf59d2ba3cb4a66bf71b = 1 @ "unit/expression/0/n1"
          unit/expression/0/v2: layout_81b93ed7134369b1985845a00bbf2d00eaad0b15d570bf59d2ba3cb4a66bf71b = unit/expression/0/v0(unit/expression/0/v1) via wrapper_4ced06bd815613a6d9bdb229e708c40b0e4355fa526d1768e93a335eff1711ea : abi_d1359a011bdc009b40ee150c0df5ca3a17baf0731d1b202c5fce6023b0d87924 @ "unit/expression/0/n0"
          return unit/expression/0/v2 : layout_81b93ed7134369b1985845a00bbf2d00eaad0b15d570bf59d2ba3cb4a66bf71b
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
          layouts (L0, L1, L2)
          abis (abi0)
          code (entry0)
      }
      layouts {
          L0 = unit
          L1 = i64
          L2 = record {
              item0: L1
              item1: L1
              item2: L1
              item3: L1
          }
      }
      abis {abi0 = (env: ptr<void>) -> L2}
      wrappers {}
      callables {}
      fn entry0() : abi0 env L0 {
          %0: L1 = NaN
          %1: L1 = Infinity
          %2: L1 = -Infinity
          %3: L1 = -0
          %4: L2 = (%0, %1, %2, %3)
          return %4 : L2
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
          L0 = record environment
          L1 = unit
          L2 = i64
          L3 = record callable {
              environment: ptr<void>
              dispose: code<abi0>
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L1
          abi1 = (env: ptr<void>, L2, L2) -> L2
          abi2 = (env: ptr<void>) -> L2
          abi3 = (env: ptr<void>, L2) -> L2
      }
      wrappers {
          wrap0 : abi0 env L0 = dispose () drop-captures-and-free
          wrap1 : abi0 env L0 = dispose () drop-captures-and-free
          wrap2 : abi0 env L0 = dispose () drop-captures-and-free
          wrap3 : abi1 env L0 = native "native/-" no-environment
          wrap4 : abi3 env L0 = invoke count0 transfer-captures-and-free
          wrap5 : abi0 env L0 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L3 env L0 {dispose wrap5}
          callable1 : L3 env L0 {dispose wrap2}
          callable2 : L3 env L0 {dispose wrap0}
          callable3 : L3 env L0 {dispose wrap1}
      }
      fn count0($n: L2) : abi3 env L0 {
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
                  %6: L2 = native/-(%4, %5) via wrap3 : abi1
                  %7: L2 = %3(%6) via wrap4 : abi3
                  return %7 : L2
              }
          }
          return %1 : L2
          cleanup {drop $n}
      }
      fn entry0() : abi2 env L1 {
          %0: L3 = make-callable callable0 {}
          %1: L2 = 3
          %2: L2 = %0(%1) via wrap4 : abi3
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
