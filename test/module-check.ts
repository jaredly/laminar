// Test-facing wrappers for the module-check entry points that take `SplitOptions`. Tests pass
// the public option bag as callers do; these split it once, as the real entries do.
import {
    analyzeProgram as baseAnalyzeProgram,
    checkProgram as baseCheckProgram,
    checkProgramTests as baseCheckProgramTests,
} from '../src/modules.ts';
import { splitOptions, type SourceOptions } from '../src/check-options.ts';
import type { SourceUnit } from '../src/sources.ts';

export * from '../src/modules.ts';

export function analyzeProgram(root: SourceUnit, options: SourceOptions = {}) {
    return baseAnalyzeProgram(root, splitOptions(options));
}

export function checkProgram(root: SourceUnit, options: SourceOptions = {}) {
    return baseCheckProgram(root, splitOptions(options));
}

export function checkProgramTests(
    root: SourceUnit,
    options: SourceOptions & { dependencies?: boolean } = {},
) {
    return baseCheckProgramTests(root, splitOptions(options), options.dependencies);
}
