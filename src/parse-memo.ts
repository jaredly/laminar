import { freezeTree } from './frontend/elaborated.ts';
import { child, key, structureKey } from './keys.ts';
import { parseSource, type Parse, type ParseReport } from './parse.ts';
import { verifyIR } from './verification.ts';

/** About a hundred modules. Syntax trees are many times the size of their text. */
export const DEFAULT_MAX_PARSED_CHARACTERS = 500_000;

/**
 * Reports by text and options, least recently used first, holding a bounded amount of source.
 * One compilation reads the same text for its headers, its links and its module graph, and the
 * next compilation reads most of it again.
 *
 * Reports are shared, so nobody may change one. Tests freeze them to enforce it.
 */
export class ParseMemo {
    readonly stats = { hits: 0, misses: 0 };
    readonly #reports = new Map<string, { report: ParseReport; size: number }>();
    readonly #maxCharacters: number;
    #size = 0;

    constructor(maxCharacters = DEFAULT_MAX_PARSED_CHARACTERS) {
        this.#maxCharacters = maxCharacters;
    }

    readonly parse: Parse = (source, options = {}) => {
        const memoKey = key('parse-memo', child(structureKey(options)), source);
        const held = this.#reports.get(memoKey);
        if (held) {
            this.stats.hits++;
            this.#reports.delete(memoKey);
            this.#reports.set(memoKey, held);
            return held.report;
        }
        this.stats.misses++;
        const report = parseSource(source, options);
        if (verifyIR) freezeTree(report);
        const size = source.length;
        if (size > this.#maxCharacters) return report;
        this.#reports.set(memoKey, { report, size });
        this.#size += size;
        for (const [oldest, { size }] of this.#reports) {
            if (this.#size <= this.#maxCharacters) break;
            this.#reports.delete(oldest);
            this.#size -= size;
        }
        return report;
    };

    clear(): void {
        this.#reports.clear();
        this.#size = 0;
    }
}
