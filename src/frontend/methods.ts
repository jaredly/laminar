// Selecting the visible member that `receiver.member(args)` means when the receiver has a
// known nominal type. No method table or second call convention: the result is the ordinary
// binding that `${ownerIdentity}.${member}` names.
import { similarName } from './similar-name.ts';
import { TypeDiagnostic, type Scheme } from './types.ts';

/** A member selected for a dot call, with the definition ID a qualified call would use. */
export type MethodTarget = {
    scheme: Scheme;
    definition: string;
    /** The full name the member is visible under, `${owner}.${member}`. */
    qualified: string;
};

/** What method selection may consult: only bindings the source can see. */
export type MethodLookup = {
    bindings: ReadonlyMap<string, Scheme>;
    definitions: ReadonlyMap<string, string>;
    /** Whether `owner` names a type the checker knows, for the wording of a failure. */
    isType: (owner: string) => boolean;
    /** Members declared in the source, for suggestions only. */
    declaredMembers?: ReadonlySet<string>;
};

/**
 * The member `owner.member` a dot call selects. `owner` is the type's canonical identity, so
 * a short alias or a printed name never picks a member of another module. Type arguments do
 * not take part: instantiation and unification handle them at the call.
 */
export function resolveMethod(
    owner: string,
    member: string,
    loc: number,
    lookup: MethodLookup,
): MethodTarget {
    const qualified = `${owner}.${member}`;
    const scheme = lookup.bindings.get(qualified);
    if (scheme !== undefined)
        return methodTargetFromScheme(
            scheme,
            qualified,
            lookup.definitions.get(qualified) ?? qualified,
            loc,
        );
    if (!lookup.isType(owner))
        throw new TypeDiagnostic(
            'unknown-member',
            loc,
            `There is no type \`${owner}\`, so \`${qualified}\` names no member`,
        );
    // Only names the owner can see are suggested; declared ones may not have checked.
    const visible = [...lookup.bindings.keys()].filter((name) => name.startsWith(`${owner}.`));
    const declared = [...(lookup.declaredMembers ?? [])].filter((name) =>
        name.startsWith(`${owner}.`),
    );
    const short = (name: string) => name.slice(name.lastIndexOf('.') + 1);
    const meant = similarName(member, new Set([...visible, ...declared].map(short)));
    throw new TypeDiagnostic(
        'unknown-member',
        loc,
        `\`${owner}\` has no member \`${member}\`${meant ? `. Did you mean ${owner}.${meant}?` : ''}`,
    );
}

/**
 * The member a visible binding selects, refusing one that is not a function taking a plain
 * first argument. The checker selects from the environment; inference selects the same member
 * from a group that is not published yet and validates it here.
 */
export function methodTargetFromScheme(
    scheme: Scheme,
    qualified: string,
    definition: string,
    loc: number,
    /** A `where` clause may ask for a method that takes its receiver as a lens. */
    lensReceiver = false,
): MethodTarget {
    const body = scheme.body;
    if (body.tag !== 'fn')
        throw notCallable(
            loc,
            `\`${qualified}\` is not a function, so it cannot be called as a method`,
            qualified,
        );
    requireMethodEligibility(
        body.args.length,
        !lensReceiver && body.args[0] !== undefined && body.args[0].tag !== 'plain',
        qualified,
        loc,
    );
    return { scheme, definition, qualified };
}

/**
 * A method needs a receiver argument it may read: at least one parameter, and a plain first
 * one. A member still being checked has only its written parameters to say this.
 */
export function requireMethodEligibility(
    count: number,
    firstIsLens: boolean,
    qualified: string,
    loc: number,
): void {
    if (count === 0)
        throw notCallable(
            loc,
            `\`${qualified}\` takes no arguments, so it cannot be called as a method; write \`${qualified}()\``,
            `${qualified}()`,
        );
    if (firstIsLens)
        throw notCallable(
            loc,
            `\`${qualified}\` takes a lens first, so it cannot be called as a method; write \`${qualified}(~receiver, ...)\``,
            `${qualified}(~receiver, ...)`,
        );
}

function notCallable(loc: number, message: string, spelling: string) {
    const error = new TypeDiagnostic('method-not-callable', loc, message);
    error.help.push(`call it by its qualified name instead, as \`${spelling}\``);
    return error;
}
