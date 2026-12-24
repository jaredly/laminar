import type { SemanticFlow, SemanticType } from '@/src/frontend/elaborated.ts';
import type { IRFunction, IRUnit } from '@/src/typed-ir/typed-ir.ts';
import { localNames, type TsNames } from '../names.ts';
import { printExpression, printStatements, type Expression, type Statement } from '../syntax.ts';
import type { SymbolicView } from '../views.ts';
import { tableKey, type TsModule } from './module.ts';
import { bind } from './patterns.ts';
import type { FastReader, FunctionPlan } from './plan.ts';

const q = JSON.stringify;

/**
 * What printing one function discovers, by the ids of the typed IR. All that changes while a
 * function is printed is here, or in the few parts of `TsModule` that say so.
 */
export class FunctionState {
    /** The parameters' names, which are chosen before any other name in the function. */
    readonly parameterNames: readonly string[];
    private readonly names: TsNames;
    /** What to print for a value or a place, where that is not its own name. */
    readonly recipes = new Map<string, Expression>();
    /** The views kept in places, and those that a loan ends. */
    readonly symbolicPlaces = new Map<string, SymbolicView>();
    readonly symbolicLoans = new Map<string, Extract<SymbolicView, { kind: 'focus' }>>();
    readonly symbolicValues = new Map<string, SymbolicView>();
    /** The places to declare as cells. They are declared before the body, but printed after it. */
    readonly locals: Set<string>;
    /** The places that hold a lens. */
    readonly lensPlaces: Set<string>;
    /** What each place holds now. */
    readonly placeTypes: Map<string, SemanticType>;
    /** The places whose cell has a declared type. */
    readonly typedPlaces: Map<string, SemanticType>;

    /** `definition` is set when `fn` is the body of that definition. */
    constructor(
        readonly m: TsModule,
        readonly unit: IRUnit,
        readonly fn: IRFunction,
        readonly plan: FunctionPlan,
        readonly definition?: string,
    ) {
        const { names, parameters } = localNames(m.moduleNames, unit, fn);
        this.names = names;
        this.parameterNames = parameters;
        this.locals = new Set(fn.captures.map((c) => c.place));
        this.lensPlaces = new Set(plan.lensPlaces);
        this.placeTypes = new Map(plan.placeTypes);
        this.typedPlaces = new Map(plan.typedPlaces);
        fn.parameters.forEach((p, k) => {
            const id = p.lensPlace ?? (p.pattern.kind === 'bind' ? p.pattern.slot.place : '');
            if (plan.directParameters.has(id) || plan.directLensParameters.has(id))
                this.recipes.set(id, { kind: 'reference', id, spelling: parameters[k]! });
        });
    }

    /** The name of a type parameter, definition, value or place, chosen on first use. */
    spelling(id: string): string {
        const { typeNames, moduleNames } = this.m;
        return typeNames.get(id) ?? moduleNames.names.get(id) ?? this.names.get(id);
    }

    reference(id: string): Expression {
        return this.recipes.get(id) ?? { kind: 'reference', id, spelling: this.spelling(id) };
    }

    /** The text to print for a value or a place: its recipe, or else its name. */
    name(id: string): string {
        return printExpression(this.reference(id));
    }
}

/**
 * What a block became. One that could not be left as statements is `printed`: a single opaque
 * statement, which no later simplification looks into.
 */
export type Rendered = Statement[];

export const printed = (source: string): Rendered => [{ kind: 'opaque', source }];

/**
 * The text of a block that returns. Its statements end in more than opaque text, so one opaque
 * statement alone is a `printed` block, whose text already ends as it must.
 */
export function blockText(block: Rendered): string {
    const [only] = block;
    return block.length === 1 && only!.kind === 'opaque' ? only!.source : printStatements(block);
}

/** The whole body of a proven reader. */
export function fastReaderBody(f: FunctionState, reader: FastReader): string {
    const { exact, literal, type, typeArgs } = f.m;
    const lens = f.parameterNames[reader.lens]!;
    if (reader.kind === 'tuple-field')
        return `return rt.scalarRead${typeArgs([type(reader.fieldType)])}(${lens}.peek(),[${reader.field}]);`;
    const at = f.parameterNames[reader.index]!;
    const guard = reader.guarded ? `if(${at}<0)return ${literal({ int: '0' })};` : '';
    return `${guard}return rt.scalarRead${typeArgs([type(reader.fieldType)])}(rt.readElement${typeArgs([type(reader.element)])}(${at},${lens},${exact}),[${reader.field}]);`;
}

/** The statements that move the parameters into the places the body reads. */
export function parameterText(f: FunctionState): string {
    const { fn, plan, parameterNames } = f;
    return fn.parameters
        .map((p, k) => {
            if (!p.lensPlace)
                return p.pattern.kind === 'bind' && plan.directParameters.has(p.pattern.slot.place)
                    ? ''
                    : bind(f, p.pattern, parameterNames[k]!);
            if (plan.directLensParameters.has(p.lensPlace)) return '';
            f.locals.add(p.lensPlace);
            const t = fn.type.args[k];
            return `${f.name(p.lensPlace)} = ${parameterNames[k]};${t?.tag === 'flow' && t.lensMode === 'own' ? `ownedState.hold(${q(p.lensPlace)},${parameterNames[k]});` : ''}\n`;
        })
        .join('');
}

/**
 * The function around its body. Printed after the body, because only then are the cells known.
 * `entryName` names a function that is not the body of a definition.
 */
