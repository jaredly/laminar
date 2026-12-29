import type { Expr } from '@/src/backend/imperative/code.ts';
import type { HostCall } from './host-calls.ts';
import type { GoLowering } from './module.ts';
import { chanNew, taskDetach, taskEnd, taskStart } from './task-natives.ts';

/**
 * A host native that throws no checked error, as a call of its function, which is made on first
 * use. Those that can throw are written by their wrappers (`native-wrappers.ts`).
 */
export const hostNative = (
    low: GoLowering,
    op: string,
    args: Expr[],
    result: string,
    parameters: readonly string[],
): Expr | undefined => natives.get(op)?.({ low, args, result, parameters });

const natives: ReadonlyMap<string, (call: HostCall) => Expr> = new Map([
    ['chanNew', chanNew],
    ['taskStart', taskStart],
    ['taskEnd', taskEnd],
    ['taskDetach', taskDetach],
]);
