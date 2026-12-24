import {
    endpoint as sharedEndpoint,
    sumParts as sharedSumParts,
    type ScatteredParts,
} from '@/src/backend/lens-storage.ts';
import { boxedUnion } from '@/src/backend/storage.ts';
import { BackendDiagnostic } from '@/src/backend/target.ts';
import type {
    ConcreteABI,
    ConcreteLayout,
    ConcreteProgram,
} from '@/src/concrete-ir/concrete-ir.ts';
import { reportingDescriptors } from '@/src/reporting.ts';

export const unsupported = (message: string): never => {
    throw new BackendDiagnostic('unsupported-c', message);
};

/** One case of a union: what it holds, and whether that is behind a pointer. */
export type Variant = { boxed: boolean; layout: string; name: string };

/** The program, and what lowering asks about its layouts. Nothing here emits or records. */
export class Layouts {
    /** The program's own layouts. `layout` also knows the boxes that `boxLayout` makes up. */
    readonly byId: ReadonlyMap<string, ConcreteLayout>;
    readonly unit: ConcreteLayout;
    readonly descriptors: ReturnType<typeof reportingDescriptors>;

    constructor(readonly program: ConcreteProgram) {
        this.byId = new Map(program.layouts.map((l) => [l.id, l]));
        this.unit = program.layouts.find((l) => l.kind === 'unit')!;
        this.descriptors = reportingDescriptors(program.semantic.generic.nominalTypes);
    }

    readonly layout = (id: string): ConcreteLayout =>
        boxedUnion(id) !== undefined
            ? // A pointer, which nothing looks inside of: see `boxLayout`.
              { id, key: id, origin: { kind: 'synthetic' }, kind: 'bool', fields: [] }
            : this.byId.get(id)!;
    readonly abi = (id: string): ConcreteABI => this.program.abis.find((a) => a.id === id)!;
    readonly variant = (id: string, n: number): Variant => {
        const f = this.layout(id).fields[n]!;
        if (f.kind === 'code' || !f.layout)
            return unsupported('Union variant requires data storage');
        return { boxed: f.kind === 'pointer', layout: f.layout, name: f.name };
    };
    /** The one case of a union with a single case, which a wrapper is. */
    readonly onlyCase = (id: string): Variant | undefined =>
        this.layout(id).kind === 'union' && this.layout(id).fields.length === 1
            ? this.variant(id, 0)
            : undefined;
    readonly tagOf = (id: string, name: string): number => {
        const n = this.layout(id).fields.findIndex((f) => f.name === name);
        return n < 0 ? unsupported(`Constructor ${name} is absent from its union layout`) : n;
    };
    /** Element layout of a vector layout. */
    readonly element = (id: string): string => {
        const f = this.layout(id).fields[0];
        return f?.kind === 'pointer' && f.layout
            ? f.layout
            : unsupported('Malformed vector layout');
    };
    readonly sumParts = (id: string): ScatteredParts | undefined => sharedSumParts(this.layout, id);
    readonly endpoint = (id: string, which: 'read' | 'replacement'): string =>
        sharedEndpoint(this.layout, this.program, unsupported, id, which);
}