export function surround(
    f: FunctionState,
    params: string,
    body: string,
    entryName: string | undefined,
): string {
    const { annotation, type } = f.m;
    const { plan } = f;
    const captures = f.fn.captures
        .map(
            (c, k) =>
                `${f.name(c.place)}=capture${k};${c.lens ? `ownedState.hold(${q(c.place)},capture${k});` : ''}`,
        )
        .join('');
    const signature = signatureText(f, entryName);
    const prologue = prologueText(f);
    // Place cells live inside each loop iteration: deferred continuations must
    // retain that iteration's storage rather than observe the next parameters.
    const cells = [...f.locals]
        .map((p) => {
            const typed = f.typedPlaces.get(p);
            return `let ${f.name(p)}${annotation(typed ? `${type(typed)} | Empty` : 'unknown')};`;
        })
        .join('\n');
    const owned = plan.owned ? 'const ownedState=rt.ownedLenses();' : '';
    return `${signature}${prologue}${cells}${owned}${captures}${params}${body}${epilogueText(f)}}`;
}

function signatureText(f: FunctionState, entryName: string | undefined): string {
    const { annotation, flow, required, suspending, typeArgs } = f.m;
    const { fn, definition } = f;
    const ds = definition
        ? [...required.get(definition)!].map(
              (p) => `num_${f.name(p)}${annotation(`Num<${f.name(p)}>`)}`,
          )
        : [];
    const args = [
        ...ds,
        ...fn.type.args.map((a, k) => `${f.parameterNames[k]}${annotation(flow(a))}`),
    ].join(',');
    const { quantified } = f.unit.signature;
    const generic =
        definition && quantified.length ? typeArgs(quantified.map((p) => f.name(p))) : '';
    return suspending
        ? `${definition ? `function* ${f.name(definition)}${generic}` : entryName ? `function* ${entryName}` : 'function*'}(${args})${annotation(`Run<${flow(fn.type.result)}>`)} {`
        : `${definition ? `function ${f.name(definition)}${generic}` : entryName ? `function ${entryName}` : ''}(${args})${annotation(flow(fn.type.result))} ${definition || entryName ? '' : '=>'}{`;
}

function prologueText(f: FunctionState): string {
    const { plan } = f;
    const continuation = plan.pending ? continuationText(f.m, f.fn.type.result) : '';
    const dispatch = f.m.hot && plan.tail && f.definition ? dispatchText(f, f.definition) : '';
    return `${plan.context ? 'const entryContext=rt.context();' : ''}${continuation}${guarded(plan) ? 'try {' : ''}${plan.tail ? 'tail: while(true) {' : ''}${f.m.hot ? '__lm_step();' : ''}${dispatch}`;
}

// Only LaminarThrow drains raised continuations; traps bypass all cleanup.
function epilogueText(f: FunctionState): string {
    const { plan } = f;
    return `${plan.tail ? '}' : ''}${guarded(plan) ? '}' : ''}${plan.pending ? `catch(error){if(error instanceof LaminarThrow)${f.m.suspending ? 'yield* ' : ''}drain(true);throw error;}` : ''}${plan.context ? 'finally{rt.restoreContext(entryContext);}' : ''}`;
}

const guarded = (plan: FunctionPlan) => plan.pending || plan.context;

/** The list of pending work, and the functions that run it at the exit. */
function continuationText(m: TsModule, result: SemanticFlow): string {
    const { annotation, flow, js, suspending } = m;
    const nonNull = js ? '' : '!';
    return suspending
        ? `const pending${annotation('{ok:()=>Run<void>;lens:()=>Run<void>;prepare:()=>Run<void>;raised:()=>Run<void>}[]')}=[]; const drain=function* (raised${annotation('boolean')},lens=false){while(pending.length){const step=pending.pop()${nonNull};if(raised)yield* step.raised();else if(lens)yield* step.lens();else yield* step.ok();}};const settle=function* (result${annotation(flow(result))})${annotation(`Run<${flow(result)}>`)}{${result.tag === 'flow' ? `for(let k=pending.length-1;k>=0;k--)yield* pending[k]${nonNull}.prepare();return rt.scoped(result,function*(){yield* drain(false,true);});` : 'yield* drain(false);return result;'}};`
        : `const pending${annotation('{ok:()=>void;lens:()=>void;prepare:()=>void;raised:()=>void}[]')}=[]; const drain=(raised${annotation('boolean')},lens=false)=>{while(pending.length){const step=pending.pop()${nonNull};if(raised)step.raised();else if(lens)step.lens();else step.ok();}};const settle=(result${annotation(flow(result))})${annotation(flow(result))}=>{${result.tag === 'flow' ? `for(let k=pending.length-1;k>=0;k--)pending[k]${nonNull}.prepare();return rt.scoped(result,()=>drain(false,true));` : 'drain(false);return result;'}};`;
}

// Hot mode keeps the self-tail loop, but a swap must reach the next iteration: when the
// table entry for this definition no longer names this function, the loop delegates the
// rest of the computation to the current body with the already-rebound parameters. An
// unchanged entry loops as usual, so the optimization is unchanged when nothing swapped.
function dispatchText(f: FunctionState, definition: string): string {
    const { required, suspending } = f.m;
    const key = q(tableKey(f.unit));
    const args = [
        ...[...(required.get(definition) ?? [])].map((p) => 'num_' + f.name(p)),
        ...f.parameterNames,
    ];
    const invoke = suspending
        ? `yield* rt.call(__lm_defs[${key}],[${args.join(',')}])`
        : `__lm_defs[${key}](${args.join(',')})`;
    const result = f.plan.pending
        ? suspending
            ? `yield* settle(${invoke})`
            : `settle(${invoke})`
        : invoke;
    return `if(__lm_defs[${key}]!==${f.name(definition)}){return ${result};}`;
}
