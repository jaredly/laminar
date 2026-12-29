import { refuseLoops, targetNames } from '@/src/backend/loops.ts';
import type { ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';
import { boundaryProgram, startMarshalling } from './boundary-marshal.ts';
import { declareDiagnostics, declareTypes } from './lower/declarations.ts';
import { testProgram } from './lower/entries.ts';
import { lowerCodes } from './lower/functions.ts';
import { startModule, type GoOptions } from './lower/module.ts';
import { printInt, printNumber } from './lower/runtime.ts';
import { referenceProgram } from './lower/reference-entries.ts';
import { addCallables, addNativeWrappers, addResultAdapters } from './lower/wrappers.ts';
import { goStringRuntime } from './strings.ts';
import type { GoFile } from './syntax.ts';

/** Lower ConcreteProgram to Go syntax tree. */
export function lowerGo(program: ConcreteProgram, options: GoOptions = {}): GoFile {
    refuseLoops(program.semantic.program.units, targetNames.go);
    const low = startModule(program, options);
    const { helpers } = low.registry;
    // The order of these steps is the order of what they declare.
    declareTypes(low);
    declareDiagnostics(low);
    addCallables(low);
    const marshal = options.boundary && startMarshalling(low, options.boundary);
    addNativeWrappers(low, marshal);
    addResultAdapters(low);
    const functions = [...lowerCodes(low), printInt];
    // Unreachable helpers and their imports are pruned, so platform builds get them too.
    helpers.push(printNumber, ...goStringRuntime());
    if (marshal) return boundaryProgram(low, marshal, functions);
    if (options.reference) return referenceProgram(low, options.reference, functions);
    const { main, tests } = testProgram(low, options.dispatch);
    return low.registry.finish({
        packageName: 'main',
        imports: ['context', 'fmt', 'math', 'strconv', 'strings'],
        functions: [...functions, ...tests, ...helpers, main],
    });
}
