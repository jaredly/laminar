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
          layouts (L0, L3, L4, L1, L5, L2)
          abis (abi0, abi1, abi2, abi3)
          code (id0, id1, entry0)
      }
      layouts {
          L0 = record environment
          L1 = i64
          L2 = bool
          L3 = record {
              item0: L1
              item1: L2
          }
          L4 = unit
          L5 = record callable {
              environment: ptr<void>
              dispose: code<abi1>
          }
      }
      abis {
          abi0 = (env: ptr<void>, L2) -> L2
          abi1 = (env: ptr<void>) -> L4
          abi2 = (env: ptr<void>, L1) -> L1
          abi3 = (env: ptr<void>) -> L3
      }
      wrappers {
          wrap0 : abi1 env L0 = dispose () drop-captures-and-free
          wrap1 : abi1 env L0 = dispose () drop-captures-and-free
          wrap2 : abi0 env L0 = invoke id0 transfer-captures-and-free
          wrap3 : abi1 env L0 = dispose () drop-captures-and-free
          wrap4 : abi2 env L0 = invoke id1 transfer-captures-and-free
          wrap5 : abi1 env L0 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L5 env L0 {dispose wrap0}
          callable1 : L5 env L0 {dispose wrap1}
          callable2 : L5 env L0 {dispose wrap5}
          callable3 : L5 env L0 {dispose wrap3}
      }
      fn id0($x: L2) : abi0 env L0 {
          %0: L2 = move $x
          return %0 : L2
          cleanup {drop $x}
      }
      fn id1($x: L1) : abi2 env L0 {
          %0: L1 = move $x
          return %0 : L1
          cleanup {drop $x}
      }
      fn entry0() : abi3 env L4 {
          %0: L5 = make-callable callable0 {}
          %1: L1 = 1
          %2: L1 = %0(%1) via wrap4 : abi2
          %3: L5 = make-callable callable1 {}
          %4: L2 = true
          %5: L2 = %3(%4) via wrap2 : abi0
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
          layouts (L0, L3, L2, L4, L5, L1, L7, L8, L10, L11, L6, L9)
          abis (abi0, abi1, abi2, abi3, abi4, abi5)
          code (first0, entry0)
      }
      layouts {
          L0 = record environment
          L1 = i64
          L2 = record {
              item0: L1
              item1: L1
          }
          L3 = record {
              item0: L2
              item1: L1
          }
          L4 = record thin {
              read: ptr<L2>
              replacement: ptr<L9>
              restore: code<abi0>
              context: ptr<void>
          }
          L5 = unit
          L6 = record thin {
              read: ptr<L1>
              restore: code<abi1>
              context: ptr<void>
          }
          L7 = record scattered {
              item0: L4
              item1: L6
              restore: code<abi5>
              context: ptr<void>
          }
          L8 = record callable {
              environment: ptr<void>
              dispose: code<abi3>
          }
          L9 = bool
          L10 = record {
              item0: L9
              item1: L1
          }
          L11 = record thin {
              read: ptr<L3>
              replacement: ptr<L10>
              restore: code<abi5>
              context: ptr<void>
          }
      }
      abis {
          abi0 = (env: ptr<void>, L9) -> L5
          abi1 = (env: ptr<void>, L1) -> L5
          abi2 = (env: ptr<void>) -> L10
          abi3 = (env: ptr<void>) -> L5
          abi4 = (env: ptr<void>, L7) -> L4
          abi5 = (env: ptr<void>, L10) -> L5
      }
      wrappers {
          wrap0 : abi3 env L0 = dispose () drop-captures-and-free
          wrap1 : abi3 env L0 = dispose () drop-captures-and-free
          wrap2 : abi4 env L0 = invoke first0 transfer-captures-and-free
      }
      callables {
          callable0 : L8 env L0 {dispose wrap0}
          callable1 : L8 env L0 {dispose wrap1}
      }
      fn first0(lens $p0 ($p0.0, $p0.1): L7) : abi4 env L0 {
          %0: L4 = acquire $p0.0
          return %0 : L4
          cleanup after-restore {restored $p0 : (Bool, Int)}
      }
      fn entry0() : abi2 env L5 {
          %0: L1 = 1
          %1: L1 = 2
          %2: L2 = (%0, %1)
          %3: L1 = 3
          %4: L3 = (%2, %3)
          %5: L10 = scope {
              bind $pair = %4
              %6: L11 = acquire $pair
              %7: L8 = make-callable callable0 {}
              %8: L4 = %7(%6) via wrap2 : abi4
              %9: L9 = true
              %10: L2 = swap(%8, %9)
              %11: L10 = scope {
                  bind _ = %10
                  %12: L10 = move $pair
                  return %12 : L10
              }
              return %11 : L10
              cleanup {drop $pair}
          }
          return %5 : L10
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
          layouts (L0, L1, L2, L3, L4)
          abis (abi0, abi1, abi2)
          code (lambda0, entry0)
      }
      layouts {
          L0 = record environment
          L1 = unit
          L2 = i64
          L3 = record callable {
              environment: ptr<void>
              dispose: code<abi1>
          }
          L4 = record environment {capture0: L2}
      }
      abis {
          abi0 = (env: ptr<void>, L1) -> L2
          abi1 = (env: ptr<void>) -> L1
          abi2 = (env: ptr<void>) -> L2
      }
      wrappers {
          wrap0 : abi1 env L4 = dispose (L2) drop-captures-and-free
          wrap1 : abi1 env L0 = dispose () drop-captures-and-free
          wrap2 : abi0 env L4 = invoke lambda0 transfer-captures-and-free
      }
      callables {
          callable0 : L3 env L0 {dispose wrap1}
          callable1 : L3 env L4 {dispose wrap0}
      }
      fn lambda0((): L1) : abi0 env L4 captures (capture0 $x: L2) {
          %0: L2 = move $x
          return %0 : L2
          cleanup {drop $x}
      }
      fn entry0() : abi2 env L1 {
          %0: L2 = 1
          %1: L2 = scope {
              bind $x = %0
              %2: L2 = move $x
              %3: L3 = make-callable callable1 {capture0 <- %2}
              %4: L2 = scope {
                  bind $f = %3
                  %5: L3 = move $f
                  %6: L1 = ()
                  %7: L2 = %5(%6) via wrap2 : abi0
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
              dispose: code<abi1>
          }
      }
      abis {
          abi0 = (env: ptr<void>, L2, L2) -> L2
          abi1 = (env: ptr<void>) -> L1
          abi2 = (env: ptr<void>) -> L2
      }
      wrappers {
          wrap0 : abi1 env L0 = dispose () drop-captures-and-free
          wrap1 : abi0 env L0 = native "native/+" no-environment
          wrap2 : abi1 env L0 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L3 env L0 {dispose wrap0}
          callable1 : L3 env L0 {dispose wrap2}
      }
      fn entry0() : abi2 env L1 {
          %0: L2 = 1
          %1: L2 = scope {
              bind $x = %0
              %2: L2 = move $x
              %3: L2 = 2
              %4: L2 = native/+(%2, %3) via wrap1 : abi0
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
          layouts (L0, L1, L3, L2)
          abis (abi0)
          code (entry0)
      }
      layouts {
          L0 = unit
          L1 = i64
          L2 = bool
          L3 = record {
              item0: L1
              item1: L2
              item2: L0
          }
      }
      abis {abi0 = (env: ptr<void>) -> L3}
      wrappers {}
      callables {}
      fn entry0() : abi0 env L0 {
          %0: L1 = 1
          %1: L2 = true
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
          layouts (L0, L3, L4, L1, L5, L2)
          abis (abi0, abi1, abi2, abi3)
          code (id0, id1, entry0)
      }
      layouts {
          L0 = record environment
          L1 = i64
          L2 = bool
          L3 = record {
              item0: L1
              item1: L2
          }
          L4 = unit
          L5 = record callable {
              environment: ptr<void>
              dispose: code<abi1>
          }
      }
      abis {
          abi0 = (env: ptr<void>, L2) -> L2
          abi1 = (env: ptr<void>) -> L4
          abi2 = (env: ptr<void>, L1) -> L1
          abi3 = (env: ptr<void>) -> L3
      }
      wrappers {
          wrap0 : abi1 env L0 = dispose () drop-captures-and-free
          wrap1 : abi1 env L0 = dispose () drop-captures-and-free
          wrap2 : abi0 env L0 = invoke id0 transfer-captures-and-free
          wrap3 : abi1 env L0 = dispose () drop-captures-and-free
          wrap4 : abi2 env L0 = invoke id1 transfer-captures-and-free
          wrap5 : abi1 env L0 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L5 env L0 {dispose wrap0}
          callable1 : L5 env L0 {dispose wrap1}
          callable2 : L5 env L0 {dispose wrap5}
          callable3 : L5 env L0 {dispose wrap3}
      }
      fn id0($x: L2) : abi0 env L0 {
          %0: L2 = move $x
          return %0 : L2
          cleanup {drop $x}
      }
      fn id1($x: L1) : abi2 env L0 {
          %0: L1 = move $x
          return %0 : L1
          cleanup {drop $x}
      }
      fn entry0() : abi3 env L4 {
          %0: L5 = make-callable callable0 {}
          %1: L1 = 1
          %2: L1 = %0(%1) via wrap4 : abi2
          %3: L5 = make-callable callable1 {}
          %4: L2 = true
          %5: L2 = %3(%4) via wrap2 : abi0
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
          abi1 = (env: ptr<void>, L2) -> L2
          abi2 = (env: ptr<void>) -> L2
      }
      wrappers {
          wrap0 : abi0 env L0 = dispose () drop-captures-and-free
          wrap1 : abi0 env L0 = dispose () drop-captures-and-free
          wrap2 : abi1 env L0 = invoke id0 transfer-captures-and-free
      }
      callables {
          callable0 : L3 env L0 {dispose wrap0}
          callable1 : L3 env L0 {dispose wrap1}
      }
      fn id0($x: L2) : abi1 env L0 {
          %0: L2 = move $x
          return %0 : L2
          cleanup {drop $x}
      }
      fn entry0() : abi2 env L1 {
          %0: L3 = make-callable callable0 {}
          %1: L2 = 2
          %2: L2 = %0(%1) via wrap2 : abi1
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
          L2 = record callable {
              environment: ptr<void>
              dispose: code<abi2>
          }
          L3 = f64
      }
      abis {
          abi0 = (env: ptr<void>, L3) -> L3
          abi1 = (env: ptr<void>) -> L3
          abi2 = (env: ptr<void>) -> L1
      }
      wrappers {
          wrap0 : abi2 env L0 = dispose () drop-captures-and-free
          wrap1 : abi0 env L0 = invoke id0 transfer-captures-and-free
          wrap2 : abi2 env L0 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L2 env L0 {dispose wrap0}
          callable1 : L2 env L0 {dispose wrap2}
      }
      fn id0($x: L3) : abi0 env L0 {
          %0: L3 = move $x
          return %0 : L3
          cleanup {drop $x}
      }
      fn entry0() : abi1 env L1 {
          %0: L2 = make-callable callable1 {}
          %1: L3 = 2
          %2: L3 = %0(%1) via wrap1 : abi0
          return %2 : L3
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
              dispose: code<abi2>
          }
          L4 = record thin {
              read: ptr<L1>
              replacement: ptr<L2>
              restore: code<abi0>
              context: ptr<void>
          }
          L5 = record thin {
              read: ptr<L2>
              restore: code<abi0>
              context: ptr<void>
          }
      }
      abis {
          abi0 = (env: ptr<void>, L2) -> L1
          abi1 = (env: ptr<void>, L2, L2) -> L2
          abi2 = (env: ptr<void>) -> L1
          abi3 = (env: ptr<void>) -> L2
          abi4 = (env: ptr<void>, L5) -> L1
      }
      wrappers {
          wrap0 : abi2 env L0 = dispose () drop-captures-and-free
          wrap1 : abi2 env L0 = dispose () drop-captures-and-free
          wrap2 : abi4 env L0 = invoke inc0 transfer-captures-and-free
          wrap3 : abi2 env L0 = dispose () drop-captures-and-free
          wrap4 : abi1 env L0 = native "native/+" no-environment
          wrap5 : abi2 env L0 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L3 env L0 {dispose wrap5}
          callable1 : L3 env L0 {dispose wrap1}
          callable2 : L3 env L0 {dispose wrap0}
          callable3 : L3 env L0 {dispose wrap3}
      }
      fn inc0(lens $p0 $p0: L5) : abi4 env L0 {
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
              %3: L3 = make-callable callable2 {}
              %4: L1 = %3(%2) via wrap2 : abi4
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
          layouts (L0, L2, L4, L5, L1, L6, L7, L3)
          abis (abi0, abi1, abi2, abi3, abi4, abi5)
          code (inc0, entry0)
      }
      layouts {
          L0 = record environment
          L1 = i64
          L2 = record {
              item0: L1
              item1: L1
          }
          L3 = record thin {
              read: ptr<L1>
              restore: code<abi0>
              context: ptr<void>
          }
          L4 = record scattered {
              item0: L3
              item1: L3
              restore: code<abi5>
              context: ptr<void>
          }
          L5 = unit
          L6 = record callable {
              environment: ptr<void>
              dispose: code<abi4>
          }
          L7 = record thin {
              read: ptr<L5>
              replacement: ptr<L1>
              restore: code<abi0>
              context: ptr<void>
          }
      }
      abis {
          abi0 = (env: ptr<void>, L1) -> L5
          abi1 = (env: ptr<void>, L4) -> L5
          abi2 = (env: ptr<void>, L1, L1) -> L1
          abi3 = (env: ptr<void>) -> L2
          abi4 = (env: ptr<void>) -> L5
          abi5 = (env: ptr<void>, L2) -> L5
      }
      wrappers {
          wrap0 : abi4 env L0 = dispose () drop-captures-and-free
          wrap1 : abi4 env L0 = dispose () drop-captures-and-free
          wrap2 : abi1 env L0 = invoke inc0 transfer-captures-and-free
          wrap3 : abi4 env L0 = dispose () drop-captures-and-free
          wrap4 : abi2 env L0 = native "native/+" no-environment
          wrap5 : abi4 env L0 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L6 env L0 {dispose wrap1}
          callable1 : L6 env L0 {dispose wrap3}
          callable2 : L6 env L0 {dispose wrap5}
          callable3 : L6 env L0 {dispose wrap0}
      }
      fn inc0(lens $p0 ($p0.0, $p0.1): L4) : abi1 env L0 {
          %0: L7 = acquire $p0.0
          %1: L1 = move $p0.0
          %2: L1 = 1
          %3: L1 = native/+(%1, %2) via wrap4 : abi2
          %4: L5 = swap(%0, %3)
          return %4 : L5
          cleanup {restored $p0 : (Int, Int)}
      }
      fn entry0() : abi3 env L5 {
          %0: L1 = 1
          %1: L2 = scope {
              bind $a = %0
              %2: L1 = 2
              %3: L2 = scope {
                  bind $b = %2
                  %4: L3 = acquire $a
                  %5: L3 = acquire $b
                  %6: L4 = lens-tuple(%4, %5)
                  %7: L6 = make-callable callable1 {}
                  %8: L5 = %7(%6) via wrap2 : abi1
                  %9: L2 = scope {
                      bind _ = %8
                      %10: L1 = move $a
                      %11: L1 = move $b
                      %12: L2 = (%10, %11)
                      return %12 : L2
                  }
                  return %9 : L2
                  cleanup {drop $b}
              }
              return %3 : L2
              cleanup {drop $a}
          }
          return %1 : L2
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
          layouts (L0, L2, L4, L5, L1, L6, L7, L8, L3)
          abis (abi0, abi1, abi2, abi3, abi4, abi5)
          code (inc0, entry0)
      }
      layouts {
          L0 = record environment
          L1 = i64
          L2 = record {
              item0: L1
              item1: L1
          }
          L3 = record thin {
              read: ptr<L1>
              restore: code<abi0>
              context: ptr<void>
          }
          L4 = record scattered {
              item0: L3
              item1: L3
              restore: code<abi5>
              context: ptr<void>
          }
          L5 = unit
          L6 = record callable {
              environment: ptr<void>
              dispose: code<abi4>
          }
          L7 = record thin {
              read: ptr<L2>
              restore: code<abi5>
              context: ptr<void>
          }
          L8 = record thin {
              read: ptr<L5>
              replacement: ptr<L1>
              restore: code<abi0>
              context: ptr<void>
          }
      }
      abis {
          abi0 = (env: ptr<void>, L1) -> L5
          abi1 = (env: ptr<void>, L4) -> L5
          abi2 = (env: ptr<void>, L1, L1) -> L1
          abi3 = (env: ptr<void>) -> L2
          abi4 = (env: ptr<void>) -> L5
          abi5 = (env: ptr<void>, L2) -> L5
      }
      wrappers {
          wrap0 : abi4 env L0 = dispose () drop-captures-and-free
          wrap1 : abi4 env L0 = dispose () drop-captures-and-free
          wrap2 : abi1 env L0 = invoke inc0 transfer-captures-and-free
          wrap3 : abi4 env L0 = dispose () drop-captures-and-free
          wrap4 : abi2 env L0 = native "native/+" no-environment
          wrap5 : abi4 env L0 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L6 env L0 {dispose wrap1}
          callable1 : L6 env L0 {dispose wrap3}
          callable2 : L6 env L0 {dispose wrap5}
          callable3 : L6 env L0 {dispose wrap0}
      }
      fn inc0(lens $p0 ($p0.0, $p0.1): L4) : abi1 env L0 {
          %0: L8 = acquire $p0.0
          %1: L1 = move $p0.0
          %2: L1 = 1
          %3: L1 = native/+(%1, %2) via wrap4 : abi2
          %4: L5 = swap(%0, %3)
          return %4 : L5
          cleanup {restored $p0 : (Int, Int)}
      }
      fn entry0() : abi3 env L5 {
          %0: L1 = 1
          %1: L1 = 2
          %2: L2 = (%0, %1)
          %3: L2 = scope {
              bind $x = %2
              %4: L7 = acquire $x
              %5: L6 = make-callable callable1 {}
              %6: L5 = %5(%4) via wrap2 : abi1
              %7: L2 = scope {
                  bind _ = %6
                  %8: L2 = move $x
                  return %8 : L2
              }
              return %7 : L2
              cleanup {drop $x}
          }
          return %3 : L2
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
              dispose: code<abi1>
          }
      }
      abis {
          abi0 = (env: ptr<void>, L2, L2) -> L2
          abi1 = (env: ptr<void>) -> L1
          abi2 = (env: ptr<void>, L2) -> L2
          abi3 = (env: ptr<void>) -> L2
      }
      wrappers {
          wrap0 : abi0 env L0 = native "native/-" no-environment
          wrap1 : abi1 env L0 = dispose () drop-captures-and-free
          wrap2 : abi1 env L0 = dispose () drop-captures-and-free
          wrap3 : abi1 env L0 = dispose () drop-captures-and-free
          wrap4 : abi2 env L0 = invoke count0 transfer-captures-and-free
          wrap5 : abi1 env L0 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L3 env L0 {dispose wrap5}
          callable1 : L3 env L0 {dispose wrap1}
          callable2 : L3 env L0 {dispose wrap3}
          callable3 : L3 env L0 {dispose wrap2}
      }
      fn count0($n: L2) : abi2 env L0 {
          %0: L2 = scalar-read $n
          %1: L2 = match %0 {
              0 -> {
                  %2: L2 = 0
                  return %2 : L2
                  cleanup {drop $n}
              }
              _ -> {
                  %3: L3 = make-callable callable3 {}
                  %4: L2 = move $n
                  %5: L2 = 1
                  %6: L2 = native/-(%4, %5) via wrap0 : abi0
                  %7: L2 = %3(%6) via wrap4 : abi2
                  return %7 : L2
              }
          }
          return %1 : L2
          cleanup {drop $n}
      }
      fn entry0() : abi3 env L1 {
          %0: L3 = make-callable callable3 {}
          %1: L2 = 3
          %2: L2 = %0(%1) via wrap4 : abi2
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
          L2 = record thin {
              read: ptr<L1>
              replacement: ptr<L3>
              restore: code<abi0>
              context: ptr<void>
          }
          L3 = bool
      }
      abis {
          abi0 = (env: ptr<void>, L3) -> L0
          abi1 = (env: ptr<void>) -> L3
      }
      wrappers {}
      callables {}
      fn entry0() : abi1 env L0 {
          %0: L1 = 1
          %1: L3 = scope {
              bind $x = %0
              %2: L2 = acquire $x
              %3: L3 = true
              %4: L1 = swap(%2, %3)
              %5: L3 = scope {
                  bind _ = %4
                  %6: L3 = move $x
                  return %6 : L3
              }
              return %5 : L3
              cleanup {drop $x}
          }
          return %1 : L3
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
          layouts (L0, L2, L3, L1, L4, L5, L7, L6, L8)
          abis (abi0, abi1, abi2, abi3, abi4)
          code (entry0)
      }
      layouts {
          L0 = record environment
          L1 = i64
          L2 = record {
              item0: L1
              item1: L1
          }
          L3 = unit
          L4 = record callable {
              environment: ptr<void>
              dispose: code<abi3>
          }
          L5 = record thin {
              read: ptr<L1>
              replacement: ptr<L6>
              restore: code<abi1>
              context: ptr<void>
          }
          L6 = bool
          L7 = record {
              item0: L6
              item1: L1
          }
          L8 = record thin {
              read: ptr<L2>
              replacement: ptr<L7>
              restore: code<abi4>
              context: ptr<void>
          }
      }
      abis {
          abi0 = (env: ptr<void>, L8) -> L5
          abi1 = (env: ptr<void>, L6) -> L3
          abi2 = (env: ptr<void>) -> L7
          abi3 = (env: ptr<void>) -> L3
          abi4 = (env: ptr<void>, L7) -> L3
      }
      wrappers {
          wrap0 : abi3 env L0 = dispose () drop-captures-and-free
          wrap1 : abi3 env L0 = dispose () drop-captures-and-free
          wrap2 : abi0 env L0 = native "native/fst" no-environment
      }
      callables {
          callable0 : L4 env L0 {dispose wrap1}
          callable1 : L4 env L0 {dispose wrap0}
      }
      fn entry0() : abi2 env L3 {
          %0: L1 = 1
          %1: L1 = 2
          %2: L2 = (%0, %1)
          %3: L7 = scope {
              bind $x = %2
              %4: L8 = acquire $x
              %5: L4 = make-callable callable1 {}
              %6: L5 = %5(%4) via wrap2 : abi0
              %7: L6 = true
              %8: L1 = swap(%6, %7)
              %9: L7 = scope {
                  bind _ = %8
                  %10: L7 = move $x
                  return %10 : L7
              }
              return %9 : L7
              cleanup {drop $x}
          }
          return %3 : L7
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
          layouts (L0, L2, L3, L4, L1, L6, L7, L9, L5, L8)
          abis (abi0, abi1, abi2, abi3, abi4, abi5)
          code (set0, entry0)
      }
      layouts {
          L0 = record environment
          L1 = i64
          L2 = record {
              item0: L1
              item1: L1
          }
          L3 = record thin {
              read: ptr<L2>
              replacement: ptr<L8>
              restore: code<abi0>
              context: ptr<void>
          }
          L4 = unit
          L5 = record thin {
              read: ptr<L1>
              restore: code<abi1>
              context: ptr<void>
          }
          L6 = record scattered {
              item0: L3
              item1: L5
              restore: code<abi5>
              context: ptr<void>
          }
          L7 = record callable {
              environment: ptr<void>
              dispose: code<abi4>
          }
          L8 = bool
          L9 = record {
              item0: L8
              item1: L1
          }
      }
      abis {
          abi0 = (env: ptr<void>, L8) -> L4
          abi1 = (env: ptr<void>, L1) -> L4
          abi2 = (env: ptr<void>, L6) -> L2
          abi3 = (env: ptr<void>) -> L9
          abi4 = (env: ptr<void>) -> L4
          abi5 = (env: ptr<void>, L9) -> L4
      }
      wrappers {
          wrap0 : abi4 env L0 = dispose () drop-captures-and-free
          wrap1 : abi2 env L0 = invoke set0 transfer-captures-and-free
          wrap2 : abi4 env L0 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L7 env L0 {dispose wrap2}
          callable1 : L7 env L0 {dispose wrap0}
      }
      fn set0(lens $p0 ($p0.0, $p0.1): L6) : abi2 env L0 {
          %0: L3 = acquire $p0.0
          %1: L8 = true
          %2: L2 = swap(%0, %1)
          return %2 : L2
          cleanup {restored $p0 : (Bool, Int)}
      }
      fn entry0() : abi3 env L4 {
          %0: L1 = 1
          %1: L1 = 2
          %2: L2 = (%0, %1)
          %3: L9 = scope {
              bind $a = %2
              %4: L1 = 3
              %5: L9 = scope {
                  bind $b = %4
                  %6: L3 = acquire $a
                  %7: L5 = acquire $b
                  %8: L6 = lens-tuple(%6, %7)
                  %9: L7 = make-callable callable1 {}
                  %10: L2 = %9(%8) via wrap1 : abi2
                  %11: L9 = scope {
                      bind _ = %10
                      %12: L8 = move $a
                      %13: L1 = move $b
                      %14: L9 = (%12, %13)
                      return %14 : L9
                  }
                  return %11 : L9
                  cleanup {drop $b}
              }
              return %5 : L9
              cleanup {drop $a}
          }
          return %3 : L9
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
          layouts (L0, L1, L2, L3, L4)
          abis (abi0, abi1, abi2)
          code (lambda0, entry0)
      }
      layouts {
          L0 = record environment
          L1 = unit
          L2 = i64
          L3 = record callable {
              environment: ptr<void>
              dispose: code<abi1>
          }
          L4 = record environment {capture0: L2}
      }
      abis {
          abi0 = (env: ptr<void>, L1) -> L2
          abi1 = (env: ptr<void>) -> L1
          abi2 = (env: ptr<void>) -> L2
      }
      wrappers {
          wrap0 : abi1 env L4 = dispose (L2) drop-captures-and-free
          wrap1 : abi1 env L0 = dispose () drop-captures-and-free
          wrap2 : abi0 env L4 = invoke lambda0 transfer-captures-and-free
      }
      callables {
          callable0 : L3 env L0 {dispose wrap1}
          callable1 : L3 env L4 {dispose wrap0}
      }
      fn lambda0((): L1) : abi0 env L4 captures (capture0 $x: L2) {
          %0: L2 = move $x
          return %0 : L2
          cleanup {drop $x}
      }
      fn entry0() : abi2 env L1 {
          %0: L2 = 1
          %1: L2 = scope {
              bind $x = %0
              %2: L2 = move $x
              %3: L3 = make-callable callable1 {capture0 <- %2}
              %4: L2 = scope {
                  bind $f = %3
                  %5: L3 = move $f
                  %6: L1 = ()
                  %7: L2 = %5(%6) via wrap2 : abi0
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
          layouts (L0, L2, L3, L1, L4, L5, L6, L7)
          abis (abi0, abi1, abi2, abi3)
          code (lambda0, entry0)
      }
      layouts {
          L0 = record environment
          L1 = i64
          L2 = record {
              item0: L1
              item1: L1
          }
          L3 = unit
          L4 = record thin {
              read: ptr<L3>
              replacement: ptr<L1>
              restore: code<abi1>
              context: ptr<void>
          }
          L5 = record environment {capture0: L1}
          L6 = record thin {
              read: ptr<L1>
              restore: code<abi1>
              context: ptr<void>
          }
          L7 = record callable {
              environment: ptr<void>
              dispose: code<abi3>
              invoke0: code<abi0>
          }
      }
      abis {
          abi0 = (env: ptr<void>, L3) -> L1
          abi1 = (env: ptr<void>, L1) -> L3
          abi2 = (env: ptr<void>) -> L2
          abi3 = (env: ptr<void>) -> L3
      }
      wrappers {
          wrap0 : abi3 env L5 = dispose (L1) drop-captures-and-free
          wrap1 : abi0 env L5 = invoke lambda0 transfer-captures-and-free
          wrap2 : abi3 env L0 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L7 env L0 {
              dispose wrap2
              invoke0 : abi0
          }
          callable1 : L7 env L5 {
              dispose wrap0
              invoke0 = wrap1 : abi0
          }
      }
      fn lambda0((): L3) : abi0 env L5 captures (capture0 $y: L1) {
          %0: L1 = move $y
          return %0 : L1
          cleanup {drop $y}
      }
      fn entry0() : abi2 env L3 {
          %0: L1 = 1
          %1: L2 = scope {
              bind $x = %0
              %2: L6 = acquire $x
              %3: L7 = scope {
                  borrow loan0 = %2
                  %4: L1 = move $x@loan0
                  %5: L7 = make-callable callable1 {capture0 <- %4}
                  %6: L7 = scope {
                      bind $f = %5
                      %7: L4 = acquire $x@loan0
                      %8: L1 = 2
                      %9: L3 = swap(%7, %8)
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
              %12: L2 = scope {
                  bind $f_1 = %3
                  %13: L7 = move $f_1
                  %14: L3 = ()
                  %15: L1 = %13.invoke0(%14) : abi0
                  %16: L1 = move $x
                  %17: L2 = (%15, %16)
                  return %17 : L2
                  cleanup {drop $f_1}
              }
              return %12 : L2
              cleanup {drop $x}
          }
          return %1 : L2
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
          entry_5bf7a2ea51a6b74b0ba577a69d3b40d3a4bc7991f4189ee6013842203377e6a8
      )
      forward {
          layouts (
              layout_003c2464d9d5d6662bea5f2be01240276f9592227cf17c65bb3c0dd9e3b2bbbe, layout_4103a7c6a53602db96be07ff31c05be3af17c391a09fccd35bd2230152d47ddf, layout_4552ac30e4cd6adafdb91f79d02f47d201a5f42a8a9eac48846852fb2b144b7c, layout_475c0aaa32bb52336e69111197398a8246ed8e9442ff0c62e48a849a31da9fba
          )
          abis (
              abi_7c760fc1f2271d8c4d152022bd395cc763de612bf259a215ab5535b4fbdda94e, abi_8d794c620220901c416615558cd30ae0cd5e1b4bab972b44aaccd41a52cc6b9d, abi_b1f15b3b86823fafb3cf9a2fa1346ac47e3a12d58557dee27897330771bfc4a8
          )
          code (
              code_bc043ba765e648253a1ce4ba0dd3d3195b56350ebb1f04ce51af120790ac993b, entry_5bf7a2ea51a6b74b0ba577a69d3b40d3a4bc7991f4189ee6013842203377e6a8
          )
      }
      layouts {
          layout_003c2464d9d5d6662bea5f2be01240276f9592227cf17c65bb3c0dd9e3b2bbbe = record environment
          layout_4103a7c6a53602db96be07ff31c05be3af17c391a09fccd35bd2230152d47ddf = unit
          layout_4552ac30e4cd6adafdb91f79d02f47d201a5f42a8a9eac48846852fb2b144b7c = i64
          layout_475c0aaa32bb52336e69111197398a8246ed8e9442ff0c62e48a849a31da9fba = record callable {
              environment: ptr<void>
              dispose: code<
                  abi_7c760fc1f2271d8c4d152022bd395cc763de612bf259a215ab5535b4fbdda94e
              >
          }
      }
      abis {
          abi_7c760fc1f2271d8c4d152022bd395cc763de612bf259a215ab5535b4fbdda94e = (env: ptr<void>) -> layout_4103a7c6a53602db96be07ff31c05be3af17c391a09fccd35bd2230152d47ddf
          abi_8d794c620220901c416615558cd30ae0cd5e1b4bab972b44aaccd41a52cc6b9d = (
              env: ptr<void>, layout_4552ac30e4cd6adafdb91f79d02f47d201a5f42a8a9eac48846852fb2b144b7c
          ) -> layout_4552ac30e4cd6adafdb91f79d02f47d201a5f42a8a9eac48846852fb2b144b7c
          abi_b1f15b3b86823fafb3cf9a2fa1346ac47e3a12d58557dee27897330771bfc4a8 = (env: ptr<void>) -> layout_4552ac30e4cd6adafdb91f79d02f47d201a5f42a8a9eac48846852fb2b144b7c
      }
      wrappers {
          wrapper_0273521584a9ce87a0a4ba79c5ca59328ee9fe78461a86818be9855203157898 : abi_7c760fc1f2271d8c4d152022bd395cc763de612bf259a215ab5535b4fbdda94e env layout_003c2464d9d5d6662bea5f2be01240276f9592227cf17c65bb3c0dd9e3b2bbbe = dispose () drop-captures-and-free
          wrapper_75931fb2176477a9320813d18e3c01b37df640e64bc0eb7ff4ba9c6ae63ccdf0 : abi_7c760fc1f2271d8c4d152022bd395cc763de612bf259a215ab5535b4fbdda94e env layout_003c2464d9d5d6662bea5f2be01240276f9592227cf17c65bb3c0dd9e3b2bbbe = dispose () drop-captures-and-free
          wrapper_b6c7a4ace683eae8fb6212eaecefda6dcb4326c874c435263e21f5f9f039b980 : abi_8d794c620220901c416615558cd30ae0cd5e1b4bab972b44aaccd41a52cc6b9d env layout_003c2464d9d5d6662bea5f2be01240276f9592227cf17c65bb3c0dd9e3b2bbbe = invoke code_bc043ba765e648253a1ce4ba0dd3d3195b56350ebb1f04ce51af120790ac993b transfer-captures-and-free
      }
      callables {
          callable_0bbf4cdbc1e6667470e5afd312ec552d0e77a01787cd47922d4c36db573db3c3 : layout_475c0aaa32bb52336e69111197398a8246ed8e9442ff0c62e48a849a31da9fba env layout_003c2464d9d5d6662bea5f2be01240276f9592227cf17c65bb3c0dd9e3b2bbbe {
              dispose wrapper_0273521584a9ce87a0a4ba79c5ca59328ee9fe78461a86818be9855203157898
          }
          callable_b2d5772f6fad5c65cf51578ad1acfa1d23fafe3b97ab3491315de2c08715cc16 : layout_475c0aaa32bb52336e69111197398a8246ed8e9442ff0c62e48a849a31da9fba env layout_003c2464d9d5d6662bea5f2be01240276f9592227cf17c65bb3c0dd9e3b2bbbe {
              dispose wrapper_75931fb2176477a9320813d18e3c01b37df640e64bc0eb7ff4ba9c6ae63ccdf0
          }
      }
      fn code_bc043ba765e648253a1ce4ba0dd3d3195b56350ebb1f04ce51af120790ac993b(
          unit/definition/id/p46: layout_4552ac30e4cd6adafdb91f79d02f47d201a5f42a8a9eac48846852fb2b144b7c
      ) : abi_8d794c620220901c416615558cd30ae0cd5e1b4bab972b44aaccd41a52cc6b9d env layout_003c2464d9d5d6662bea5f2be01240276f9592227cf17c65bb3c0dd9e3b2bbbe source "spec_1db05b3c2ac7c9ebfe81c6721aa4460d8cbe3166bd22e1d6414ed862dd298821" "unit/definition/id/n0/function" {
          unit/definition/id/v0: layout_4552ac30e4cd6adafdb91f79d02f47d201a5f42a8a9eac48846852fb2b144b7c = move unit/definition/id/p46 @ "unit/definition/id/n2"
          return unit/definition/id/v0 : layout_4552ac30e4cd6adafdb91f79d02f47d201a5f42a8a9eac48846852fb2b144b7c
          cleanup {drop unit/definition/id/p46}
      }
      fn entry_5bf7a2ea51a6b74b0ba577a69d3b40d3a4bc7991f4189ee6013842203377e6a8() : abi_b1f15b3b86823fafb3cf9a2fa1346ac47e3a12d58557dee27897330771bfc4a8 env layout_4103a7c6a53602db96be07ff31c05be3af17c391a09fccd35bd2230152d47ddf source "spec_34204aa451b2e98bb24260bf10b031fa3840158fbb26e9a5c17b11984168799c" {
          unit/expression/0/v0: layout_475c0aaa32bb52336e69111197398a8246ed8e9442ff0c62e48a849a31da9fba = make-callable callable_0bbf4cdbc1e6667470e5afd312ec552d0e77a01787cd47922d4c36db573db3c3 {} @ "unit/expression/0/n2"
          unit/expression/0/v1: layout_4552ac30e4cd6adafdb91f79d02f47d201a5f42a8a9eac48846852fb2b144b7c = 1 @ "unit/expression/0/n1"
          unit/expression/0/v2: layout_4552ac30e4cd6adafdb91f79d02f47d201a5f42a8a9eac48846852fb2b144b7c = unit/expression/0/v0(unit/expression/0/v1) via wrapper_b6c7a4ace683eae8fb6212eaecefda6dcb4326c874c435263e21f5f9f039b980 : abi_8d794c620220901c416615558cd30ae0cd5e1b4bab972b44aaccd41a52cc6b9d @ "unit/expression/0/n0"
          return unit/expression/0/v2 : layout_4552ac30e4cd6adafdb91f79d02f47d201a5f42a8a9eac48846852fb2b144b7c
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
          L0 = record environment
          L1 = unit
          L2 = i64
          L3 = record callable {
              environment: ptr<void>
              dispose: code<abi1>
          }
      }
      abis {
          abi0 = (env: ptr<void>, L2, L2) -> L2
          abi1 = (env: ptr<void>) -> L1
          abi2 = (env: ptr<void>, L2) -> L2
          abi3 = (env: ptr<void>) -> L2
      }
      wrappers {
          wrap0 : abi0 env L0 = native "native/-" no-environment
          wrap1 : abi1 env L0 = dispose () drop-captures-and-free
          wrap2 : abi1 env L0 = dispose () drop-captures-and-free
          wrap3 : abi1 env L0 = dispose () drop-captures-and-free
          wrap4 : abi2 env L0 = invoke count0 transfer-captures-and-free
          wrap5 : abi1 env L0 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L3 env L0 {dispose wrap5}
          callable1 : L3 env L0 {dispose wrap1}
          callable2 : L3 env L0 {dispose wrap3}
          callable3 : L3 env L0 {dispose wrap2}
      }
      fn count0($n: L2) : abi2 env L0 {
          %0: L2 = scalar-read $n
          %1: L2 = match %0 {
              0 -> {
                  %2: L2 = 0
                  return %2 : L2
                  cleanup {drop $n}
              }
              _ -> {
                  %3: L3 = make-callable callable3 {}
                  %4: L2 = move $n
                  %5: L2 = 1
                  %6: L2 = native/-(%4, %5) via wrap0 : abi0
                  %7: L2 = %3(%6) via wrap4 : abi2
                  return %7 : L2
              }
          }
          return %1 : L2
          cleanup {drop $n}
      }
      fn entry0() : abi3 env L1 {
          %0: L3 = make-callable callable3 {}
          %1: L2 = 3
          %2: L2 = %0(%1) via wrap4 : abi2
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
          layouts (L1, L2, L0)
          abis (abi0)
          code (entry0)
      }
      layouts {
          L0 = i64
          L1 = record {
              item0: L0
              item1: L0
          }
          L2 = unit
      }
      abis {abi0 = (env: ptr<void>) -> L1}
      wrappers {}
      callables {}
      fn entry0() : abi0 env L2 {
          %0: L0 = 1
          %1: L1 = scope {
              bind $x = %0
              %2: L0 = 2
              %3: L1 = scope {
                  bind $x_1 = %2
                  %4: L0 = 3
                  %5: L1 = scope {
                      bind $x_2 = %4
                      %6: L0 = move $x_2
                      %7: L0 = move $x_1
                      %8: L1 = (%6, %7)
                      return %8 : L1
                      cleanup {drop $x_2}
                  }
                  return %5 : L1
                  cleanup {drop $x_1}
              }
              return %3 : L1
              cleanup {drop $x}
          }
          return %1 : L1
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
