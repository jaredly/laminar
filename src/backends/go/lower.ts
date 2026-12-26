import type { ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';
import { boundaryProgram, startMarshalling } from './boundary-marshal.ts';
import { declareDiagnostics, declareTypes } from './lower/declarations.ts';
import { testProgram } from './lower/entries.ts';
import { lowerCodes } from './lower/functions.ts';
import { startModule, type GoOptions } from './lower/module.ts';
import { printInt, printNumber } from './lower/runtime.ts';
import { addCallables, addNativeWrappers, addResultAdapters } from './lower/wrappers.ts';
import { goStringRuntime } from './strings.ts';
import type { GoFile } from './syntax.ts';

/** Lower ConcreteProgram to Go syntax tree. */
export function lowerGo(program: ConcreteProgram, options: GoOptions = {}): GoFile {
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
    helpers.push(printNumber);
    if (marshal) return boundaryProgram(low, marshal, functions);
    const { main, tests } = testProgram(low, options.dispatch);
    // A Char is printed as the string it makes.
    if (program.layouts.some((l) => l.kind === 'string' || l.kind === 'char'))
        helpers.push(...goStringRuntime());
    return low.registry.finish({
        packageName: 'main',
        imports: ['context', 'fmt', 'math', 'strconv', 'strings'],
        functions: [...functions, ...tests, ...helpers, main],
    });
}
