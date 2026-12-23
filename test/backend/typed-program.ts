import { checkingOrder, prepareFile } from '@/src/frontend/dependencies.ts';
import { readLines } from '@/parser-generator/lexer.ts';
import { grammar } from '@/src/frontend/laminar-parser.ts';
import type { Linear, TopItem } from '@/src/frontend/ast.ts';
import { Checker } from '@/src/frontend/check.ts';
import { lowerTypedProgram } from '@/src/typed-ir/lower-typed.ts';
import { finalizeConstants } from '@/src/finalize-constants.ts';
import type { Elaboration } from '@/src/frontend/elaborated.ts';
import type { TypeEnvironment } from '@/src/frontend/infer.ts';
import { declaredMode, policyFor } from '@/src/frontend/mode.ts';
import { legacySelection, needsLegacyBindings } from '../platforms/legacy-host.ts';

/**
 * Check a source on `checker`, in dependency order. The elaborations are in the order of
 * the source.
 */
export function elaborateSource(source: string, checker: Checker): Elaboration[] {
    const prepared = prepareFile(
        readLines(source).nodes.map((node) => {
            const parsed = grammar.parse<TopItem>('FileItem', node);
            if (parsed.type === 'failure') throw Error(`Parse failure in ${source}`);
            return parsed.value;
        }),
    );
    if (prepared.errors.length) throw prepared.errors[0]!.error;
    checker.noteNames(prepared.names);
    /** By the position of the item, whatever order they are checked in. */
    const checked: Elaboration[] = [];
    for (const unit of checkingOrder(prepared)) {
        if (unit.kind === 'types') checker.addTypes(unit.types.map((t) => t.item));
        else if (unit.kind === 'functions') {
            const members = checker.checkGroup(
                unit.functions.map((f) => ({ ast: f.item, declaration: f.declaration })),
            );
            checker.publishGroup(members);
            members.forEach((m, i) => (checked[unit.indices[i]!] = m.elaboration));
        } else {
            const { item, pending, index } = unit.entry;
            checked[index] = checker.check(item as Linear, pending).elaboration;
        }
    }
    return checked.filter(() => true);
}

export function typedProgram(
    source: string,
    opts?: {
        environment?: TypeEnvironment;
        serviceBindings?: import('@/src/runtime-services.ts').CompilerServiceBindings;
    },
) {
    // A `// laminar: dual` pragma selects the dual language, as it does for the compiler.
    const declared = declaredMode(source);
    // This low-level test helper binds the removed names through the test-only legacy platform
    // selection, so legacy IR fixtures keep their output oracle. Production source never
    // resolves them; the negative tests use the production `checkSource` directly.
    const linearTypes = declared !== 'pure';
    const checker = new Checker(
        opts?.environment,
        undefined,
        typeof declared === 'string' ? policyFor(declared) : undefined,
        opts?.serviceBindings,
        needsLegacyBindings(source) ? legacySelection(linearTypes) : undefined,
    );
    const elaborations = elaborateSource(source, checker);
    // As every compilation path gives it: the constants of the program evaluated.
    return finalizeConstants(
        lowerTypedProgram(
            elaborations,
            checker.imports,
            undefined,
            checker.platformSelection?.authority,
        ),
    );
}
