import type { Expr } from '@/src/backend/imperative/code.ts';
import { scalarTypes } from '@/src/scalars.ts';
import {
    decodeLiteral,
    isEncodedChar,
    isEncodedInt,
    isEncodedWord,
    type EncodedLiteral,
} from '@/src/typed-ir/typed-ir.ts';
import { goChar, goSyntax, goSyntaxMentioning } from '../syntax.ts';
import { goScalars } from '../types.ts';
import { unsupported } from './layouts.ts';
import type { GoLowering } from './module.ts';

/**
 * A constant of layout `id`, other than a string. `mention` hears of each package its spelling
 * needs, which by default belongs to whatever is being lowered.
 */
export function literal(
    low: GoLowering,
    v: unknown,
    id: string,
    mention: (path: string) => void = low.registry.pkg,
): Expr {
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
    if (v && typeof v === 'object' && 'number' in v)
        return goSyntaxMentioning(mention).scalar(decodeLiteral(v as EncodedLiteral) as number);
    return unsupported('Literal');
}
