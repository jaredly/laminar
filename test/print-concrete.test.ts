import { expect, it } from 'bun:test';
import { stringify } from '../parser-generator/lexer.ts';
import { lconcrete, printConcreteProgram } from '../src/print-concrete.ts';
import { compileConcreteProgram } from '../src/lower-concrete.ts';
import { wasm32Emscripten } from '../src/backend/target.ts';
import { typedProgram } from './backend/typed-program.ts';
import type { ConcreteBlock, ConcreteInstruction } from '../src/concrete-ir.ts';
const compile = (text: string) => {
    const p = typedProgram(text);
    return compileConcreteProgram(p, wasm32Emscripten('test'), [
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
    const p = compile('fn id(x) x\n(id(1), id(true))');
    const text = stringify(lconcrete(p));
    expect(printConcreteProgram(p)).toBe(text);
    expect(text).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "wasm32-unknown-emscripten" 32bit little c11 emscripten-node
      toolchain emscripten "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L2, L3, L1, L4, L5)
          abis (abi0, abi1, abi2, abi3)
          code (id0, id1, entry0)
      }
      layouts {
          L0 = f64
          L1 = bool
          L2 = record {
              item0: L0
              item1: L1
          }
          L3 = unit
          L4 = record environment
          L5 = record callable {
              environment: ptr<void>
              dispose: code<abi2>
          }
      }
      abis {
          abi0 = (env: ptr<void>, L1) -> L1
          abi1 = (env: ptr<void>) -> L2
          abi2 = (env: ptr<void>) -> L3
          abi3 = (env: ptr<void>, L0) -> L0
      }
      wrappers {
          wrap0 : abi2 env L4 = dispose () drop-captures-and-free
          wrap1 : abi2 env L4 = dispose () drop-captures-and-free
          wrap2 : abi0 env L4 = invoke id1 transfer-captures-and-free
          wrap3 : abi2 env L4 = dispose () drop-captures-and-free
          wrap4 : abi2 env L4 = dispose () drop-captures-and-free
          wrap5 : abi3 env L4 = invoke id0 transfer-captures-and-free
      }
      callables {
          callable0 : L5 env L4 {dispose wrap4}
          callable1 : L5 env L4 {dispose wrap1}
          callable2 : L5 env L4 {dispose wrap3}
          callable3 : L5 env L4 {dispose wrap0}
      }
      fn id0($x: L0) : abi3 env L4 {
          %0: L0 = move $x
          return %0 : L0
          cleanup {drop $x}
      }
      fn id1($x: L1) : abi0 env L4 {
          %0: L1 = move $x
          return %0 : L1
          cleanup {drop $x}
      }
      fn entry0() : abi1 env L3 {
          %0: L5 = make-callable callable1 {}
          %1: L0 = 1
          %2: L0 = %0(%1) via wrap5 : abi3
          %3: L5 = make-callable callable3 {}
          %4: L1 = true
          %5: L1 = %3(%4) via wrap2 : abi0
          %6: L2 = (%2, %5)
          return %6 : L2
      }"
    `);
});
it('prints nested lens topology, loans, and deferred restoration cleanup', () => {
    const p = compile(
        'fn first(~(x, y)) ~x\n{let pair = ((1, 2), 3)\n first(~pair) := true\n pair}',
    );
    const text = printConcreteProgram(p);
    expect(text).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "wasm32-unknown-emscripten" 32bit little c11 emscripten-node
      toolchain emscripten "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L2, L3, L4, L5, L6, L7, L8, L9, L10, L11)
          abis (abi0, abi1, abi2, abi3, abi4, abi5)
          code (first0, entry0)
      }
      layouts {
          L0 = f64
          L1 = record thin {
              read: ptr<L0>
              restore: code<abi0>
              context: ptr<void>
          }
          L2 = unit
          L3 = record {
              item0: L0
              item1: L0
          }
          L4 = record thin {
              read: ptr<L3>
              replacement: ptr<L5>
              restore: code<abi5>
              context: ptr<void>
          }
          L5 = bool
          L6 = record environment
          L7 = record {
              item0: L3
              item1: L0
          }
          L8 = record scattered {
              item0: L4
              item1: L1
              restore: code<abi2>
              context: ptr<void>
          }
          L9 = record callable {
              environment: ptr<void>
              dispose: code<abi3>
          }
          L10 = record thin {
              read: ptr<L7>
              replacement: ptr<L11>
              restore: code<abi2>
              context: ptr<void>
          }
          L11 = record {
              item0: L5
              item1: L0
          }
      }
      abis {
          abi0 = (env: ptr<void>, L0) -> L2
          abi1 = (env: ptr<void>, L8) -> L4
          abi2 = (env: ptr<void>, L11) -> L2
          abi3 = (env: ptr<void>) -> L2
          abi4 = (env: ptr<void>) -> L11
          abi5 = (env: ptr<void>, L5) -> L2
      }
      wrappers {
          wrap0 : abi1 env L6 = invoke first0 transfer-captures-and-free
          wrap1 : abi3 env L6 = dispose () drop-captures-and-free
          wrap2 : abi3 env L6 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L9 env L6 {dispose wrap1}
          callable1 : L9 env L6 {dispose wrap2}
      }
      fn first0(lens $p0 ($p0.0, $p0.1): L8) : abi1 env L6 {
          %0: L4 = acquire $p0.0
          return %0 : L4
          cleanup after-restore {restored $p0 : (Bool, Float)}
      }
      fn entry0() : abi4 env L2 {
          %0: L0 = 1
          %1: L0 = 2
          %2: L3 = (%0, %1)
          %3: L0 = 3
          %4: L7 = (%2, %3)
          %5: L11 = scope {
              bind $pair = %4
              %6: L10 = acquire $pair
              %7: L9 = make-callable callable0 {}
              %8: L4 = %7(%6) via wrap0 : abi1
              %9: L5 = true
              %10: L3 = swap(%8, %9)
              %11: L11 = scope {
                  bind _ = %10
                  %12: L11 = move $pair
                  return %12 : L11
              }
              return %11 : L11
              cleanup {drop $pair}
          }
          return %5 : L11
      }"
    `);
    const alias = printConcreteProgram(compile('{let x = 1\n {let y = ~x\n y := 2}\n x}'));
    expect(alias).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "wasm32-unknown-emscripten" 32bit little c11 emscripten-node
      toolchain emscripten "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L2)
          abis (abi0, abi1)
          code (entry0)
      }
      layouts {
          L0 = f64
          L1 = record thin {
              read: ptr<L0>
              restore: code<abi1>
              context: ptr<void>
          }
          L2 = unit
      }
      abis {
          abi0 = (env: ptr<void>) -> L0
          abi1 = (env: ptr<void>, L0) -> L2
      }
      wrappers {}
      callables {}
      fn entry0() : abi0 env L2 {
          %0: L0 = 1
          %1: L0 = scope {
              bind $x = %0
              %2: L1 = acquire $x
              %3: L0 = scope {
                  borrow loan0 = %2
                  %4: L1 = acquire $x@loan0
                  %5: L0 = 2
                  %6: L0 = swap(%4, %5)
                  return %6 : L0
                  cleanup {release loan0}
              }
              %7: L0 = scope {
                  bind _ = %3
                  %8: L0 = move $x
                  return %8 : L0
              }
              return %7 : L0
              cleanup {drop $x}
          }
          return %1 : L0
      }"
    `);
});
it('prints captures and disposer contracts for affine closures', () => {
    const text = printConcreteProgram(compile('{let x = 1\n let f = fn (()) x\n f(())}'));
    expect(text).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "wasm32-unknown-emscripten" 32bit little c11 emscripten-node
      toolchain emscripten "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L2, L3, L4)
          abis (abi0, abi1, abi2)
          code (lambda0, entry0)
      }
      layouts {
          L0 = f64
          L1 = unit
          L2 = record environment {capture0: L0}
          L3 = record environment
          L4 = record callable {
              environment: ptr<void>
              dispose: code<abi2>
          }
      }
      abis {
          abi0 = (env: ptr<void>, L1) -> L0
          abi1 = (env: ptr<void>) -> L0
          abi2 = (env: ptr<void>) -> L1
      }
      wrappers {
          wrap0 : abi2 env L3 = dispose () drop-captures-and-free
          wrap1 : abi0 env L2 = invoke lambda0 transfer-captures-and-free
          wrap2 : abi2 env L2 = dispose (L0) drop-captures-and-free
      }
      callables {
          callable0 : L4 env L3 {dispose wrap0}
          callable1 : L4 env L2 {dispose wrap2}
      }
      fn lambda0((): L1) : abi0 env L2 captures (capture0 $x: L0) {
          %0: L0 = move $x
          return %0 : L0
          cleanup {drop $x}
      }
      fn entry0() : abi1 env L1 {
          %0: L0 = 1
          %1: L0 = scope {
              bind $x = %0
              %2: L0 = move $x
              %3: L4 = make-callable callable1 {capture0 <- %2}
              %4: L0 = scope {
                  bind $f = %3
                  %5: L4 = move $f
                  %6: L1 = ()
                  %7: L0 = %5(%6) via wrap1 : abi0
                  return %7 : L0
                  cleanup {drop $f}
              }
              return %4 : L0
              cleanup {drop $x}
          }
          return %1 : L0
      }"
    `);
});
it('prints all concrete instructions: scalar', () => {
    const p = compile('{let x = 1\n x + 2}'),
        before = JSON.stringify(p);
    expect(printConcreteProgram(p)).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "wasm32-unknown-emscripten" 32bit little c11 emscripten-node
      toolchain emscripten "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L2, L3)
          abis (abi0, abi1, abi2)
          code (entry0)
      }
      layouts {
          L0 = f64
          L1 = unit
          L2 = record environment
          L3 = record callable {
              environment: ptr<void>
              dispose: code<abi2>
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L0
          abi1 = (env: ptr<void>, L0, L0) -> L0
          abi2 = (env: ptr<void>) -> L1
      }
      wrappers {
          wrap0 : abi2 env L2 = dispose () drop-captures-and-free
          wrap1 : abi2 env L2 = dispose () drop-captures-and-free
          wrap2 : abi1 env L2 = native "native/+" no-environment
      }
      callables {
          callable0 : L3 env L2 {dispose wrap0}
          callable1 : L3 env L2 {dispose wrap1}
      }
      fn entry0() : abi0 env L1 {
          %0: L0 = 1
          %1: L0 = scope {
              bind $x = %0
              %2: L3 = make-callable callable1 {}
              %3: L0 = move $x
              %4: L0 = 2
              %5: L0 = %2(%3, %4) via wrap2 : abi1
              return %5 : L0
              cleanup {drop $x}
          }
          return %1 : L0
      }"
    `);
    expect(JSON.stringify(p)).toBe(before);
});
it('prints all concrete instructions: tuple', () => {
    const p = compile('(1, true, ())'),
        before = JSON.stringify(p);
    expect(printConcreteProgram(p)).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "wasm32-unknown-emscripten" 32bit little c11 emscripten-node
      toolchain emscripten "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L2, L3)
          abis (abi0)
          code (entry0)
      }
      layouts {
          L0 = f64
          L1 = unit
          L2 = bool
          L3 = record {
              item0: L0
              item1: L2
              item2: L1
          }
      }
      abis {abi0 = (env: ptr<void>) -> L3}
      wrappers {}
      callables {}
      fn entry0() : abi0 env L1 {
          %0: L0 = 1
          %1: L2 = true
          %2: L1 = ()
          %3: L3 = (%0, %1, %2)
          return %3 : L3
      }"
    `);
    expect(JSON.stringify(p)).toBe(before);
});
it('prints all concrete instructions: generic-calls', () => {
    const p = compile('fn id(x) x\n(id(1), id(true))'),
        before = JSON.stringify(p);
    expect(printConcreteProgram(p)).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "wasm32-unknown-emscripten" 32bit little c11 emscripten-node
      toolchain emscripten "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L2, L3, L1, L4, L5)
          abis (abi0, abi1, abi2, abi3)
          code (id0, id1, entry0)
      }
      layouts {
          L0 = f64
          L1 = bool
          L2 = record {
              item0: L0
              item1: L1
          }
          L3 = unit
          L4 = record environment
          L5 = record callable {
              environment: ptr<void>
              dispose: code<abi2>
          }
      }
      abis {
          abi0 = (env: ptr<void>, L1) -> L1
          abi1 = (env: ptr<void>) -> L2
          abi2 = (env: ptr<void>) -> L3
          abi3 = (env: ptr<void>, L0) -> L0
      }
      wrappers {
          wrap0 : abi2 env L4 = dispose () drop-captures-and-free
          wrap1 : abi2 env L4 = dispose () drop-captures-and-free
          wrap2 : abi0 env L4 = invoke id1 transfer-captures-and-free
          wrap3 : abi2 env L4 = dispose () drop-captures-and-free
          wrap4 : abi2 env L4 = dispose () drop-captures-and-free
          wrap5 : abi3 env L4 = invoke id0 transfer-captures-and-free
      }
      callables {
          callable0 : L5 env L4 {dispose wrap4}
          callable1 : L5 env L4 {dispose wrap1}
          callable2 : L5 env L4 {dispose wrap3}
          callable3 : L5 env L4 {dispose wrap0}
      }
      fn id0($x: L0) : abi3 env L4 {
          %0: L0 = move $x
          return %0 : L0
          cleanup {drop $x}
      }
      fn id1($x: L1) : abi0 env L4 {
          %0: L1 = move $x
          return %0 : L1
          cleanup {drop $x}
      }
      fn entry0() : abi1 env L3 {
          %0: L5 = make-callable callable1 {}
          %1: L0 = 1
          %2: L0 = %0(%1) via wrap5 : abi3
          %3: L5 = make-callable callable3 {}
          %4: L1 = true
          %5: L1 = %3(%4) via wrap2 : abi0
          %6: L2 = (%2, %5)
          return %6 : L2
      }"
    `);
    expect(JSON.stringify(p)).toBe(before);
});
it('prints all concrete instructions: annotated-generic', () => {
    const p = compile('id :: (a) => a\nfn id(x) x\nid(2)'),
        before = JSON.stringify(p);
    expect(printConcreteProgram(p)).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "wasm32-unknown-emscripten" 32bit little c11 emscripten-node
      toolchain emscripten "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L2, L3)
          abis (abi0, abi1, abi2)
          code (id0, entry0)
      }
      layouts {
          L0 = f64
          L1 = unit
          L2 = record environment
          L3 = record callable {
              environment: ptr<void>
              dispose: code<abi1>
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L0
          abi1 = (env: ptr<void>) -> L1
          abi2 = (env: ptr<void>, L0) -> L0
      }
      wrappers {
          wrap0 : abi2 env L2 = invoke id0 transfer-captures-and-free
          wrap1 : abi1 env L2 = dispose () drop-captures-and-free
          wrap2 : abi1 env L2 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L3 env L2 {dispose wrap2}
          callable1 : L3 env L2 {dispose wrap1}
      }
      fn id0($x: L0) : abi2 env L2 {
          %0: L0 = move $x
          return %0 : L0
          cleanup {drop $x}
      }
      fn entry0() : abi0 env L1 {
          %0: L3 = make-callable callable1 {}
          %1: L0 = 2
          %2: L0 = %0(%1) via wrap0 : abi2
          return %2 : L0
      }"
    `);
    expect(JSON.stringify(p)).toBe(before);
});
it('prints all concrete instructions: narrow-contract', () => {
    const p = compile('id :: (Float) => Float\nfn id(x) x\nid(2)'),
        before = JSON.stringify(p);
    expect(printConcreteProgram(p)).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "wasm32-unknown-emscripten" 32bit little c11 emscripten-node
      toolchain emscripten "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L2, L3)
          abis (abi0, abi1, abi2)
          code (id0, entry0)
      }
      layouts {
          L0 = f64
          L1 = unit
          L2 = record environment
          L3 = record callable {
              environment: ptr<void>
              dispose: code<abi1>
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L0
          abi1 = (env: ptr<void>) -> L1
          abi2 = (env: ptr<void>, L0) -> L0
      }
      wrappers {
          wrap0 : abi1 env L2 = dispose () drop-captures-and-free
          wrap1 : abi2 env L2 = invoke id0 transfer-captures-and-free
          wrap2 : abi1 env L2 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L3 env L2 {dispose wrap2}
          callable1 : L3 env L2 {dispose wrap0}
      }
      fn id0($x: L0) : abi2 env L2 {
          %0: L0 = move $x
          return %0 : L0
          cleanup {drop $x}
      }
      fn entry0() : abi0 env L1 {
          %0: L3 = make-callable callable1 {}
          %1: L0 = 2
          %2: L0 = %0(%1) via wrap1 : abi2
          return %2 : L0
      }"
    `);
    expect(JSON.stringify(p)).toBe(before);
});
it('prints all concrete instructions: thin-update', () => {
    const p = compile('fn inc(~x) {x := x + 1}\n{let x = 1\n inc(~x)\n x}'),
        before = JSON.stringify(p);
    expect(printConcreteProgram(p)).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "wasm32-unknown-emscripten" 32bit little c11 emscripten-node
      toolchain emscripten "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L2, L3, L4, L5)
          abis (abi0, abi1, abi2, abi3, abi4)
          code (inc0, entry0)
      }
      layouts {
          L0 = f64
          L1 = record thin {
              read: ptr<L0>
              restore: code<abi3>
              context: ptr<void>
          }
          L2 = record thin {
              read: ptr<L3>
              replacement: ptr<L0>
              restore: code<abi3>
              context: ptr<void>
          }
          L3 = unit
          L4 = record environment
          L5 = record callable {
              environment: ptr<void>
              dispose: code<abi4>
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L0
          abi1 = (env: ptr<void>, L1) -> L3
          abi2 = (env: ptr<void>, L0, L0) -> L0
          abi3 = (env: ptr<void>, L0) -> L3
          abi4 = (env: ptr<void>) -> L3
      }
      wrappers {
          wrap0 : abi2 env L4 = native "native/+" no-environment
          wrap1 : abi1 env L4 = invoke inc0 transfer-captures-and-free
          wrap2 : abi4 env L4 = dispose () drop-captures-and-free
          wrap3 : abi4 env L4 = dispose () drop-captures-and-free
          wrap4 : abi4 env L4 = dispose () drop-captures-and-free
          wrap5 : abi4 env L4 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L5 env L4 {dispose wrap2}
          callable1 : L5 env L4 {dispose wrap4}
          callable2 : L5 env L4 {dispose wrap5}
          callable3 : L5 env L4 {dispose wrap3}
      }
      fn inc0(lens $p0 $p0: L1) : abi1 env L4 {
          %0: L2 = acquire $p0
          %1: L5 = make-callable callable2 {}
          %2: L0 = move $p0
          %3: L0 = 1
          %4: L0 = %1(%2, %3) via wrap0 : abi2
          %5: L3 = swap(%0, %4)
          return %5 : L3
          cleanup {restored $p0 : Float}
      }
      fn entry0() : abi0 env L3 {
          %0: L0 = 1
          %1: L0 = scope {
              bind $x = %0
              %2: L1 = acquire $x
              %3: L5 = make-callable callable3 {}
              %4: L3 = %3(%2) via wrap1 : abi1
              %5: L0 = scope {
                  bind _ = %4
                  %6: L0 = move $x
                  return %6 : L0
              }
              return %5 : L0
              cleanup {drop $x}
          }
          return %1 : L0
      }"
    `);
    expect(JSON.stringify(p)).toBe(before);
});
it('prints all concrete instructions: scattered-update', () => {
    const p = compile(
            'fn inc(~(x, y)) {x := x + 1}\n{let a = 1\n let b = 2\n inc(~(a, b))\n (a, b)}',
        ),
        before = JSON.stringify(p);
    expect(printConcreteProgram(p)).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "wasm32-unknown-emscripten" 32bit little c11 emscripten-node
      toolchain emscripten "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L2, L3, L4, L5, L6, L7)
          abis (abi0, abi1, abi2, abi3, abi4, abi5)
          code (inc0, entry0)
      }
      layouts {
          L0 = f64
          L1 = record thin {
              read: ptr<L0>
              restore: code<abi3>
              context: ptr<void>
          }
          L2 = record thin {
              read: ptr<L3>
              replacement: ptr<L0>
              restore: code<abi3>
              context: ptr<void>
          }
          L3 = unit
          L4 = record scattered {
              item0: L1
              item1: L1
              restore: code<abi1>
              context: ptr<void>
          }
          L5 = record {
              item0: L0
              item1: L0
          }
          L6 = record environment
          L7 = record callable {
              environment: ptr<void>
              dispose: code<abi4>
          }
      }
      abis {
          abi0 = (env: ptr<void>, L4) -> L3
          abi1 = (env: ptr<void>, L5) -> L3
          abi2 = (env: ptr<void>, L0, L0) -> L0
          abi3 = (env: ptr<void>, L0) -> L3
          abi4 = (env: ptr<void>) -> L3
          abi5 = (env: ptr<void>) -> L5
      }
      wrappers {
          wrap0 : abi0 env L6 = invoke inc0 transfer-captures-and-free
          wrap1 : abi4 env L6 = dispose () drop-captures-and-free
          wrap2 : abi4 env L6 = dispose () drop-captures-and-free
          wrap3 : abi2 env L6 = native "native/+" no-environment
          wrap4 : abi4 env L6 = dispose () drop-captures-and-free
          wrap5 : abi4 env L6 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L7 env L6 {dispose wrap5}
          callable1 : L7 env L6 {dispose wrap1}
          callable2 : L7 env L6 {dispose wrap4}
          callable3 : L7 env L6 {dispose wrap2}
      }
      fn inc0(lens $p0 ($p0.0, $p0.1): L4) : abi0 env L6 {
          %0: L2 = acquire $p0.0
          %1: L7 = make-callable callable2 {}
          %2: L0 = move $p0.0
          %3: L0 = 1
          %4: L0 = %1(%2, %3) via wrap3 : abi2
          %5: L3 = swap(%0, %4)
          return %5 : L3
          cleanup {restored $p0 : (Float, Float)}
      }
      fn entry0() : abi5 env L3 {
          %0: L0 = 1
          %1: L5 = scope {
              bind $a = %0
              %2: L0 = 2
              %3: L5 = scope {
                  bind $b = %2
                  %4: L1 = acquire $a
                  %5: L1 = acquire $b
                  %6: L4 = lens-tuple(%4, %5)
                  %7: L7 = make-callable callable0 {}
                  %8: L3 = %7(%6) via wrap0 : abi0
                  %9: L5 = scope {
                      bind _ = %8
                      %10: L0 = move $a
                      %11: L0 = move $b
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
    const p = compile('fn inc(~(x, y)) {x := x + 1}\n{let x = (1, 2)\n inc(~x)\n x}'),
        before = JSON.stringify(p);
    expect(printConcreteProgram(p)).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "wasm32-unknown-emscripten" 32bit little c11 emscripten-node
      toolchain emscripten "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L2, L3, L4, L5, L6, L7, L8)
          abis (abi0, abi1, abi2, abi3, abi4, abi5)
          code (inc0, entry0)
      }
      layouts {
          L0 = f64
          L1 = record thin {
              read: ptr<L0>
              restore: code<abi3>
              context: ptr<void>
          }
          L2 = record thin {
              read: ptr<L3>
              replacement: ptr<L0>
              restore: code<abi3>
              context: ptr<void>
          }
          L3 = unit
          L4 = record scattered {
              item0: L1
              item1: L1
              restore: code<abi1>
              context: ptr<void>
          }
          L5 = record {
              item0: L0
              item1: L0
          }
          L6 = record environment
          L7 = record callable {
              environment: ptr<void>
              dispose: code<abi4>
          }
          L8 = record thin {
              read: ptr<L5>
              restore: code<abi1>
              context: ptr<void>
          }
      }
      abis {
          abi0 = (env: ptr<void>, L4) -> L3
          abi1 = (env: ptr<void>, L5) -> L3
          abi2 = (env: ptr<void>, L0, L0) -> L0
          abi3 = (env: ptr<void>, L0) -> L3
          abi4 = (env: ptr<void>) -> L3
          abi5 = (env: ptr<void>) -> L5
      }
      wrappers {
          wrap0 : abi0 env L6 = invoke inc0 transfer-captures-and-free
          wrap1 : abi4 env L6 = dispose () drop-captures-and-free
          wrap2 : abi4 env L6 = dispose () drop-captures-and-free
          wrap3 : abi2 env L6 = native "native/+" no-environment
          wrap4 : abi4 env L6 = dispose () drop-captures-and-free
          wrap5 : abi4 env L6 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L7 env L6 {dispose wrap5}
          callable1 : L7 env L6 {dispose wrap1}
          callable2 : L7 env L6 {dispose wrap4}
          callable3 : L7 env L6 {dispose wrap2}
      }
      fn inc0(lens $p0 ($p0.0, $p0.1): L4) : abi0 env L6 {
          %0: L2 = acquire $p0.0
          %1: L7 = make-callable callable2 {}
          %2: L0 = move $p0.0
          %3: L0 = 1
          %4: L0 = %1(%2, %3) via wrap3 : abi2
          %5: L3 = swap(%0, %4)
          return %5 : L3
          cleanup {restored $p0 : (Float, Float)}
      }
      fn entry0() : abi5 env L3 {
          %0: L0 = 1
          %1: L0 = 2
          %2: L5 = (%0, %1)
          %3: L5 = scope {
              bind $x = %2
              %4: L8 = acquire $x
              %5: L7 = make-callable callable0 {}
              %6: L3 = %5(%4) via wrap0 : abi0
              %7: L5 = scope {
                  bind _ = %6
                  %8: L5 = move $x
                  return %8 : L5
              }
              return %7 : L5
              cleanup {drop $x}
          }
          return %3 : L5
      }"
    `);
    expect(JSON.stringify(p)).toBe(before);
});
it('prints all concrete instructions: branch', () => {
    const p = compile('{let x = 1\n match true {true -> x; false -> 2}}'),
        before = JSON.stringify(p);
    expect(printConcreteProgram(p)).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "wasm32-unknown-emscripten" 32bit little c11 emscripten-node
      toolchain emscripten "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L2)
          abis (abi0)
          code (entry0)
      }
      layouts {
          L0 = f64
          L1 = unit
          L2 = bool
      }
      abis {abi0 = (env: ptr<void>) -> L0}
      wrappers {}
      callables {}
      fn entry0() : abi0 env L1 {
          %0: L0 = 1
          %1: L0 = scope {
              bind $x = %0
              %2: L2 = true
              %3: L0 = match %2 {
                  true -> {
                      %4: L0 = move $x
                      return %4 : L0
                  }
                  false -> {
                      %5: L0 = 2
                      return %5 : L0
                      cleanup {drop $x}
                  }
              }
              return %3 : L0
              cleanup {drop $x}
          }
          return %1 : L0
      }"
    `);
    expect(JSON.stringify(p)).toBe(before);
});
it('prints all concrete instructions: recursion', () => {
    const p = compile('fn count(n) (match dup(~n) {0 -> 0; _ -> count(n - 1)})\ncount(3)'),
        before = JSON.stringify(p);
    expect(printConcreteProgram(p)).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "wasm32-unknown-emscripten" 32bit little c11 emscripten-node
      toolchain emscripten "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L2, L3, L4)
          abis (abi0, abi1, abi2, abi3, abi4, abi5)
          code (count0, entry0)
      }
      layouts {
          L0 = f64
          L1 = record thin {
              read: ptr<L0>
              restore: code<abi3>
              context: ptr<void>
          }
          L2 = unit
          L3 = record environment
          L4 = record callable {
              environment: ptr<void>
              dispose: code<abi4>
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L0
          abi1 = (env: ptr<void>, L1) -> L0
          abi2 = (env: ptr<void>, L0, L0) -> L0
          abi3 = (env: ptr<void>, L0) -> L2
          abi4 = (env: ptr<void>) -> L2
          abi5 = (env: ptr<void>, L0) -> L0
      }
      wrappers {
          wrap0 : abi4 env L3 = dispose () drop-captures-and-free
          wrap1 : abi2 env L3 = native "native/-" no-environment
          wrap2 : abi4 env L3 = dispose () drop-captures-and-free
          wrap3 : abi4 env L3 = dispose () drop-captures-and-free
          wrap4 : abi4 env L3 = dispose () drop-captures-and-free
          wrap5 : abi5 env L3 = invoke count0 transfer-captures-and-free
          wrap6 : abi4 env L3 = dispose () drop-captures-and-free
          wrap7 : abi1 env L3 = native "native/dup" no-environment
          wrap8 : abi4 env L3 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L4 env L3 {dispose wrap8}
          callable1 : L4 env L3 {dispose wrap0}
          callable2 : L4 env L3 {dispose wrap3}
          callable3 : L4 env L3 {dispose wrap2}
          callable4 : L4 env L3 {dispose wrap4}
          callable5 : L4 env L3 {dispose wrap6}
      }
      fn count0($n: L0) : abi5 env L3 {
          %0: L1 = acquire $n
          %1: L4 = make-callable callable5 {}
          %2: L0 = %1(%0) via wrap7 : abi1
          %3: L0 = match %2 {
              0 -> {
                  %4: L0 = 0
                  return %4 : L0
                  cleanup {drop $n}
              }
              _ -> {
                  %5: L4 = make-callable callable3 {}
                  %6: L4 = make-callable callable2 {}
                  %7: L0 = move $n
                  %8: L0 = 1
                  %9: L0 = %6(%7, %8) via wrap1 : abi2
                  %10: L0 = %5(%9) via wrap5 : abi5
                  return %10 : L0
              }
          }
          return %3 : L0
          cleanup {drop $n}
      }
      fn entry0() : abi0 env L2 {
          %0: L4 = make-callable callable3 {}
          %1: L0 = 3
          %2: L0 = %0(%1) via wrap5 : abi5
          return %2 : L0
      }"
    `);
    expect(JSON.stringify(p)).toBe(before);
});
it('prints all concrete instructions: type-changing-slot', () => {
    const p = compile('{let x = 1\n x := true\n x}'),
        before = JSON.stringify(p);
    expect(printConcreteProgram(p)).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "wasm32-unknown-emscripten" 32bit little c11 emscripten-node
      toolchain emscripten "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L2, L3)
          abis (abi0, abi1)
          code (entry0)
      }
      layouts {
          L0 = f64
          L1 = unit
          L2 = bool
          L3 = record thin {
              read: ptr<L0>
              replacement: ptr<L2>
              restore: code<abi1>
              context: ptr<void>
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L2
          abi1 = (env: ptr<void>, L2) -> L1
      }
      wrappers {}
      callables {}
      fn entry0() : abi0 env L1 {
          %0: L0 = 1
          %1: L2 = scope {
              bind $x = %0
              %2: L3 = acquire $x
              %3: L2 = true
              %4: L0 = swap(%2, %3)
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
    const p = compile('{let x = (1, 2)\n fst(~x) := true\n x}'),
        before = JSON.stringify(p);
    expect(printConcreteProgram(p)).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "wasm32-unknown-emscripten" 32bit little c11 emscripten-node
      toolchain emscripten "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L2, L3, L4, L5, L6, L7, L8)
          abis (abi0, abi1, abi2, abi3, abi4)
          code (entry0)
      }
      layouts {
          L0 = f64
          L1 = record thin {
              read: ptr<L3>
              replacement: ptr<L7>
              restore: code<abi1>
              context: ptr<void>
          }
          L2 = unit
          L3 = record {
              item0: L0
              item1: L0
          }
          L4 = bool
          L5 = record environment
          L6 = record callable {
              environment: ptr<void>
              dispose: code<abi2>
          }
          L7 = record {
              item0: L4
              item1: L0
          }
          L8 = record thin {
              read: ptr<L0>
              replacement: ptr<L4>
              restore: code<abi4>
              context: ptr<void>
          }
      }
      abis {
          abi0 = (env: ptr<void>, L1) -> L8
          abi1 = (env: ptr<void>, L7) -> L2
          abi2 = (env: ptr<void>) -> L2
          abi3 = (env: ptr<void>) -> L7
          abi4 = (env: ptr<void>, L4) -> L2
      }
      wrappers {
          wrap0 : abi2 env L5 = dispose () drop-captures-and-free
          wrap1 : abi2 env L5 = dispose () drop-captures-and-free
          wrap2 : abi0 env L5 = native "native/fst" no-environment
      }
      callables {
          callable0 : L6 env L5 {dispose wrap1}
          callable1 : L6 env L5 {dispose wrap0}
      }
      fn entry0() : abi3 env L2 {
          %0: L0 = 1
          %1: L0 = 2
          %2: L3 = (%0, %1)
          %3: L7 = scope {
              bind $x = %2
              %4: L1 = acquire $x
              %5: L6 = make-callable callable0 {}
              %6: L8 = %5(%4) via wrap2 : abi0
              %7: L4 = true
              %8: L0 = swap(%6, %7)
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
            'fn set(~(x, y)) {x := true}\n{let a = (1, 2)\n let b = 3\n set(~(a, b))\n (a, b)}',
        ),
        before = JSON.stringify(p);
    expect(printConcreteProgram(p)).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "wasm32-unknown-emscripten" 32bit little c11 emscripten-node
      toolchain emscripten "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L2, L3, L4, L5, L6, L7, L8, L9)
          abis (abi0, abi1, abi2, abi3, abi4, abi5)
          code (set0, entry0)
      }
      layouts {
          L0 = f64
          L1 = record thin {
              read: ptr<L0>
              restore: code<abi0>
              context: ptr<void>
          }
          L2 = unit
          L3 = record {
              item0: L0
              item1: L0
          }
          L4 = record thin {
              read: ptr<L3>
              replacement: ptr<L5>
              restore: code<abi5>
              context: ptr<void>
          }
          L5 = bool
          L6 = record environment
          L7 = record scattered {
              item0: L4
              item1: L1
              restore: code<abi1>
              context: ptr<void>
          }
          L8 = record callable {
              environment: ptr<void>
              dispose: code<abi2>
          }
          L9 = record {
              item0: L5
              item1: L0
          }
      }
      abis {
          abi0 = (env: ptr<void>, L0) -> L2
          abi1 = (env: ptr<void>, L9) -> L2
          abi2 = (env: ptr<void>) -> L2
          abi3 = (env: ptr<void>, L7) -> L3
          abi4 = (env: ptr<void>) -> L9
          abi5 = (env: ptr<void>, L5) -> L2
      }
      wrappers {
          wrap0 : abi2 env L6 = dispose () drop-captures-and-free
          wrap1 : abi2 env L6 = dispose () drop-captures-and-free
          wrap2 : abi3 env L6 = invoke set0 transfer-captures-and-free
      }
      callables {
          callable0 : L8 env L6 {dispose wrap1}
          callable1 : L8 env L6 {dispose wrap0}
      }
      fn set0(lens $p0 ($p0.0, $p0.1): L7) : abi3 env L6 {
          %0: L4 = acquire $p0.0
          %1: L5 = true
          %2: L3 = swap(%0, %1)
          return %2 : L3
          cleanup {restored $p0 : (Bool, Float)}
      }
      fn entry0() : abi4 env L2 {
          %0: L0 = 1
          %1: L0 = 2
          %2: L3 = (%0, %1)
          %3: L9 = scope {
              bind $a = %2
              %4: L0 = 3
              %5: L9 = scope {
                  bind $b = %4
                  %6: L4 = acquire $a
                  %7: L1 = acquire $b
                  %8: L7 = lens-tuple(%6, %7)
                  %9: L8 = make-callable callable1 {}
                  %10: L3 = %9(%8) via wrap2 : abi3
                  %11: L9 = scope {
                      bind _ = %10
                      %12: L5 = move $a
                      %13: L0 = move $b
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
    const p = compile('{let x = 1\n let f = fn (()) x\n f(())}'),
        before = JSON.stringify(p);
    expect(printConcreteProgram(p)).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "wasm32-unknown-emscripten" 32bit little c11 emscripten-node
      toolchain emscripten "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L2, L3, L4)
          abis (abi0, abi1, abi2)
          code (lambda0, entry0)
      }
      layouts {
          L0 = f64
          L1 = unit
          L2 = record environment {capture0: L0}
          L3 = record environment
          L4 = record callable {
              environment: ptr<void>
              dispose: code<abi2>
          }
      }
      abis {
          abi0 = (env: ptr<void>, L1) -> L0
          abi1 = (env: ptr<void>) -> L0
          abi2 = (env: ptr<void>) -> L1
      }
      wrappers {
          wrap0 : abi2 env L3 = dispose () drop-captures-and-free
          wrap1 : abi0 env L2 = invoke lambda0 transfer-captures-and-free
          wrap2 : abi2 env L2 = dispose (L0) drop-captures-and-free
      }
      callables {
          callable0 : L4 env L3 {dispose wrap0}
          callable1 : L4 env L2 {dispose wrap2}
      }
      fn lambda0((): L1) : abi0 env L2 captures (capture0 $x: L0) {
          %0: L0 = move $x
          return %0 : L0
          cleanup {drop $x}
      }
      fn entry0() : abi1 env L1 {
          %0: L0 = 1
          %1: L0 = scope {
              bind $x = %0
              %2: L0 = move $x
              %3: L4 = make-callable callable1 {capture0 <- %2}
              %4: L0 = scope {
                  bind $f = %3
                  %5: L4 = move $f
                  %6: L1 = ()
                  %7: L0 = %5(%6) via wrap1 : abi0
                  return %7 : L0
                  cleanup {drop $f}
              }
              return %4 : L0
              cleanup {drop $x}
          }
          return %1 : L0
      }"
    `);
    expect(JSON.stringify(p)).toBe(before);
});
it('prints all concrete instructions: capture-restore', () => {
    const p = compile(
            '{let x = 1\n let f = {let y = ~x\n let f = fn (()) y\n y := 2\n f}\n (f(()), x)}',
        ),
        before = JSON.stringify(p);
    expect(printConcreteProgram(p)).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "wasm32-unknown-emscripten" 32bit little c11 emscripten-node
      toolchain emscripten "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L2, L3, L4, L5, L6, L7)
          abis (abi0, abi1, abi2, abi3)
          code (lambda0, entry0)
      }
      layouts {
          L0 = f64
          L1 = record thin {
              read: ptr<L0>
              restore: code<abi1>
              context: ptr<void>
          }
          L2 = record thin {
              read: ptr<L3>
              replacement: ptr<L0>
              restore: code<abi1>
              context: ptr<void>
          }
          L3 = unit
          L4 = record environment {capture0: L0}
          L5 = record {
              item0: L0
              item1: L0
          }
          L6 = record environment
          L7 = record callable {
              environment: ptr<void>
              dispose: code<abi2>
              invoke0: code<abi0>
          }
      }
      abis {
          abi0 = (env: ptr<void>, L3) -> L0
          abi1 = (env: ptr<void>, L0) -> L3
          abi2 = (env: ptr<void>) -> L3
          abi3 = (env: ptr<void>) -> L5
      }
      wrappers {
          wrap0 : abi0 env L4 = invoke lambda0 transfer-captures-and-free
          wrap1 : abi2 env L6 = dispose () drop-captures-and-free
          wrap2 : abi2 env L4 = dispose (L0) drop-captures-and-free
      }
      callables {
          callable0 : L7 env L4 {
              dispose wrap2
              invoke0 = wrap0 : abi0
          }
          callable1 : L7 env L6 {
              dispose wrap1
              invoke0 : abi0
          }
      }
      fn lambda0((): L3) : abi0 env L4 captures (capture0 $y: L0) {
          %0: L0 = move $y
          return %0 : L0
          cleanup {drop $y}
      }
      fn entry0() : abi3 env L3 {
          %0: L0 = 1
          %1: L5 = scope {
              bind $x = %0
              %2: L1 = acquire $x
              %3: L7 = scope {
                  borrow loan0 = %2
                  %4: L0 = move $x@loan0
                  %5: L7 = make-callable callable0 {capture0 <- %4}
                  %6: L7 = scope {
                      bind $f = %5
                      %7: L2 = acquire $x@loan0
                      %8: L0 = 2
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
              %12: L5 = scope {
                  bind $f_1 = %3
                  %13: L7 = move $f_1
                  %14: L3 = ()
                  %15: L0 = %13.invoke0(%14) : abi0
                  %16: L0 = move $x
                  %17: L5 = (%15, %16)
                  return %17 : L5
                  cleanup {drop $f_1}
              }
              return %12 : L5
              cleanup {drop $x}
          }
          return %1 : L5
      }"
    `);
    expect(JSON.stringify(p)).toBe(before);
});
it('can show original identities and source origins for debugging', () => {
    const p = compile('fn id(x) x\nid(1)');
    const text = printConcreteProgram(p, { ids: 'full', origins: true });
    for (const code of p.code) expect(text).toContain(`fn ${code.id}(`);
    expect(text).toContain('@ "unit/expression/0/n0"');
    expect(text).toContain('"unit/definition/id/n0/function"');
    expect(text).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "wasm32-unknown-emscripten" 32bit little c11 emscripten-node
      toolchain emscripten "test" features ()
      entries (
          entry_d3c4077e77e651885af3761f4377091c7b5c21a50d3ab161d0f013d634804d4b
      )
      forward {
          layouts (
              layout_1c0d204fbc168b1a3d267206eb21826a07d758f9e09c9adad3241301bc0ab02d, layout_54e87936ddd855ff180315156315fc921450e51b98e0d46cf360ab9ec1d5d689, layout_6db1d02aec1cc65d90f5d6656a50ee58b5631a7b539f2b11b9c73b2b85457630, layout_d6f73c1cdebbfa4611cc66982a17c2177dc898a537cf0ce826a7280eb869398e
          )
          abis (
              abi_13a064344b47e8866b811dff7ebc086020f8c5e1a300ef87f6a5106e25bff10c, abi_b3b0e1262582d3fe4865774f76f20845d5fec9e992f12fabd3c1bf3fb00dd01b, abi_fe8639de83518cebb766905657858fdd8c8ef207da61e46231dc1689c43d62fa
          )
          code (
              code_5f7bd6ee14ab54fe472b3ffd2a0cc698ab1b201e3b0fc2b81d00e49d74a0dc39, entry_d3c4077e77e651885af3761f4377091c7b5c21a50d3ab161d0f013d634804d4b
          )
      }
      layouts {
          layout_1c0d204fbc168b1a3d267206eb21826a07d758f9e09c9adad3241301bc0ab02d = f64
          layout_54e87936ddd855ff180315156315fc921450e51b98e0d46cf360ab9ec1d5d689 = unit
          layout_6db1d02aec1cc65d90f5d6656a50ee58b5631a7b539f2b11b9c73b2b85457630 = record environment
          layout_d6f73c1cdebbfa4611cc66982a17c2177dc898a537cf0ce826a7280eb869398e = record callable {
              environment: ptr<void>
              dispose: code<
                  abi_b3b0e1262582d3fe4865774f76f20845d5fec9e992f12fabd3c1bf3fb00dd01b
              >
          }
      }
      abis {
          abi_13a064344b47e8866b811dff7ebc086020f8c5e1a300ef87f6a5106e25bff10c = (env: ptr<void>) -> layout_1c0d204fbc168b1a3d267206eb21826a07d758f9e09c9adad3241301bc0ab02d
          abi_b3b0e1262582d3fe4865774f76f20845d5fec9e992f12fabd3c1bf3fb00dd01b = (env: ptr<void>) -> layout_54e87936ddd855ff180315156315fc921450e51b98e0d46cf360ab9ec1d5d689
          abi_fe8639de83518cebb766905657858fdd8c8ef207da61e46231dc1689c43d62fa = (
              env: ptr<void>, layout_1c0d204fbc168b1a3d267206eb21826a07d758f9e09c9adad3241301bc0ab02d
          ) -> layout_1c0d204fbc168b1a3d267206eb21826a07d758f9e09c9adad3241301bc0ab02d
      }
      wrappers {
          wrapper_1e456dc44c8bd48f378be648e8daa7934755634a03268363432dd009e557744f : abi_fe8639de83518cebb766905657858fdd8c8ef207da61e46231dc1689c43d62fa env layout_6db1d02aec1cc65d90f5d6656a50ee58b5631a7b539f2b11b9c73b2b85457630 = invoke code_5f7bd6ee14ab54fe472b3ffd2a0cc698ab1b201e3b0fc2b81d00e49d74a0dc39 transfer-captures-and-free
          wrapper_30b80cb2b07e9adf096c45d25875e3a5fc4a3f6362f78199162fe0b76d2f282b : abi_b3b0e1262582d3fe4865774f76f20845d5fec9e992f12fabd3c1bf3fb00dd01b env layout_6db1d02aec1cc65d90f5d6656a50ee58b5631a7b539f2b11b9c73b2b85457630 = dispose () drop-captures-and-free
          wrapper_e362ad3b4b8c5a1367695eba611245a9b6eb7ffab95afe62c2e744559f15d229 : abi_b3b0e1262582d3fe4865774f76f20845d5fec9e992f12fabd3c1bf3fb00dd01b env layout_6db1d02aec1cc65d90f5d6656a50ee58b5631a7b539f2b11b9c73b2b85457630 = dispose () drop-captures-and-free
      }
      callables {
          callable_1fbc087333ce7b2212deeddc01acde65bc89a7cefe443634d9467aa3191b4d89 : layout_d6f73c1cdebbfa4611cc66982a17c2177dc898a537cf0ce826a7280eb869398e env layout_6db1d02aec1cc65d90f5d6656a50ee58b5631a7b539f2b11b9c73b2b85457630 {
              dispose wrapper_e362ad3b4b8c5a1367695eba611245a9b6eb7ffab95afe62c2e744559f15d229
          }
          callable_2cbe5b87547a9d551438ff693a6fd685b4d2ea26b9c0fbd6af2eb47cf0aa50fc : layout_d6f73c1cdebbfa4611cc66982a17c2177dc898a537cf0ce826a7280eb869398e env layout_6db1d02aec1cc65d90f5d6656a50ee58b5631a7b539f2b11b9c73b2b85457630 {
              dispose wrapper_30b80cb2b07e9adf096c45d25875e3a5fc4a3f6362f78199162fe0b76d2f282b
          }
      }
      fn code_5f7bd6ee14ab54fe472b3ffd2a0cc698ab1b201e3b0fc2b81d00e49d74a0dc39(
          unit/definition/id/p42: layout_1c0d204fbc168b1a3d267206eb21826a07d758f9e09c9adad3241301bc0ab02d
      ) : abi_fe8639de83518cebb766905657858fdd8c8ef207da61e46231dc1689c43d62fa env layout_6db1d02aec1cc65d90f5d6656a50ee58b5631a7b539f2b11b9c73b2b85457630 source "spec_cde5bfccd84c830b0059c610b3bba47e5e78ab1a94fa19072556557337adede3" "unit/definition/id/n0/function" {
          unit/definition/id/v0: layout_1c0d204fbc168b1a3d267206eb21826a07d758f9e09c9adad3241301bc0ab02d = move unit/definition/id/p42 @ "unit/definition/id/n2"
          return unit/definition/id/v0 : layout_1c0d204fbc168b1a3d267206eb21826a07d758f9e09c9adad3241301bc0ab02d
          cleanup {drop unit/definition/id/p42}
      }
      fn entry_d3c4077e77e651885af3761f4377091c7b5c21a50d3ab161d0f013d634804d4b() : abi_13a064344b47e8866b811dff7ebc086020f8c5e1a300ef87f6a5106e25bff10c env layout_54e87936ddd855ff180315156315fc921450e51b98e0d46cf360ab9ec1d5d689 source "spec_3bc84350fdb5ea443a5bdc1ea3eb9d8eff9afa2f0506c0534811199c08f3821b" {
          unit/expression/0/v0: layout_d6f73c1cdebbfa4611cc66982a17c2177dc898a537cf0ce826a7280eb869398e = make-callable callable_2cbe5b87547a9d551438ff693a6fd685b4d2ea26b9c0fbd6af2eb47cf0aa50fc {} @ "unit/expression/0/n2"
          unit/expression/0/v1: layout_1c0d204fbc168b1a3d267206eb21826a07d758f9e09c9adad3241301bc0ab02d = 1 @ "unit/expression/0/n1"
          unit/expression/0/v2: layout_1c0d204fbc168b1a3d267206eb21826a07d758f9e09c9adad3241301bc0ab02d = unit/expression/0/v0(unit/expression/0/v1) via wrapper_1e456dc44c8bd48f378be648e8daa7934755634a03268363432dd009e557744f : abi_fe8639de83518cebb766905657858fdd8c8ef207da61e46231dc1689c43d62fa @ "unit/expression/0/n0"
          return unit/expression/0/v2 : layout_1c0d204fbc168b1a3d267206eb21826a07d758f9e09c9adad3241301bc0ab02d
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
      target "wasm32-unknown-emscripten" 32bit little c11 emscripten-node
      toolchain emscripten "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L2)
          abis (abi0)
          code (entry0)
      }
      layouts {
          L0 = f64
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
    const p = compile('fn count(n) (match dup(~n) {0 -> 0; _ -> count(n - 1)})\ncount(3)');
    const text = printConcreteProgram(p);
    expect(text).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "wasm32-unknown-emscripten" 32bit little c11 emscripten-node
      toolchain emscripten "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L2, L3, L4)
          abis (abi0, abi1, abi2, abi3, abi4, abi5)
          code (count0, entry0)
      }
      layouts {
          L0 = f64
          L1 = record thin {
              read: ptr<L0>
              restore: code<abi3>
              context: ptr<void>
          }
          L2 = unit
          L3 = record environment
          L4 = record callable {
              environment: ptr<void>
              dispose: code<abi4>
          }
      }
      abis {
          abi0 = (env: ptr<void>) -> L0
          abi1 = (env: ptr<void>, L1) -> L0
          abi2 = (env: ptr<void>, L0, L0) -> L0
          abi3 = (env: ptr<void>, L0) -> L2
          abi4 = (env: ptr<void>) -> L2
          abi5 = (env: ptr<void>, L0) -> L0
      }
      wrappers {
          wrap0 : abi4 env L3 = dispose () drop-captures-and-free
          wrap1 : abi2 env L3 = native "native/-" no-environment
          wrap2 : abi4 env L3 = dispose () drop-captures-and-free
          wrap3 : abi4 env L3 = dispose () drop-captures-and-free
          wrap4 : abi4 env L3 = dispose () drop-captures-and-free
          wrap5 : abi5 env L3 = invoke count0 transfer-captures-and-free
          wrap6 : abi4 env L3 = dispose () drop-captures-and-free
          wrap7 : abi1 env L3 = native "native/dup" no-environment
          wrap8 : abi4 env L3 = dispose () drop-captures-and-free
      }
      callables {
          callable0 : L4 env L3 {dispose wrap8}
          callable1 : L4 env L3 {dispose wrap0}
          callable2 : L4 env L3 {dispose wrap3}
          callable3 : L4 env L3 {dispose wrap2}
          callable4 : L4 env L3 {dispose wrap4}
          callable5 : L4 env L3 {dispose wrap6}
      }
      fn count0($n: L0) : abi5 env L3 {
          %0: L1 = acquire $n
          %1: L4 = make-callable callable5 {}
          %2: L0 = %1(%0) via wrap7 : abi1
          %3: L0 = match %2 {
              0 -> {
                  %4: L0 = 0
                  return %4 : L0
                  cleanup {drop $n}
              }
              _ -> {
                  %5: L4 = make-callable callable3 {}
                  %6: L4 = make-callable callable2 {}
                  %7: L0 = move $n
                  %8: L0 = 1
                  %9: L0 = %6(%7, %8) via wrap1 : abi2
                  %10: L0 = %5(%9) via wrap5 : abi5
                  return %10 : L0
              }
          }
          return %3 : L0
          cleanup {drop $n}
      }
      fn entry0() : abi0 env L2 {
          %0: L4 = make-callable callable3 {}
          %1: L0 = 3
          %2: L0 = %0(%1) via wrap5 : abi5
          return %2 : L0
      }"
    `);
    expect(printConcreteProgram(JSON.parse(JSON.stringify(p)))).toBe(text);
});
it('keeps shadowed and already suffixed source place names distinct', () => {
    const text = printConcreteProgram(
        compile('{let x = 1\n let x_1 = 2\n {let x = 3\n (x, x_1)}}'),
    );
    const bindings = [...text.matchAll(/bind (\$[a-zA-Z0-9_]+)/g)].map((m) => m[1]);
    expect(bindings).toHaveLength(3);
    expect(new Set(bindings).size).toBe(3);
    expect(text).toMatchInlineSnapshot(`
      "concrete-ir 1
      target "wasm32-unknown-emscripten" 32bit little c11 emscripten-node
      toolchain emscripten "test" features ()
      entries (entry0)
      forward {
          layouts (L0, L1, L2)
          abis (abi0)
          code (entry0)
      }
      layouts {
          L0 = f64
          L1 = unit
          L2 = record {
              item0: L0
              item1: L0
          }
      }
      abis {abi0 = (env: ptr<void>) -> L2}
      wrappers {}
      callables {}
      fn entry0() : abi0 env L1 {
          %0: L0 = 1
          %1: L2 = scope {
              bind $x = %0
              %2: L0 = 2
              %3: L2 = scope {
                  bind $x_1 = %2
                  %4: L0 = 3
                  %5: L2 = scope {
                      bind $x_2 = %4
                      %6: L0 = move $x_2
                      %7: L0 = move $x_1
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
