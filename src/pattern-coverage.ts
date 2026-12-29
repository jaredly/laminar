import { structureKey } from './keys.ts';

/** Whole-row coverage shared by source checking and independent IR validation. */
export type CoveragePattern = null | {
    tag: string;
    args?: CoveragePattern[];
    /** Product patterns may omit fields; those positions are wildcards. */
    fields?: Record<string, CoveragePattern>;
};
export type CoverageConstructor = { tag: string; args: CoverageDomain[]; fields?: string[] };
export type CoverageDomain = {
    key: string;
    /** Absent for an infinite/unknown domain, whose coverage needs a wildcard. */
    constructors?: () => CoverageConstructor[];
};

/** Conservative on recursive analysis exhaustion: unknown coverage is never accepted. */
export function coversPatterns(domain: CoverageDomain, patterns: CoveragePattern[]): boolean {
    return coversMatrix(
        [domain],
        patterns.map((p) => [p]),
    );
}
export function coversMatrix(domains: CoverageDomain[], matrix: CoveragePattern[][]): boolean {
    let fuel = 10000;
    const active = new Set<string>(),
        memo = new Map<string, boolean>();
    const walk = (columns: CoverageDomain[], rows: CoveragePattern[][], depth = 0): boolean => {
        if (--fuel < 0 || depth > 128) return false;
        if (!columns.length) return rows.length > 0;
        if (rows.some((row) => row.length === columns.length && row.every((p) => p === null)))
            return true;
        const key = structureKey([columns.map((t) => t.key), rows]);
        if (memo.has(key)) return memo.get(key)!;
        if (active.has(key)) return false;
        active.add(key);
        const head = columns[0]!,
            rest = columns.slice(1);
        const constructors = head.constructors?.();
        const result = constructors
            ? constructors.every((constructor) => {
                  const specialized: CoveragePattern[][] = [];
                  for (const row of rows) {
                      const pattern = row[0];
                      if (pattern === null)
                          specialized.push([...constructor.args.map(() => null), ...row.slice(1)]);
                      else if (pattern?.tag === constructor.tag) {
                          const args = pattern.fields
                              ? constructor.fields?.map((name) => pattern.fields![name] ?? null)
                              : (pattern.args ?? []);
                          if (args?.length === constructor.args.length)
                              specialized.push([...args, ...row.slice(1)]);
                      }
                  }
                  return walk([...constructor.args, ...rest], specialized, depth + 1);
              })
            : walk(
                  rest,
                  rows.filter((row) => row[0] === null).map((row) => row.slice(1)),
                  depth + 1,
              );
        active.delete(key);
        memo.set(key, result);
        return result;
    };
    return walk(domains, matrix);
}

/**
 * Whether `rows` between them match everything that `pattern` does, so that it is of no use after
 * them. False where that is not certain. It only looks as deep as the patterns go, so a recursive
 * type is no trouble. A type without values covers nothing here: that it has none may be news to
 * whoever wrote the pattern.
 */
export function coversPattern(
    domain: CoverageDomain,
    rows: CoveragePattern[],
    pattern: CoveragePattern,
): boolean {
    let fuel = 10000;
    const unknown: CoverageDomain = { key: '$unknown' };
    const walk = (
        columns: CoverageDomain[],
        rows: CoveragePattern[][],
        target: CoveragePattern[],
    ): boolean => {
        if (--fuel < 0 || !rows.length) return false;
        if (rows.some((row) => row.every((p) => p === null))) return true;
        const [head, ...rest] = target as [CoveragePattern, ...CoveragePattern[]];
        /** What is left to cover once the first column is known to be `made`. */
        const under = (made: CoverageConstructor): boolean => {
            const parts = (p: CoveragePattern): CoveragePattern[] | undefined => {
                if (p === null) return made.args.map(() => null);
                if (p.tag !== made.tag) return undefined;
                const args = p.fields
                    ? made.fields?.map((name) => p.fields![name] ?? null)
                    : (p.args ?? []);
                return args?.length === made.args.length ? args : undefined;
            };
            const wanted = parts(head);
            if (!wanted) return false;
            return walk(
                [...made.args, ...columns.slice(1)],
                rows.flatMap((row) => {
                    const args = parts(row[0]!);
                    return args ? [[...args, ...row.slice(1)]] : [];
                }),
                [...wanted, ...rest],
            );
        };
        const made = columns[0]!.constructors?.() ?? [];
        if (head !== null) {
            const own = made.find((c) => c.tag === head.tag);
            if (own) return under(own);
            // A literal, or a case of a type that is not known.
            if (!head.fields)
                return under({ tag: head.tag, args: (head.args ?? []).map(() => unknown) });
        } else if (rows.some((row) => row[0] !== null) && made.length) return made.every(under);
        return walk(
            columns.slice(1),
            rows.filter((row) => row[0] === null).map((row) => row.slice(1)),
            rest,
        );
    };
    return walk(
        [domain],
        rows.map((p) => [p]),
        [pattern],
    );
}

/** Constructors whose payloads are collectively covered; used for catch residuals. */
export function coveredConstructors(
    domain: CoverageDomain,
    patterns: CoveragePattern[],
): Set<string> {
    return new Set(
        (domain.constructors?.() ?? [])
            .filter((c) => {
                const matrix: CoveragePattern[][] = [];
                for (const p of patterns) {
                    if (p === null) matrix.push(c.args.map(() => null));
                    else if (p.tag === c.tag) {
                        const args = p.fields
                            ? c.fields?.map((name) => p.fields![name] ?? null)
                            : (p.args ?? []);
                        if (args?.length === c.args.length) matrix.push(args);
                    }
                }
                return coversMatrix(c.args, matrix);
            })
            .map((c) => c.tag),
    );
}
