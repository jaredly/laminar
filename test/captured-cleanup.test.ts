import { indirectCallSamples } from './backend/indirect-call-samples.ts';
import { expect, it } from 'bun:test';
import { capturedCleanupSamples } from './backend/captured-cleanup-samples.ts';
import { typedProgram } from './backend/typed-program.ts';
import { executeTypedProgram } from '../src/eval-typed.ts';
import { verifyTypedProgram } from '../src/typed-ir/verify-ir.ts';
import { compileConcreteProgram } from '../src/concrete-ir/lower-concrete.ts';
import { verifyConcreteProgram } from '../src/concrete-ir/verify-concrete.ts';
import { cTestTarget } from './backend/test-target.ts';
import { emitC } from '../src/backends/c/emit.ts';
import { specializeProgram } from '../src/specialize/specialize.ts';

for (const sample of capturedCleanupSamples)
    it(`retains captured cleanup: ${sample.name}`, () => {
        const p = JSON.parse(JSON.stringify(typedProgram(sample.source)));
        verifyTypedProgram(p);
        expect<unknown>(executeTypedProgram(p)).toEqual(sample.expected);
        const roots = [{ unit: p.units.at(-1)!.id, arguments: [] }];
        const specialized = JSON.parse(
            JSON.stringify(specializeProgram(p, cTestTarget('test'), roots).program),
        );
        verifyTypedProgram(specialized);
        expect<unknown>(executeTypedProgram(specialized)).toEqual(sample.expected);
        const c = JSON.parse(JSON.stringify(compileConcreteProgram(p, cTestTarget('test'), roots)));
        verifyConcreteProgram(c);
        expect(() => emitC(c)).not.toThrow();
    });

it('rejects corrupted captured invocation and disposal contracts before C lowering', () => {
    const p = typedProgram(capturedCleanupSamples[0]!.source);
    const original = compileConcreteProgram(p, cTestTarget('test'), [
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
    const p = typedProgram('{let mut resource = 2\n let mut cleanup = fn () resource\n cleanup()}');
    const c = compileConcreteProgram(p, cTestTarget('test'), [
        { unit: p.units.at(-1)!.id, arguments: [] },
    ]);
    expect(emitC(c)).toMatchInlineSnapshot(`
      "#include <stdio.h>
      #include <stdlib.h>
      #include <math.h>
      #include <stdint.h>
      #include <stdbool.h>
      #include <errno.h>
      typedef struct Unit Unit;
      typedef struct Callable_Value_475c0aaa32 Callable_Value_475c0aaa32;
      typedef struct Environment_int64_t_b9cd51b7a2 Environment_int64_t_b9cd51b7a2;
      typedef Unit (*Func_to_Unit_7c760fc1f2)(void *);
      struct Unit { unsigned char inhabitant; };
      struct Callable_Value_475c0aaa32 { void *environment; Func_to_Unit_7c760fc1f2 dispose; };
      struct Environment_int64_t_b9cd51b7a2 { int64_t capture0; };
      static size_t live_contexts = 0;
      void laminar_out_of_memory(const char *operation);
      void *allocate_context(size_t size);
      void release_context(void *context);
      int64_t cleanup(void *environment);
      int64_t entry(void *environment);
      Unit dispose0(void *environment);
      void print_int(int64_t value);
      int64_t cleanup(void *environment) {
          int64_t resource = ((Environment_int64_t_b9cd51b7a2 *)environment)->capture0;
          release_context(environment);
          return resource;
      }
      int64_t entry(void *environment) {
          (void)environment;
          Environment_int64_t_b9cd51b7a2 *v2 = allocate_context(sizeof *v2);
          v2->capture0 = 2;
          Callable_Value_475c0aaa32 cleanup_2 = (Callable_Value_475c0aaa32){.environment=v2, .dispose=dispose0};
          return cleanup(cleanup_2.environment);
      }
      Unit dispose0(void *environment) {
          Environment_int64_t_b9cd51b7a2 *captured = environment;
          release_context(captured);
          return (Unit){0};
      }
      void laminar_out_of_memory(const char *operation) {
          fflush(stdout);
          fprintf(stderr, "laminar: out of memory during %s\\n", operation);
          exit(71);
      }
      void *allocate_context(size_t size) {
          if (size > SIZE_MAX - sizeof(uint64_t)) {
              laminar_out_of_memory("a heap allocation");
          }
          uint64_t *context = malloc(size + sizeof *context);
          if (!context) {
              laminar_out_of_memory("a heap allocation");
          }
          ++live_contexts;
          *context = 256;
          return context + 1;
      }
      void release_context(void *context) {
          if (!context || live_contexts == 0) {
              abort();
          }
          uint64_t *refs = (uint64_t *)context - 1;
          *refs -= 256;
          if (*refs >= 256) {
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
        const c = compileConcreteProgram(p, cTestTarget('test'), [
            { unit: p.units.at(-1)!.id, arguments: [] },
        ]);
        const source = emitC(c);
        // Calls through first-class values use their type record's typed entry;
        // direct calls of known code may name the code symbol.
        expect(source).toMatch(/\.invoke\d+\([A-Za-z_]\w*\.environment/);
    });
