import type { Instance } from '@/src/typed-ir/typed-ir.ts';
import type { SemanticFlow } from '@/src/frontend/elaborated.ts';
import { fromPublic, needsAdapter, toPublic } from '../wire.ts';
import { keepsArgument, waits } from '@/src/typed-ir/hosted-waits.ts';
import { resourceIdentity, type TsModule } from './module.ts';

const q = JSON.stringify;

/** The value a host operation receives: a bare handle for a resource, never a lens object. */
function hostArgument(m: TsModule, expr: string, flow: SemanticFlow): string {
    const { program, js } = m;
    if (flow.tag === 'flow') {
        const id = resourceIdentity(program, flow.read);
        return id ? `((${expr}.peek()${js ? '' : ' as any'}).items[0])` : expr;
    }
    const id = resourceIdentity(program, flow.value);
    return id ? `((${expr}${js ? '' : ' as any'}).items[0])` : expr;
}

/** The result a host operation returns, boxed again when it is a resource. */
function hostResult(m: TsModule, expr: string, flow: SemanticFlow): string {
    const value = flow.tag === 'flow' ? flow.read : flow.value;
    const id = resourceIdentity(m.program, value);
    return id ? `({tag: ${q(id)}, items: [${expr}]${m.asConst}})` : expr;
}

/**
 * The reference to a selected platform's hosted operation, as a function that the program calls. One
 * that waits is given a signal after its arguments and may give a promise, which the scheduler
 * waits for.
 */
export function hostedReference(m: TsModule, i: Instance, hostSymbol: string): string {
    const reference = convertedReference(m, i, hostSymbol);
    if (!waits(i.type)) return reference;
    return `rt.waits(${reference}${keepsArgument(m.program, i.type) ? ', true' : ''})`;
}

/**
 * The host's export itself when nothing needs converting, otherwise a shim with the internal
 * function type. Reference interface shims are recorded in `hostShims`, to be hoisted into the
 * program factory.
 */
function convertedReference(m: TsModule, i: Instance, hostSymbol: string): string {
    const { options, js, annotation, flow, hostShims } = m;
    // The reference interface reads the instance's operations once, when the program is
    // created (`__lm_ops`); the other interfaces call the static host module's export.
    const host = options.reference
        ? `__lm_ops[${q(hostSymbol)}]`
        : `(__laminar_host${js ? '' : ' as any'})[${q(hostSymbol)}]`;
    if (i.type.tag !== 'fn') return host;
    const t = i.type;
    const wire = options.boundary?.hosts.find((entry) => entry.definition === i.definition);
    const label = q(`hosted ${hostSymbol}`);
    const wireArguments = t.args.map((_, k) => {
        const plan = wire?.signature.parameters[k];
        return plan && needsAdapter(plan) ? plan : undefined;
    });
    const wireResult =
        wire && needsAdapter(wire.signature.result) ? wire.signature.result : undefined;
    const wireErrors = (wire?.signature.errors.cases ?? []).filter((entry) =>
        entry.payload.some(needsAdapter),
    );
    // Debug builds freeze a shared argument before the host gets it (decision 7). A lent place is not
    // frozen: it may be storage the program still owns and writes after the call.
    const frozenArguments = options.reference?.freeze?.hostParameters.get(i.definition);
    const args = t.args.map((argument, k) => {
        if (wireArguments[k]) return toPublic(wireArguments[k]!, `a${k}`);
        const shape = frozenArguments?.[k];
        const value = hostArgument(m, `a${k}`, argument);
        return shape !== undefined && value === `a${k}`
            ? `__lm_ref_freeze(${shape}, a${k})`
            : value;
    });
    const result = wireResult
        ? fromPublic(wireResult, 'r', `${label} + " result"`)
        : hostResult(m, 'r', t.result);
    // The reference interface keeps the hosted error protocol: the host throws a
    // `LaminarThrow` of a declared case and the payload reaches the program's `catch` by
    // reference. A case the signature does not declare could only fall through every arm
    // of the program's `catch`, so it fails here, by name, as the other refused host
    // results do. An operation that declares no case has no `catch` to fall through:
    // its call stays a direct, unwrapped host call.
    const declaredErrors = options.reference?.hostErrors.get(i.definition)?.length
        ? options.reference.hostErrors.get(i.definition)
        : undefined;
    if (
        !declaredErrors &&
        args.every((argument, k) => argument === `a${k}`) &&
        result === 'r' &&
        !wireErrors.length
    )
        return host;
    const converters = wireErrors
        .map(
            (entry) =>
                `[${q(entry.name)}, [${entry.payload.length}, (items: any[], p: string): unknown[] => [${entry.payload
                    .map((plan, index) =>
                        needsAdapter(plan)
                            ? fromPublic(
                                  plan,
                                  `__lm_prop(items, ${index}, p)`,
                                  `p + ${q(`.items[${index}]`)}`,
                              )
                            : `items[${index}]`,
                    )
                    .join(', ')}]] as const]`,
        )
        .join(', ');
    const failure = declaredErrors
        ? `__lm_hosted_error(error, ${q(declaredErrors)}, ${label})`
        : wireErrors.length
          ? `__lm_thrown(error, new Map([${converters}]), ${label} + " error")`
          : undefined;
    const async = waits(t);
    const invocation = `f(${[...args, ...(async ? ['signal'] : [])].join(', ')})`;
    // The annotation keeps the shim's public shape identical to the internal
    // function type the caller sees, so the surrounding call needs no changes.
    const parameters = t.args.map((argument, k) => `a${k}${annotation(flow(argument))}`);
    const any = annotation('any');
    let shim: string;
    if (async) {
        const converted = failure ? `, (error${any}) => ${failure}` : '';
        shim = `((f${any}) => (${[...parameters, `signal${annotation('AbortSignal')}`].join(',')})${any} => rt.settled(() => ${invocation}, (r${any}) => (${result})${converted}))(${host})`;
    } else {
        const call = failure
            ? `let r${any}; try { r = ${invocation}; } catch (error) { throw ${failure}; }`
            : `const r = ${invocation};`;
        // In suspending mode the program's functions give runs, and the host's do not.
        const given = m.suspending ? any : annotation(flow(t.result));
        shim = `((f${any}) => (${parameters.join(',')})${given} => { ${call} return ${result}; })(${host})`;
    }
    if (!options.reference) return shim;
    // Built once per program instance, not once per use or per entry.
    let hoisted = hostShims.get(shim);
    if (!hoisted) {
        hoisted = `__lm_host_${hostShims.size}`;
        hostShims.set(shim, hoisted);
    }
    return hoisted;
}
