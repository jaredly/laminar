import type { ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';
import { lowerC } from './lower.ts';
import { printC } from './syntax.ts';
export { lowerC, printC };
export const emitC = (
    program: ConcreteProgram,
    options: {
        optimize?: boolean;
        dispatch?: boolean;
        counters?: boolean;
        recordRaises?: boolean;
    } = {},
): string => printC(lowerC(program, options));
