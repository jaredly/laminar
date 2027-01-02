/** A source declaration that names a wire type or a checked-error row. */
export type SourceName = {
    /** Qualified source name, `Module.Name`. */
    readonly name: string;
    /** The source that declares it (empty for the prelude). Only tells colliding names apart. */
    readonly sourceId: string;
    readonly declaration: 'nominal' | 'alias';
};
