/**
 * What each body did that may perform an effect, for provenance. The effects are only known
 * once everything is solved, so bodies record events over effect variables, and `resolve`
 * turns them into sightings by effect name, in the shape the thrown cases have.
 */
import type { EffectGraph } from './effects.ts';
import type { LensOrigin, Passed, PassedValue, ThrowSighting } from './throws.ts';

type Callee = { name: string; definition?: string };
type LensSource = Extract<LensOrigin, { kind: 'producer' | 'parameter' }>;

/** A function handed to a call, before it is known what it performs. */
export type FunctionValue =
    | { kind: 'named'; name: string; definition: string; vars: readonly number[] }
    | { kind: 'inline'; loc: number; performs: number }
    | { kind: 'other'; name?: string; vars: readonly number[] };

export type EffectEvent =
    | {
          kind: 'call';
          loc: number;
          /** What the call performs. */
          performs: number;
          callee?: Callee;
          /** What the callee's type holds before anything is passed to it. */
          own: readonly string[];
          passed: readonly { value: FunctionValue; dependency?: string }[];
          direct?: true;
          /** What is called is a value of this body, so closures here may be behind it. */
          local?: true;
          /** The effects of ending each lens the call is given for good. */
          moved: number[];
      }
    | { kind: 'spawn'; loc: number }
    | { kind: 'end'; loc: number; effects: number };

export type Sightings = ReadonlyMap<string, readonly ThrowSighting[]>;

/** The sightings of one definition: of its body, and of ending the lens it returns. */
export type EffectSightings = { body: Sightings; cleanup: Sightings };

export class EffectTrace {
    /** By the effect variable of what was being checked: a body, or a lens's end. */
    private events = new Map<number, EffectEvent[]>();
    private closures = new Set<number>();
    /** Where the lens whose end has this variable came from. */
    private sources = new Map<number, LensSource>();
    private resolved = new Map<number, Sightings>();

    record(into: number, event: EffectEvent): void {
        const found = this.events.get(into);
        if (found) found.push(event);
        else this.events.set(into, [event]);
    }
    closure(performs: number): void {
        this.closures.add(performs);
    }
    lens(effects: number, source: LensSource): void {
        this.sources.set(effects, source);
    }
    names(graph: EffectGraph, variables: readonly number[]): string[] {
        const found = new Set<string>();
        for (const v of variables)
            for (const atom of graph.value(v).keys()) if (typeof atom === 'string') found.add(atom);
        return [...found];
    }
    /** What was seen under `variable`, by effect name. Call once everything is solved. */
    resolve(graph: EffectGraph, variable: number): Sightings {
        const done = this.resolved.get(variable);
        if (done) return done;
        const found = new Map<string, ThrowSighting[]>();
        // Set first, so that what leads back here sees only what is known so far.
        this.resolved.set(variable, found);
        const add = (name: string, sighting: ThrowSighting) => {
            const list = found.get(name);
            if (list) list.push(sighting);
            else found.set(name, [sighting]);
        };
        for (const event of this.events.get(variable) ?? []) {
            const { loc } = event;
            if (event.kind === 'spawn') add('Spawn', { kind: 'spawn', loc });
            else if (event.kind === 'end')
                for (const name of this.names(graph, [event.effects]))
                    for (const from of this.origins(graph, event.effects, name))
                        add(name, { kind: 'end', loc, from });
            else
                for (const name of this.names(graph, [event.performs])) {
                    // What a lens it is given brings is traced to where the lens is from.
                    const lenses = event.moved.filter((v) => this.names(graph, [v]).includes(name));
                    for (const lens of lenses)
                        for (const from of this.origins(graph, lens, name))
                            add(name, { kind: 'end', loc, from, moved: true });
                    if (!lenses.length || event.own.includes(name) || event.passed.length)
                        for (const sighting of this.call(graph, event, name)) add(name, sighting);
                }
        }
        return found;
    }
    /** Where the lens whose end has `effects` gets `name` from. */
    private origins(graph: EffectGraph, effects: number, name: string): LensOrigin[] {
        const from: LensOrigin[] = [];
        for (const v of graph.reach(effects)) {
            const source = this.sources.get(v);
            if (source && graph.value(v).has(name)) from.push(source);
            if (!this.events.has(v)) continue;
            // The lenses ended within are found here as sources of their own.
            const sightings = this.resolve(graph, v)
                .get(name)
                ?.filter((s) => s.kind !== 'end');
            if (sightings?.length) from.push({ kind: 'inline', sightings });
        }
        return from.length ? from : [{ kind: 'unknown' }];
    }
    private call(
        graph: EffectGraph,
        event: EffectEvent & { kind: 'call' },
        name: string,
    ): ThrowSighting[] {
        const { loc, callee, own, direct, local } = event;
        const base = { kind: 'call' as const, loc, ...(callee ? { callee } : {}) };
        if (local) {
            const closures = [...graph.reach(event.performs)].flatMap((v): Passed[] => {
                if (!this.closures.has(v)) return [];
                const sightings = this.resolve(graph, v);
                return sightings.has(name) ? [{ value: { kind: 'inline', loc, sightings } }] : [];
            });
            if (closures.length) return [{ ...base, own: [], passed: closures, direct: true }];
            const merged = graph.mergedAt(name, event.performs, loc);
            return [
                { ...base, own },
                ...(merged === undefined ? [] : [{ kind: 'merge' as const, loc: merged }]),
            ];
        }
        const passed = event.passed.map(({ value, dependency }): Passed => {
            const resolved: PassedValue =
                value.kind === 'inline'
                    ? {
                          kind: 'inline',
                          loc: value.loc,
                          sightings: this.resolve(graph, value.performs),
                      }
                    : value.kind === 'named'
                      ? {
                            kind: 'named',
                            name: value.name,
                            definition: value.definition,
                            cases: this.names(graph, value.vars),
                        }
                      : {
                            kind: 'other',
                            ...(value.name ? { name: value.name } : {}),
                            cases: this.names(graph, value.vars),
                        };
            return {
                value: resolved,
                ...(dependency === undefined ? {} : { dependency }),
            };
        });
        return [
            {
                ...base,
                own,
                ...(passed.length ? { passed } : {}),
                ...(direct ? { direct } : {}),
            },
        ];
    }
}
