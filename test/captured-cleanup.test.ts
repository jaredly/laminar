import { indirectCallSamples } from './backend/indirect-call-samples.ts';
import { expect, it } from 'bun:test';
import { capturedCleanupSamples } from './backend/captured-cleanup-samples.ts';
import { typedProgram } from './backend/typed-program.ts';
import { legacyReference } from './backend/legacy-reference.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { verifyTypedProgram } from '../src/typed-ir/verify-ir.ts';
import { compileConcreteProgram } from '../src/concrete-ir/lower-concrete.ts';
import { verifyConcreteProgram } from '../src/concrete-ir/verify-concrete.ts';
import { wasm32Emscripten } from '../src/backend/target.ts';
import { emitC } from '../src/backends/c/emit.ts';
import { specializeProgram } from '../src/specialize/specialize.ts';

for (const sample of capturedCleanupSamples)
    it(`retains captured cleanup: ${sample.name}`, () => {
        const p = JSON.parse(JSON.stringify(typedProgram(sample.source)));
        verifyTypedProgram(p);
        expect<unknown>(executeTypedProgram(p)).toEqual(sample.expected);
        expect(legacyReference(sample.source)).toEqual(sample.expected);
        const roots = [{ unit: p.units.at(-1)!.id, arguments: [] }];
        const specialized = JSON.parse(
            JSON.stringify(specializeProgram(p, wasm32Emscripten('test'), roots).program),
        );
        verifyTypedProgram(specialized);
        expect<unknown>(executeTypedProgram(specialized)).toEqual(sample.expected);
        const c = JSON.parse(
            JSON.stringify(compileConcreteProgram(p, wasm32Emscripten('test'), roots)),
        );
        verifyConcreteProgram(c);
        expect(() => emitC(c)).not.toThrow();
    });

it('rejects corrupted captured invocation and disposal contracts before C lowering', () => {
    const p = typedProgram(capturedCleanupSamples[0]!.source);
    const original = compileConcreteProgram(p, wasm32Emscripten('test'), [
        { unit: p.units.at(-1)!.id, arguments: [] },
    ]);
    for (const mutation of ['capture', 'environment', 'ownership', 'disposal'] as const) {
        const c = structuredClone(original);
        const code = c.code.find((code) => code.captures.length)!;
        const callable = c.callables.find((callable) => callable.environment === code.environment)!;
        if (mutation === 'capture') code.captures[0]!.layout = 'forged';
        if (mutation === 'environment') code.environment = 'forged';
        if (mutation === 'ownership') {
            const w = c.wrappers.find((w) => w.kind === 'invoke' && w.code === code.id)!;
            (w as any).ownership = 'no-environment';
        }
        if (mutation === 'disposal') {
            const w = c.wrappers.find((w) => w.id === callable.dispose)!;
            if (w.kind !== 'dispose') throw Error('Expected disposer');
            w.captures = [];
        }
        expect(() => emitC(c)).toThrow(
            {
                capture: 'Concrete function ABI/storage contract mismatch',
                environment: 'Invoke wrapper/code ABI mismatch',
                ownership: 'Invoke wrapper/code ABI mismatch',
                disposal: 'Disposer capture layout mismatch',
            }[mutation],
        );
    }
});

it('prints the complete captured callable environment lifecycle', () => {
    const p = typedProgram('{let resource = 2\n let cleanup = fn () resource\n cleanup()}');
    const c = compileConcreteProgram(p, wasm32Emscripten('test'), [
        { unit: p.units.at(-1)!.id, arguments: [] },
    ]);
    expect(emitC(c)).toMatchInlineSnapshot(`
      "#include <stdio.h>
      #include <stdlib.h>
      #include <math.h>
      #include <stdint.h>
      #include <stdbool.h>
      #include <errno.h>
      typedef struct Environment_int64_t_393b4a74b8 Environment_int64_t_393b4a74b8;
      typedef struct Unit Unit;
      typedef struct Callable_Value_d6f73c1cde Callable_Value_d6f73c1cde;
      typedef Unit (*Func_to_Unit_b3b0e12625)(void *);
      struct Environment_int64_t_393b4a74b8 { int64_t capture0; };
      struct Unit { unsigned char inhabitant; };
      struct Callable_Value_d6f73c1cde { void *environment; Func_to_Unit_b3b0e12625 dispose; };
      static size_t live_contexts = 0;
      void laminar_out_of_memory(const char *operation);
      void *allocate_context(size_t size);
      void release_context(void *context);
      int64_t cleanup(void *environment);
      int64_t entry(void *environment);
      Unit dispose1(void *environment);
      void print_int(int64_t value);
      int64_t cleanup(void *environment) {
          int64_t resource = ((Environment_int64_t_393b4a74b8 *)environment)->capture0;
          release_context(environment);
          return resource;
      }
      int64_t entry(void *environment) {
          (void)environment;
          Environment_int64_t_393b4a74b8 *v2 = allocate_context(sizeof *v2);
          v2->capture0 = 2;
          Callable_Value_d6f73c1cde cleanup_2 = (Callable_Value_d6f73c1cde){.environment=v2, .dispose=dispose1};
          return cleanup(cleanup_2.environment);
      }
      Unit dispose1(void *environment) {
          Environment_int64_t_393b4a74b8 *captured = environment;
          release_context(captured);
          return (Unit){0};
      }
      void laminar_out_of_memory(const char *operation) {
          fflush(stdout);
          fprintf(stderr, "laminar: out of memory during %s\\n", operation);
          exit(71);
      }
      void *allocate_context(size_t size) {
          if (size > SIZE_MAX - 2 * sizeof(size_t)) {
              laminar_out_of_memory("a heap allocation");
          }
          size_t *context = malloc(size + 2 * sizeof *context);
          if (!context) {
              laminar_out_of_memory("a heap allocation");
          }
          ++live_contexts;
          *context = 1;
          return context + 2;
      }
      void release_context(void *context) {
          if (!context || live_contexts == 0) {
              abort();
          }
          size_t *refs = (size_t *)context - 2;
          if (--*refs) {
              return;
          }
          --live_contexts;
          free(refs);
      }
      void print_int(int64_t value) {
          printf("%lld", (long long)value);
      }
      int main(void) {
          int64_t result0 = entry(NULL);
          (void)result0;
          print_int(result0);
          putchar('\\n');
          if (live_contexts != 0) {
              abort();
          }
          return 0;
      }
      "
    `);
});

for (const sample of indirectCallSamples)
    it(`emits typed indirect calls: ${sample.name}`, () => {
        const p = typedProgram(sample.source);
        expect<unknown>(executeTypedProgram(p)).toEqual(sample.expected);
        expect(legacyReference(sample.source)).toEqual(sample.expected);
        const c = compileConcreteProgram(p, wasm32Emscripten('test'), [
            { unit: p.units.at(-1)!.id, arguments: [] },
        ]);
        const source = emitC(c);
        // Calls through first-class values use their type record's typed entry;
        // direct calls of known code may name the code symbol.
        expect(source).toMatch(/\.invoke\d+\([A-Za-z_]\w*\.environment/);
    });
