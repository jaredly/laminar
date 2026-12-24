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
    const low = startModule(program);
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
    // A Char is printed as the string it makes, and so is a String inside a printed union (an
    // error of a boundary entry). Both paths define the runtime that those prints call.
    const printsStrings = program.layouts.some((l) => l.kind === 'string' || l.kind === 'char');
    if (marshal) {
        if (printsStrings) helpers.push(...goStringRuntime());
        return boundaryProgram(low, marshal, functions);
    }
    const { main, tests } = testProgram(low, options.dispatch);
    if (printsStrings) helpers.push(...goStringRuntime());
    return low.registry.finish({
        packageName: 'main',
        imports: ['fmt', 'math', 'strconv', 'strings'],
        functions: [...functions, ...tests, ...helpers, main],
    });
}
