/** Host-provided source identity. No path lookup or filesystem access happens here. */
export type SourceId = string;
export type SourceUnit = { readonly id: SourceId; readonly path: string; readonly text: string };

/** One invocation's sources, keyed by canonical host identity rather than display spelling. */
export class SourceRegistry {
    private readonly units = new Map<SourceId, SourceUnit>();
    constructor(sources: Iterable<SourceUnit> = []) {
        for (const source of sources) this.add(source);
    }
    add(source: SourceUnit): void {
        const previous = this.units.get(source.id);
        if (previous && previous.text !== source.text)
            throw new Error(`Source identity ${source.id} has conflicting contents`);
        if (!previous) this.units.set(source.id, Object.freeze({ ...source }));
    }
    /** The source a report names by its display path, if this invocation read it. */
    byPath(path: string): SourceUnit | undefined {
        return [...this.units.values()].find((unit) => unit.path === path);
    }
    /** Every source this invocation read, so a registry can be rebuilt on the far side of a clone. */
    list(): SourceUnit[] {
        return [...this.units.values()];
    }
    get(id: SourceId): SourceUnit {
        const source = this.units.get(id);
        if (!source) throw new Error(`Unknown source identity ${id}`);
        return source;
    }
}
