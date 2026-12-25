import type { ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';
import { addBoundaryExport, startMarshalling } from './boundary-marshal.ts';
import { constantLoader, declareConstants } from './lower/constants.ts';
import { declareFunctions, declareHeaders, declareTypes } from './lower/declarations.ts';
import { testProgram } from './lower/entries.ts';
import { libraryExports } from './lower/exports.ts';
import { lowerCodes } from './lower/functions.ts';
import { startHot, withHotTable } from './lower/hot.ts';
import { startModule, type COptions } from './lower/module.ts';
import { addRuntime } from './lower/runtime.ts';
import {
    addDisposers,
    addNativeWrappers,
    addBorrowAdapters,
    addResultAdapters,
} from './lower/wrappers.ts';
import { stringRuntime } from './strings.ts';
import type { TranslationUnit } from './syntax.ts';

/**
 * Lower to C. Without exports, the translation unit is a test program whose `main`
 * prints each entry's result. With exports, it is a library: each export is a public
 * function with a host ABI, described by the returned header, and there is no `main`.
 */
export function lowerC(program: ConcreteProgram, options: COptions = {}): TranslationUnit {
    const low = startModule(program, options);
    const strings = program.layouts.some((l) => l.kind === 'string')
        ? stringRuntime(low.counters)
        : undefined;
    // The order of these steps is the order of what they declare.
    declareHeaders(low, options.boundary);
    declareTypes(low, strings);
    declareFunctions(low, strings);
    addDisposers(low);
    const marshal = options.boundary && startMarshalling(low, options.boundary);
    addNativeWrappers(low, marshal);
    addResultAdapters(low);
    addBorrowAdapters(low);
    const constants = declareConstants(low);
    const hot = options.hot && startHot(options.hot, program);
    const functions = lowerCodes(low, constants, !!options.optimize, hot);
    // Helpers generated while emitting the entry adapter (result printing and drops) follow.
    const { helpers } = low.registry;
    const emittedHelpers = helpers.length;
    functions.push(
        ...helpers,
        ...addRuntime(low, strings, {
            boundary: options.boundary,
            constants: constants.size > 0,
        }),
    );
    let header: string[] | undefined;
    if (marshal) {
        for (const entry of marshal.boundary.exports) addBoundaryExport(low, marshal, entry);
        functions.push(...helpers.slice(emittedHelpers), ...marshal.functions);
    } else if (options.exports) {
        const library = libraryExports(low, options.exports, constants);
        header = library.header;
        functions.push(...helpers.slice(emittedHelpers), ...library.functions);
    } else {
        functions.push(...testProgram(low, options.dispatch));
        functions.push(...helpers.slice(emittedHelpers));
    }
    functions.push(...constantLoader(low, constants));
    const unit = { ...low.registry.finish(functions), ...(header && { header }) };
    return hot ? withHotTable(low, hot, unit) : unit;
}
