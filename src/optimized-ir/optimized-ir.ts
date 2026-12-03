import type { Completion, LensProvenance, Observation } from './provenance.ts';
import type { TypedProgram, Instruction, IRBlock, IRUnit } from '../typed-ir/typed-ir.ts';

/** Pass selection is independent of backend/debug/integer realization. Disabled passes
 * still clone, index and verify the semantic body. v1 canonicalizes supported scalar
 * natives and proven scalar copies; descriptive facts remain conservative. */
export type OptimizationOptions = { optimize?: boolean };
export type InstructionFacts = {
    readonly instruction: Instruction;
    readonly effects: 'unknown' | readonly Observation[];
    readonly completion: Completion;
    readonly provenance: LensProvenance;
    readonly escape: 'unknown' | 'none';
};
export type ProgramIndex = {
    readonly body: TypedProgram;
    readonly nodes: readonly object[];
    readonly units: readonly IRUnit[];
    readonly blocks: readonly IRBlock[];
    readonly instructions: readonly InstructionFacts[];
};
export type OptimizedProgram = {
    readonly format: 'laminar-optimized';
    readonly version: 1;
    /** Runtime immutable, including metadata. TypedProgram retains its existing DTO API. */
    readonly body: TypedProgram;
    readonly passesEnabled: boolean;
    readonly facts: ProgramIndex;
};
