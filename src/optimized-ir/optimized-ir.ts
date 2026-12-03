import type { CheckedAnalysis } from './errors.ts';
import type { CompletionSummary, CompletionEdges, FocusFact, ViewOwnership } from './focus.ts';
import type { StorageFacts } from './permissions.ts';
import type { Completion, LensProvenance, Observation } from './provenance.ts';
import type {
    TypedProgram,
    Instruction,
    IRBlock,
    IRUnit,
    UnwindStep,
} from '../typed-ir/typed-ir.ts';

/** Pass selection is independent of backend/debug/integer realization. Disabled passes
 * still clone, index and verify the semantic body. v3 adds checked-edge cleanup
 * permissions and semantic error-row routing; v2 introduced canonical natives/copy reads. */
export type OptimizationOptions = { optimize?: boolean };
export type InstructionFacts = {
    readonly instruction: Instruction;
    readonly ownership?: ViewOwnership;
    readonly completionEdges?: CompletionEdges;
    readonly focus?: readonly FocusFact[];
    readonly effects: 'unknown' | readonly Observation[];
    readonly completion: Completion;
    readonly provenance: LensProvenance;
    readonly call?: {
        readonly materialization: readonly ('scalar-identity' | 'unknown')[];
        readonly normal: Completion;
        readonly checkedThrow: {
            readonly arguments: Completion;
            readonly unwind: readonly UnwindStep[];
        };
        readonly returnedLens: 'deferred' | 'none';
        readonly debug: readonly ('fullness' | 'disposal' | 'restoration')[];
        readonly trap: 'bypass-cleanup';
    };
    readonly escape: 'unknown' | 'none';
};
export type ProgramIndex = {
    readonly body: TypedProgram;
    readonly nodes: readonly object[];
    readonly units: readonly IRUnit[];
    readonly blocks: readonly IRBlock[];
    readonly uses: readonly {
        readonly root: IRBlock;
        readonly values: readonly {
            readonly value: string;
            readonly computational: number;
            readonly cleanup: number;
        }[];
    }[];
    readonly checked: CheckedAnalysis;
    readonly storage: readonly StorageFacts[];
    readonly completions: readonly CompletionSummary[];
    readonly instructions: readonly InstructionFacts[];
};
export type OptimizedProgram = {
    readonly format: 'laminar-optimized';
    readonly version: 3;
    /** Runtime immutable, including metadata. TypedProgram retains its existing DTO API. */
    readonly body: TypedProgram;
    readonly passesEnabled: boolean;
    readonly facts: ProgramIndex;
};
