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
import { declarePublished, publishedHelpers } from './lower/published.ts';
import { referenceEntries } from './lower/reference-entries.ts';
import { addHostedClosures, functionHelpers } from './lower/reference-functions.ts';
import { declareHost } from './lower/reference-operations.ts';
import type { PublishedDeclaration } from '@/src/backend/boundary-published.ts';
import type { TranslationUnit } from './syntax.ts';

/**
 * Lower to C. Without exports, the translation unit is a test program whose `main`
 * prints each entry's result. With exports, it is a library: each export is a public
 * function with a host ABI, described by the returned header, and there is no `main`. A host
 * boundary has no `main` either.
 */
export function lowerC(program: ConcreteProgram, options: COptions = {}): TranslationUnit {
    const low = startModule(program, options);
    const hosted = !!(options.boundary ?? options.reference);
    const has = (kind: string) => program.layouts.some((l) => l.kind === kind);
    const builders = has('string_builder');
    const strings =
        has('string') || builders
            ? // An instance frees what it holds, so a buffer that outlives an entry has to be its own.
              stringRuntime(low.counters, { trackBuffers: hosted && builders })
            : undefined;
    // The order of these steps is the order of what they declare.
    declareHeaders(low, options);
    declareTypes(low, strings);
    declareFunctions(low, strings);
    addDisposers(low);
    const marshal = options.boundary && startMarshalling(low, options.boundary);
    addNativeWrappers(low, marshal);
    addResultAdapters(low);
    addBorrowAdapters(low);
    addHostedClosures(low);
    const constants = declareConstants(low);
    const hot = options.hot && startHot(options.hot, program);
    const functions = lowerCodes(low, constants, !!options.optimize, hot);
    // Helpers generated while emitting the entry adapter (result printing and drops) follow.
    const { helpers } = low.registry;
    const emittedHelpers = helpers.length;
    functions.push(
        ...helpers,
        ...addRuntime(low, strings, {
            boundary: hosted,
            // Another version may have made a value of its constants.
            constants: constants.size > 0 || !!hot,
        }),
    );
    let header: string[] | undefined;
    let published: PublishedDeclaration[] | undefined;
    if (marshal) {
        for (const entry of marshal.boundary.exports) addBoundaryExport(low, marshal, entry);
        functions.push(...helpers.slice(emittedHelpers), ...marshal.functions);
    } else if (low.published) {
        const shared = publishedHelpers(low, low.published, functionHelpers);
        const entries = referenceEntries(low, options.reference!.entries);
        published = [
            ...declarePublished(low, low.published),
            ...shared.header,
            ...declareHost(low, options.reference!.operations),
            ...entries.header,
        ];
        functions.push(...helpers.slice(emittedHelpers), ...shared.functions, ...entries.functions);
    } else if (options.exports) {
        const library = libraryExports(low, options.exports, constants);
        header = library.header;
        functions.push(...helpers.slice(emittedHelpers), ...library.functions);
    } else {
        functions.push(...testProgram(low, options.dispatch));
        functions.push(...helpers.slice(emittedHelpers));
    }
    functions.push(...constantLoader(low, constants));
    const unit = {
        ...low.registry.finish(functions),
        ...(header && { header }),
        ...(published && { published }),
    };
    return hot ? withHotTable(low, hot, unit) : unit;
}
