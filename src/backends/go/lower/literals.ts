import type { Expr } from '@/src/backend/imperative/code.ts';
import { scalarTypes } from '@/src/scalars.ts';
import { isEncodedChar, isEncodedInt, isEncodedWord } from '@/src/typed-ir/typed-ir.ts';
import { goChar, goSyntax } from '../syntax.ts';
import { goScalars } from '../types.ts';
import { unsupported } from './layouts.ts';
import type { GoLowering } from './module.ts';

/** A constant of layout `id`, other than a string. */
export function literal(low: GoLowering, v: unknown, id: string): Expr {
    const { go, zero } = low.code;
    if (v === null) return zero(id);
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    if (isEncodedInt(v)) return goSyntax.scalar(BigInt(v.int));
    if (isEncodedWord(v)) return `${goScalars[scalarTypes[v.type].storage]}(${v.word})`;
    if (isEncodedChar(v)) return goChar(v.char);
    if (typeof v === 'number') {
        const s = String(v);
        return s.includes('.') || s.includes('e') || s.includes('E') ? s : go`${s}.0`;
    }
    if (v && typeof v === 'object' && 'number' in v) {
        low.registry.pkg('math');
        return {
            NaN: 'math.NaN()',
            Infinity: 'math.Inf(1)',
            '-Infinity': 'math.Inf(-1)',
            '-0': 'math.Copysign(0, -1)',
        }[String((v as { number: string }).number)]!;
    }
    return unsupported('Literal');
}
