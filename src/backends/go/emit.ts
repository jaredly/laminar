import type { ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';
import { lowerGo } from './lower.ts';
import { printGo } from './syntax.ts';

export { lowerGo, printGo };
export const emitGo = (
    program: ConcreteProgram,
    options: { dispatch?: boolean; recordRaises?: boolean } = {},
): string => printGo(lowerGo(program, options));
