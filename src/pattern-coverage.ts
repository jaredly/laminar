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
