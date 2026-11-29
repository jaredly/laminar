// What is wrong with an item that the grammar does not match.
import type { Failure } from '../../parser-generator/grammar-lexer.ts';
import { spanAt, type Diagnostic } from '../diagnostics.ts';

/**
 * Of everything the matcher tried, the thing to report: what an action said was wrong, or
 * else whatever failed, in each case the one furthest into the source.
 */
function furthest(failure: Failure): Failure {
    let fault: Failure | undefined,
        other = failure;
    // The matcher shares what it remembers, so one failure may be reached many ways.
    const seen = new Set<Failure>();
    const visit = (f: Failure): void => {
        if (seen.has(f)) return;
        seen.add(f);
        if (f.fault && (!fault || f.loc > fault.loc)) fault = f;
        if (f.loc > other.loc) other = f;
        f.children?.forEach(visit);
    };
    visit(failure);
    return fault ?? other;
}

export function syntaxDiagnostic(source: string, failure: Failure): Diagnostic {
    const at = furthest(failure);
    const span = spanAt(source, at.loc, at.end);
    return {
        stage: 'parse',
        code: 'syntax',
        message: at.fault ? at.reason : 'This is not something Laminar understands',
        ...(span ? { primary: { span } } : {}),
        related: [],
        help: [],
    };
}
