// Platform-neutral synchronous source graph. Hosts supply canonical identities and exact spelling.
// The loader and checker live in `module-graph.ts` and `module-check.ts`; this module re-exports
// their public surface unchanged so existing import sites keep working.
export type { CheckOptions, GraphOptions, SourceOptions } from './check-options.ts';
export type { ImportRequest, ModuleEdge, ModuleHost, ModuleUnit } from './module-graph.ts';
export { loadModuleGraph, MemoryModuleHost } from './module-graph.ts';
export { ModuleHostError } from './module-path.ts';
export {
    analyzeModules,
    analyzeProgram,
    checkProgram,
    checkProgramTests,
    lowerCheckedProgram,
    type CheckedProgram,
} from './module-check.ts';
export type { ModuleInterface } from './module-interface.ts';
