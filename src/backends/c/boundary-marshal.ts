import type { Expr } from '@/src/backend/imperative/code.ts';
import { Declaration } from '@/src/backend/reachable.ts';
import type { CBoundaryExportPlan, WireValuePlan } from '@/src/backend/boundary-plan.ts';
import {
    cUnionNames,
    cUnionTypeName,
    LM_WIRE_MAX_DEPTH,
    mapConcreteCase,
    wireDeep,
} from '@/src/backend/boundary-wire.ts';
import type { ConcreteProgram } from '@/src/concrete-ir/concrete-ir.ts';
import type { LowerContext } from './lower/context.ts';
import type { Statement, TranslationUnit } from './syntax.ts';

/**
 * Boundary marshalling for the C target: the wire conversions, host wrappers and export entry
 * functions. Moved verbatim out of `lowerC`; `ctx` carries what these bodies read.
 */
export function boundaryMarshalFamily(ctx: LowerContext) {
    const {
        boundary,
        cc,
        cText,
        codes,
        declarations,
        drop,
        element,
        joinCode,
        layout,
        layouts,
        program,
        refs,
        returns,
        tagValue,
        type,
        unsupported,
        use,
    } = ctx;
    const boundaryHelpers: TranslationUnit['functions'] = [];
    const boundaryHelperNames = new Map<string, string>();
    const boundaryHelperTaken = new Set<string>();
    const cWireType = (plan: WireValuePlan): string => {
        switch (plan.kind) {
            case 'unit':
            case 'bool':
            case 'u8':
                return 'uint8_t';
            case 'u32':
                return 'uint32_t';
            case 'int':
                return 'int64_t';
            case 'u64':
                return 'uint64_t';
            case 'float':
                return 'double';
            case 'string':
            case 'bytes':
                return 'lm_view';
            case 'resource':
                return 'uint64_t';
            case 'record':
                return `lm_t_${plan.fingerprint}`;
            case 'union':
                return cUnionTypeName(plan.fingerprint);
            case 'ref':
                return plan.target === 'union'
                    ? cUnionTypeName(plan.fingerprint)
                    : `lm_t_${plan.fingerprint}`;
            case 'list':
                return `lm_l_${plan.fingerprint}`;
        }
    };
    const cWireField = (field: { hex: string }): string => `f_${field.hex}`;
    let wireVariables = 0;
    const wireVar = (base: string) => `${base}${wireVariables++}`;
    /** Emit shared UTF-8 and arena helpers on first use. */
    let arenaHelpers = false;
    const ensureArenaHelpers = () => {
        if (arenaHelpers) return;
        arenaHelpers = true;
        const names = [
            'lm_arena',
            'lm_arena_alloc',
            'lm_arena_reset',
            'lm_release_arena',
            'lm_utf8_valid',
        ];
        for (const name of names) boundaryHelperTaken.add(name);
        declarations.push(
            'int lm_utf8_valid(const uint8_t *data, uint64_t length);',
            'void *lm_arena_alloc(lm_arena *arena, size_t length);',
            'void lm_arena_reset(lm_arena *arena);',
            'void lm_release_arena(void *context);',
            'int lm_boundary_code_ok(const char *code);',
        );
        boundaryHelpers.push(
            {
                signature: 'int lm_utf8_valid(const uint8_t *data, uint64_t length)',
                body: [
                    'uint64_t i = 0;',
                    {
                        head: 'while (i < length)',
                        body: [
                            'uint8_t c = data[i];',
                            {
                                head: 'if (c < 0x80)',
                                body: ['i += 1;', 'continue;'],
                            },
                            'uint32_t code;',
                            'uint64_t need;',
                            {
                                head: 'if ((c & 0xE0) == 0xC0)',
                                body: ['code = c & 0x1Fu;', 'need = 1;'],
                            },
                            {
                                head: 'else if ((c & 0xF0) == 0xE0)',
                                body: ['code = c & 0x0Fu;', 'need = 2;'],
                            },
                            {
                                head: 'else if ((c & 0xF8) == 0xF0)',
                                body: ['code = c & 0x07u;', 'need = 3;'],
                            },
                            { head: 'else', body: ['return 0;'] },
                            {
                                head: 'if (i + need > length - 1)',
                                body: ['return 0;'],
                            },
                            {
                                head: 'for (uint64_t k = 1; k <= need; k++)',
                                body: [
                                    'uint8_t next = data[i + k];',
                                    { head: 'if ((next & 0xC0) != 0x80)', body: ['return 0;'] },
                                    'code = (code << 6) | (next & 0x3Fu);',
                                ],
                            },
                            {
                                head: 'if ((need == 1 && code < 0x80) || (need == 2 && code < 0x800) || (need == 3 && code < 0x10000))',
                                body: ['return 0;'],
                            },
                            {
                                head: 'if (code > 0x10FFFF || (code >= 0xD800 && code <= 0xDFFF))',
                                body: ['return 0;'],
                            },
                            'i += need + 1;',
                        ],
                    },
                    'return 1;',
                ],
            },
            {
                signature: 'void *lm_arena_alloc(lm_arena *arena, size_t length)',
                body: [
                    { head: 'if (!length)', body: ['return NULL;'] },
                    {
                        head: 'if (length > SIZE_MAX - sizeof(lm_arena_block) || length > SIZE_MAX - arena->length)',
                        body: ['return NULL;'],
                    },
                    'lm_arena_block *block = malloc(sizeof *block + length);',
                    { head: 'if (!block)', body: ['return NULL;'] },
                    'block->previous = arena->last;',
                    'arena->last = block;',
                    'arena->length += length;',
                    'return block->bytes;',
                ],
            },
            {
                signature: 'void lm_arena_reset(lm_arena *arena)',
                body: [
                    'while (arena->last) {',
                    '    lm_arena_block *previous = arena->last->previous;',
                    '    free(arena->last);',
                    '    arena->last = previous;',
                    '}',
                    'arena->length = 0;',
                ],
            },
            {
                signature: 'void lm_release_arena(void *context)',
                body: [
                    'lm_arena *arena = context;',
                    'if (arena) {',
                    '    lm_arena_reset(arena);',
                    '    free(arena);',
                    '}',
                ],
            },
            {
                signature: 'int lm_boundary_code_ok(const char *code)',
                body: [
                    { head: 'if (!code)', body: ['return 0;'] },
                    'return strcmp(code, "invalid-value") == 0 || strcmp(code, "host-fault") == 0 ||',
                    '    strcmp(code, "allocation") == 0 || strcmp(code, "panic") == 0 ||',
                    '    strcmp(code, "deferred-type-error") == 0 || strcmp(code, "lifecycle") == 0;',
                ],
            },
        );
    };
    // Arena and UTF-8 support are needed even when no signature mentions a string or bytes:
    // exported outcomes always use an arena, and host failure messages are validated.
    if (boundary) ensureArenaHelpers();
    let stringHelpers: { input: string; output: string } | undefined;
    const ensureStringHelpers = () => {
        if (stringHelpers) return stringHelpers;
        ensureArenaHelpers();
        const input = wireVar('lm_in_string_');
        const output = wireVar('lm_out_string_');
        boundaryHelperTaken.add(input);
        boundaryHelperTaken.add(output);
        declarations.push(
            `int ${input}(lm_view value, String *out);`,
            `int ${output}(String value, lm_view *out, lm_arena *arena);`,
        );
        refs.within(input, () =>
            boundaryHelpers.push({
                signature: `int ${input}(lm_view value, String *out)`,
                body: [
                    { head: 'if (!value.data && value.length)', body: ['return LM_CONV_INVALID;'] },
                    {
                        head: 'if (value.length > (uint64_t)SIZE_MAX)',
                        body: ['return LM_CONV_INVALID;'],
                    },
                    {
                        head: `if (!${use('lm_utf8_valid')}(value.data, value.length))`,
                        body: ['return LM_CONV_INVALID;'],
                    },
                    `*out = ${use('string_new')}((const char *)value.data, (size_t)value.length);`,
                    'return LM_CONV_OK;',
                ],
            }),
        );
        refs.within(output, () =>
            boundaryHelpers.push({
                signature: `int ${output}(String value, lm_view *out, lm_arena *arena)`,
                body: [
                    'size_t length = value ? value->length : 0;',
                    'const uint8_t *data = value ? value->bytes : NULL;',
                    {
                        head: `if (!${use('lm_utf8_valid')}(data, (uint64_t)length))`,
                        body: ['return LM_CONV_INVALID;'],
                    },
                    `unsigned char *copy = ${use('lm_arena_alloc')}(arena, length);`,
                    { head: 'if (length && !copy)', body: ['return LM_CONV_ALLOC;'] },
                    { head: 'if (length)', body: ['memcpy(copy, data, length);'] },
                    '*out = (lm_view){copy, (uint64_t)length};',
                    'return LM_CONV_OK;',
                ],
            }),
        );
        stringHelpers = { input, output };
        return stringHelpers;
    };
    let bytesHelpers: { input: string; output: string } | undefined;
    const ensureBytesHelpers = () => {
        if (bytesHelpers) return bytesHelpers;
        const layoutId = boundary?.bytesLayout;
        if (layoutId === undefined)
            return unsupported('Bytes conversion requires a Vector(U8) concrete layout');
        ensureArenaHelpers();
        const ctype = type(layoutId);
        const input = wireVar('lm_in_bytes_');
        const output = wireVar('lm_out_bytes_');
        boundaryHelperTaken.add(input);
        boundaryHelperTaken.add(output);
        declarations.push(
            `int ${input}(lm_view value, ${ctype} *out);`,
            `int ${output}(${ctype} value, lm_view *out, lm_arena *arena);`,
        );
        refs.within(input, () =>
            boundaryHelpers.push({
                signature: `int ${input}(lm_view value, ${ctype} *out)`,
                body: [
                    { head: 'if (!value.data && value.length)', body: ['return LM_CONV_INVALID;'] },
                    {
                        head: 'if (value.length > (uint64_t)SIZE_MAX)',
                        body: ['return LM_CONV_INVALID;'],
                    },
                    cc`*out = (${ctype}){0};`,
                    {
                        head: 'if (value.length)',
                        body: [
                            `uint8_t *elements = ${use('allocate_context')}((size_t)value.length);`,
                            'memcpy(elements, value.data, (size_t)value.length);',
                            'out->elements = elements;',
                            'out->length = (size_t)value.length;',
                            'out->capacity = (size_t)value.length;',
                        ],
                    },
                    'return LM_CONV_OK;',
                ],
            }),
        );
        refs.within(output, () =>
            boundaryHelpers.push({
                signature: `int ${output}(${ctype} value, lm_view *out, lm_arena *arena)`,
                body: [
                    'size_t length = value.length;',
                    `unsigned char *copy = ${use('lm_arena_alloc')}(arena, length);`,
                    { head: 'if (length && !copy)', body: ['return LM_CONV_ALLOC;'] },
                    { head: 'if (length)', body: ['memcpy(copy, value.elements, length);'] },
                    '*out = (lm_view){copy, (uint64_t)length};',
                    'return LM_CONV_OK;',
                ],
            }),
        );
        bytesHelpers = { input, output };
        return bytesHelpers;
    };
    /** The depth argument of a helper call (nothing when the plan does not involve recursion). */
    const da = (plan: WireValuePlan, depth = 'depth'): string =>
        wireDeep(plan) ? `, ${depth}` : '';
    /** The aggregate a `ref` names; its body is declared in the aggregate table. */
    const refTarget = (plan: Extract<WireValuePlan, { kind: 'ref' }>) =>
        boundary?.aggregates.find(
            (entry) => entry.kind === plan.target && entry.fingerprint === plan.fingerprint,
        ) ?? unsupported(`A reference to ${plan.fingerprint} has no declaration`);
    /**
     * A recursive reference held in a record field, union payload item or constructor slot is a
     * `const T *`: never NULL for a present value, and read only for the call. The helper checks
     * it, then converts the pointee with the target's own helper one level deeper. Output
     * allocates the pointee from the arena (aligned for any wire struct, zeroed), so releasing
     * the arena frees the whole tree.
     */
    const refHelper = (
        plan: Extract<WireValuePlan, { kind: 'ref' }>,
        layoutId: string,
        direction: 'in' | 'out',
    ): string => {
        const key = `ref:${direction}:${plan.fingerprint}:${layoutId}`;
        const cached = boundaryHelperNames.get(key);
        if (cached) return cached;
        const ctype = type(layoutId);
        const wtype = cWireType(plan);
        let name = `lm_${direction === 'in' ? 'from' : 'to'}_wire_ref_${plan.fingerprint}`;
        while (boundaryHelperTaken.has(name)) name += '_x';
        boundaryHelperTaken.add(name);
        boundaryHelperNames.set(key, name);
        const signature =
            direction === 'in'
                ? `int ${name}(const ${wtype} *value, ${ctype} *out, uint32_t depth)`
                : `int ${name}(${ctype} value, const ${wtype} **out, lm_arena *arena, uint32_t depth)`;
        declarations.push(signature + ';');
        const body: Statement[] = [];
        refs.within(name, () => {
            const child = wireHelper(refTarget(plan), layoutId, direction);
            if (direction === 'in') {
                body.push(
                    {
                        head: 'if (!value)',
                        body: [cc`*out = (${ctype}){0};`, 'return LM_CONV_INVALID;'],
                    },
                    cc`return ${use(child)}(*value, out, depth + 1);`,
                );
            } else {
                body.push(
                    '*out = NULL;',
                    cc`${wtype} *node = ${use('lm_arena_alloc')}(arena, sizeof *node);`,
                    { head: 'if (!node)', body: ['return LM_CONV_ALLOC;'] },
                    'memset(node, 0, sizeof *node);',
                    cc`int status = ${use(child)}(value, node, arena, depth + 1);`,
                    { head: 'if (status)', body: ['return status;'] },
                    '*out = node;',
                    'return LM_CONV_OK;',
                );
            }
        });
        boundaryHelpers.push({ signature, body });
        return name;
    };
    /** Generate (once) the wire<->concrete conversion for one plan at one concrete layout. */
    const wireHelper = (plan: WireValuePlan, layoutId: string, direction: 'in' | 'out'): string => {
        // Platform unions 04, stage 7: a recursive reference is a pointer slot onto its target.
        if (plan.kind === 'ref') return refHelper(plan, layoutId, direction);
        const key = `${direction}:${plan.fingerprint}:${layoutId}`;
        const cached = boundaryHelperNames.get(key);
        if (cached) return cached;
        const ctype = type(layoutId);
        const wtype = cWireType(plan);
        let name = `lm_${direction === 'in' ? 'from' : 'to'}_wire_${plan.fingerprint}`;
        while (boundaryHelperTaken.has(name)) name += '_x';
        boundaryHelperTaken.add(name);
        boundaryHelperNames.set(key, name);
        // A plan that involves recursion also takes the depth reached so far (a `ref` hop is one
        // level deeper); every other helper keeps its signature.
        const deepPlan = wireDeep(plan);
        const dp = deepPlan ? ', uint32_t depth' : '';
        const signature =
            direction === 'in'
                ? `int ${name}(${wtype} value, ${ctype} *out${dp})`
                : `int ${name}(${ctype} value, ${wtype} *out, lm_arena *arena${dp})`;
        declarations.push(signature + ';');
        // Keep -Wall -Werror happy for scalar cases that use neither parameter.
        const body: Statement[] =
            direction === 'in' ? ['(void)value;'] : ['(void)value;', '(void)arena;'];
        if (deepPlan) body.push('(void)depth;');
        // Every node of a type cycle is a level check: a value nested deeper than the cap (or a
        // host's cyclic pointer graph) is invalid instead of overflowing the stack.
        if ((plan.kind === 'record' || plan.kind === 'union') && plan.recursive)
            body.push({
                head: 'if (depth >= LM_WIRE_MAX_DEPTH)',
                body: [
                    direction === 'in' ? cc`*out = (${ctype}){0};` : cc`*out = (${wtype}){0};`,
                    'return LM_CONV_INVALID;',
                ],
            });
        refs.within(name, () => {
            const concreteLayout = layout(layoutId);
            // A resource is a one-case wrapper around its handle scalar, and a borrowed
            // `~Resource` is the ordinary lens struct. Both project to the wire handle here;
            // the concrete representation never escapes to the host.
            if (plan.kind === 'resource') {
                if (concreteLayout.kind === 'record') {
                    const read = concreteLayout.fields.find((field) => field.name === 'read');
                    const readLayout =
                        read && read.kind !== 'code' && read.kind !== 'tag'
                            ? read.layout
                            : undefined;
                    if (!readLayout) return unsupported('A resource borrow has no wire conversion');
                    if (direction === 'in') {
                        // Host-owned lending: the host passes a handle, the program sees the
                        // ordinary lens over a one-case resource cell that only this call can
                        // reach. The entry releases the cell as soon as the call returns.
                        const child = wireHelper(plan, readLayout, 'in');
                        const readType = type(readLayout);
                        body.push(
                            cc`${readType} *cell = ${use('allocate_context')}(sizeof *cell);`,
                            cc`int status = ${use(child)}(value, cell);`,
                            {
                                head: 'if (status)',
                                body: [`${use('release_context')}(cell);`, 'return status;'],
                            },
                            cc`*out = (${ctype}){0};`,
                            'out->read = cell;',
                            'return LM_CONV_OK;',
                        );
                        return;
                    }
                    const child = wireHelper(plan, readLayout, 'out');
                    body.push(
                        { head: 'if (!value.read)', body: ['return LM_CONV_INVALID;'] },
                        cc`return ${use(child)}(*value.read, out, arena);`,
                    );
                    return;
                }
                if (concreteLayout.kind === 'union' && concreteLayout.fields.length === 1) {
                    const tag = tagValue(layoutId, 0);
                    if (direction === 'in')
                        body.push(
                            cc`*out = (${ctype}){.tag = ${tag}, .as.v0 = value};`,
                            'return LM_CONV_OK;',
                        );
                    else
                        body.push(
                            {
                                head: `if (value.tag != ${tag})`,
                                body: ['return LM_CONV_INVALID;'],
                            },
                            '*out = value.as.v0;',
                            'return LM_CONV_OK;',
                        );
                    return;
                }
                return unsupported('A resource needs a one-case concrete layout');
            }
            // A list or vector. The wire form is an element array view (`data`, `length`); the
            // concrete form is a vector buffer or a boxed cons chain. Chains are built from the
            // back and walked forward in loops, never by recursion, so any length converts.
            if (plan.kind === 'list') {
                const wireElement = cWireType(plan.element);
                const invalid: Statement = 'return LM_CONV_INVALID;';
                // A `ref` element is stored in place in the array, not behind a pointer slot, so
                // the list converts it with the target's helper itself, one level deeper.
                const elementPlan =
                    plan.element.kind === 'ref' ? refTarget(plan.element) : plan.element;
                const elementDepth = plan.element.kind === 'ref' ? 'depth + 1' : 'depth';
                if (concreteLayout.kind === 'vector') {
                    const elementLayout = element(layoutId);
                    const elementType = type(elementLayout);
                    const helper = wireHelper(elementPlan, elementLayout, direction);
                    const s = wireVar('status');
                    if (direction === 'in') {
                        const elements = wireVar('elements');
                        const partial: Statement[] = [];
                        drop({ expression: cc`${elements}[j]`, layout: elementLayout }, partial);
                        body.push(
                            { head: 'if (!value.data && value.length)', body: [invalid] },
                            // Neither the host's array nor the copy can be that large.
                            {
                                head: `if (value.length > (uint64_t)(SIZE_MAX / sizeof(${wireElement})) || value.length > (uint64_t)(SIZE_MAX / sizeof(${elementType})))`,
                                body: [invalid],
                            },
                            cc`*out = (${ctype}){0};`,
                            { head: 'if (!value.length)', body: ['return LM_CONV_OK;'] },
                            cc`${elementType} *${elements} = ${use('allocate_context')}((size_t)value.length * sizeof *${elements});`,
                            {
                                head: 'for (size_t i = 0; i < (size_t)value.length; i++)',
                                body: [
                                    cc`int ${s} = ${use(helper)}(value.data[i], &${elements}[i]${da(elementPlan, elementDepth)});`,
                                    {
                                        head: `if (${s})`,
                                        body: [
                                            // The failing element released itself; free the
                                            // converted ones, then the buffer, exactly once.
                                            ...(partial.length
                                                ? [
                                                      {
                                                          head: 'for (size_t j = 0; j < i; j++)',
                                                          body: partial,
                                                      } satisfies Statement,
                                                  ]
                                                : []),
                                            cc`${use('release_context')}(${elements});`,
                                            cc`return ${s};`,
                                        ],
                                    },
                                ],
                            },
                            cc`out->elements = ${elements};`,
                            'out->length = (size_t)value.length;',
                            'out->capacity = (size_t)value.length;',
                            'return LM_CONV_OK;',
                        );
                    } else {
                        body.push(
                            cc`*out = (${wtype}){0};`,
                            { head: 'if (!value.length)', body: ['return LM_CONV_OK;'] },
                            {
                                head: `if (value.length > SIZE_MAX / sizeof(${wireElement}))`,
                                body: ['return LM_CONV_ALLOC;'],
                            },
                            cc`${wireElement} *data = ${use('lm_arena_alloc')}(arena, value.length * sizeof *data);`,
                            { head: 'if (!data)', body: ['return LM_CONV_ALLOC;'] },
                            {
                                head: 'for (size_t i = 0; i < value.length; i++)',
                                body: [
                                    cc`int ${s} = ${use(helper)}(value.elements[i], &data[i], arena${da(elementPlan, elementDepth)});`,
                                    { head: `if (${s})`, body: [cc`return ${s};`] },
                                ],
                            },
                            'out->data = data;',
                            'out->length = (uint64_t)value.length;',
                            'return LM_CONV_OK;',
                        );
                    }
                    return;
                }
                const getLayout = (id: string) => layouts.get(id);
                const cons = mapConcreteCase(getLayout, layoutId, {
                    name: 'cons',
                    payload: [0, 1],
                });
                const nil = mapConcreteCase(getLayout, layoutId, { name: 'nil', payload: [] });
                if (
                    concreteLayout.kind !== 'union' ||
                    !cons ||
                    !nil ||
                    cons.storage !== 'boxed' ||
                    !cons.payloadLayout ||
                    !cons.items[0]
                )
                    return unsupported('A wire list needs a vector or a boxed cons list layout');
                const headLayout = cons.items[0];
                const headType = type(headLayout);
                const cellType = type(cons.payloadLayout);
                const consTag = tagValue(layoutId, cons.index);
                const nilTag = tagValue(layoutId, nil.index);
                const consMember = `v${cons.index}`;
                const helper = wireHelper(elementPlan, headLayout, direction);
                const s = wireVar('status');
                const cell = wireVar('cell');
                if (direction === 'in') {
                    const list = wireVar('list');
                    const item = wireVar('item');
                    const next = wireVar('next');
                    const releaseHead: Statement[] = [];
                    drop({ expression: cc`${cell}->item0`, layout: headLayout }, releaseHead);
                    body.push(
                        { head: 'if (!value.data && value.length)', body: [invalid] },
                        {
                            head: `if (value.length > (uint64_t)(SIZE_MAX / sizeof(${wireElement})))`,
                            body: [invalid],
                        },
                        cc`${ctype} ${list} = (${ctype}){.tag = ${nilTag}};`,
                        {
                            head: 'for (uint64_t i = value.length; i > 0; i--)',
                            body: [
                                cc`${headType} ${item} = (${headType}){0};`,
                                cc`int ${s} = ${use(helper)}(value.data[i - 1], &${item}${da(elementPlan, elementDepth)});`,
                                {
                                    head: `if (${s})`,
                                    body: [
                                        // Release the chain built so far, one cell at a time.
                                        // Every cell is fresh and unshared.
                                        {
                                            head: `while (${list}.tag == ${consTag})`,
                                            body: [
                                                cc`${cellType} *${cell} = ${list}.as.${consMember};`,
                                                cc`${ctype} ${next} = ${cell}->item1;`,
                                                ...releaseHead,
                                                cc`${use('release_context')}(${cell});`,
                                                cc`${list} = ${next};`,
                                            ],
                                        },
                                        cc`return ${s};`,
                                    ],
                                },
                                cc`${cellType} *${cell} = ${use('allocate_context')}(sizeof *${cell});`,
                                cc`*${cell} = (${cellType}){.item0 = ${item}, .item1 = ${list}};`,
                                cc`${list} = (${ctype}){.tag = ${consTag}, .as.${consMember} = ${cell}};`,
                            ],
                        },
                        cc`*out = ${list};`,
                        'return LM_CONV_OK;',
                    );
                } else {
                    const cursor = wireVar('cursor');
                    const count = wireVar('count');
                    const data = wireVar('data');
                    body.push(
                        cc`*out = (${wtype}){0};`,
                        `size_t ${count} = 0;`,
                        cc`${ctype} ${cursor} = value;`,
                        {
                            head: `while (${cursor}.tag == ${consTag})`,
                            body: [
                                cc`${cellType} *${cell} = ${cursor}.as.${consMember};`,
                                { head: `if (!${cell})`, body: [invalid] },
                                `${count}++;`,
                                cc`${cursor} = ${cell}->item1;`,
                            ],
                        },
                        { head: `if (${cursor}.tag != ${nilTag})`, body: [invalid] },
                        { head: `if (!${count})`, body: ['return LM_CONV_OK;'] },
                        {
                            head: `if (${count} > SIZE_MAX / sizeof(${wireElement}))`,
                            body: ['return LM_CONV_ALLOC;'],
                        },
                        cc`${wireElement} *${data} = ${use('lm_arena_alloc')}(arena, ${count} * sizeof *${data});`,
                        { head: `if (!${data})`, body: ['return LM_CONV_ALLOC;'] },
                        cc`${cursor} = value;`,
                        {
                            head: `for (size_t i = 0; i < ${count}; i++)`,
                            body: [
                                cc`${cellType} *${cell} = ${cursor}.as.${consMember};`,
                                cc`int ${s} = ${use(helper)}(${cell}->item0, &${data}[i], arena${da(elementPlan, elementDepth)});`,
                                { head: `if (${s})`, body: [cc`return ${s};`] },
                                cc`${cursor} = ${cell}->item1;`,
                            ],
                        },
                        cc`out->data = ${data};`,
                        `out->length = (uint64_t)${count};`,
                        'return LM_CONV_OK;',
                    );
                }
                return;
            }
            // A structural union. Public cases (one-based, canonical order) and the compiler's
            // concrete cases are matched by NAME only; the wire tag is checked before the
            // selected payload member is read, and only the active payload is validated/copied.
            if (plan.kind === 'union') {
                if (concreteLayout.kind !== 'union')
                    return unsupported('A wire union needs a concrete union layout');
                const names = cUnionNames(plan);
                const fail: Statement =
                    direction === 'in' ? cc`*out = (${ctype}){0};` : cc`*out = (${wtype}){0};`;
                if (direction === 'out') body.push(fail);
                plan.cases.forEach((entry, caseIndex) => {
                    const wire = names.cases[caseIndex]!;
                    const mapped =
                        mapConcreteCase((id) => layouts.get(id), layoutId, entry) ??
                        unsupported(`Union case ${entry.name} has no concrete storage`);
                    const concreteTag = tagValue(layoutId, mapped.index);
                    const concreteMember = `v${mapped.index}`;
                    const arm: Statement[] = [];
                    const wireItem = (item: number) => `${wire.member}.${wire.items[item]}`;
                    const itemLayout = (item: number) =>
                        mapped.items[item] ??
                        unsupported(`Union case ${entry.name} lost a payload layout`);
                    if (direction === 'in') {
                        if (mapped.storage === 'none') {
                            arm.push(
                                cc`*out = (${ctype}){.tag = ${concreteTag}};`,
                                'return LM_CONV_OK;',
                            );
                        } else if (entry.payload.length === 1) {
                            const itemType = type(itemLayout(0));
                            const item = wireVar('payload');
                            const s = wireVar('status');
                            const helper = wireHelper(entry.payload[0]!, itemLayout(0), 'in');
                            arm.push(
                                cc`${itemType} ${item} = (${itemType}){0};`,
                                cc`int ${s} = ${use(helper)}(value.as.${wireItem(0)}, &${item}${da(entry.payload[0]!)});`,
                                { head: `if (${s})`, body: [cc`return ${s};`] },
                            );
                            if (mapped.storage === 'boxed') {
                                const box = wireVar('box');
                                arm.push(
                                    cc`${itemType} *${box} = ${use('allocate_context')}(sizeof *${box});`,
                                    cc`*${box} = ${item};`,
                                    cc`*out = (${ctype}){.tag = ${concreteTag}, .as.${concreteMember} = ${box}};`,
                                );
                            } else
                                arm.push(
                                    cc`*out = (${ctype}){.tag = ${concreteTag}, .as.${concreteMember} = ${item}};`,
                                );
                            arm.push('return LM_CONV_OK;');
                        } else {
                            const tupleLayout =
                                mapped.payloadLayout ??
                                unsupported(`Union case ${entry.name} lost its payload tuple`);
                            const tupleType = type(tupleLayout);
                            const tuple = wireVar('payload');
                            arm.push(cc`${tupleType} ${tuple} = (${tupleType}){0};`);
                            entry.payload.forEach((payload, item) => {
                                const s = wireVar('status');
                                const helper = wireHelper(payload, itemLayout(item), 'in');
                                const cleanup: Statement[] = [];
                                // Release what earlier items allocated; the failing item cleans
                                // up after itself and leaves its slot zero.
                                for (let done = 0; done < item; done++)
                                    drop(
                                        {
                                            expression: cc`${tuple}.item${done}`,
                                            layout: itemLayout(done),
                                        },
                                        cleanup,
                                    );
                                arm.push(
                                    cc`int ${s} = ${use(helper)}(value.as.${wireItem(item)}, &${tuple}.item${item}${da(payload)});`,
                                    { head: `if (${s})`, body: [...cleanup, cc`return ${s};`] },
                                );
                            });
                            if (mapped.storage === 'boxed') {
                                const box = wireVar('box');
                                arm.push(
                                    cc`${tupleType} *${box} = ${use('allocate_context')}(sizeof *${box});`,
                                    cc`*${box} = ${tuple};`,
                                    cc`*out = (${ctype}){.tag = ${concreteTag}, .as.${concreteMember} = ${box}};`,
                                );
                            } else
                                arm.push(
                                    cc`*out = (${ctype}){.tag = ${concreteTag}, .as.${concreteMember} = ${tuple}};`,
                                );
                            arm.push('return LM_CONV_OK;');
                        }
                        body.push({ head: `if (value.tag == ${wire.tag})`, body: arm });
                    } else {
                        if (mapped.storage !== 'none') {
                            if (mapped.storage === 'boxed')
                                arm.push({
                                    head: `if (!value.as.${concreteMember})`,
                                    body: [fail, 'return LM_CONV_INVALID;'],
                                });
                            entry.payload.forEach((payload, item) => {
                                const s = wireVar('status');
                                const helper = wireHelper(payload, itemLayout(item), 'out');
                                const source =
                                    entry.payload.length === 1
                                        ? mapped.storage === 'boxed'
                                            ? `*value.as.${concreteMember}`
                                            : `value.as.${concreteMember}`
                                        : mapped.storage === 'boxed'
                                          ? `value.as.${concreteMember}->item${item}`
                                          : `value.as.${concreteMember}.item${item}`;
                                arm.push(
                                    cc`int ${s} = ${use(helper)}(${source}, &out->as.${wireItem(item)}, arena${da(payload)});`,
                                    { head: `if (${s})`, body: [fail, cc`return ${s};`] },
                                );
                            });
                        }
                        arm.push(`out->tag = ${wire.tag};`, 'return LM_CONV_OK;');
                        body.push({ head: `if (value.tag == ${concreteTag})`, body: arm });
                    }
                });
                // A zero, out-of-range or unknown tag: nothing was read from the payload.
                body.push(fail, 'return LM_CONV_INVALID;');
                return;
            }
            // A nominal record whose variant mentions another nominal type is boxed behind a
            // one-case union. Unwrap (and re-wrap on input) around the record conversion.
            if (
                plan.kind === 'record' &&
                concreteLayout.kind === 'union' &&
                concreteLayout.fields.length === 1 &&
                concreteLayout.fields[0]!.kind !== 'code' &&
                concreteLayout.fields[0]!.kind !== 'tag' &&
                concreteLayout.fields[0]!.layout
            ) {
                const variant = concreteLayout.fields[0]!;
                const boxed = variant.kind === 'pointer';
                const payload = variant.layout!;
                const payloadType = type(payload);
                const tag = tagValue(layoutId, 0);
                const child = wireHelper(plan, payload, direction);
                if (direction === 'in') {
                    const value0 = wireVar('payload');
                    const s = wireVar('status');
                    body.push(cc`${payloadType} ${value0} = (${payloadType}){0};`);
                    body.push(cc`int ${s} = ${use(child)}(value, &${value0}${da(plan)});`);
                    // The child releases its own partial value on failure.
                    body.push({ head: `if (${s})`, body: [cc`return ${s};`] });
                    if (boxed) {
                        const box = wireVar('box');
                        body.push(
                            cc`${payloadType} *${box} = ${use('allocate_context')}(sizeof *${box});`,
                            cc`*${box} = ${value0};`,
                            cc`*out = (${ctype}){.tag = ${tag}, .as.v0 = ${box}};`,
                        );
                    } else {
                        body.push(cc`*out = (${ctype}){.tag = ${tag}, .as.v0 = ${value0}};`);
                    }
                    body.push('return LM_CONV_OK;');
                } else {
                    const value0 = wireVar('payload');
                    body.push({
                        head: `if (value.tag != ${tag})`,
                        body: ['return LM_CONV_INVALID;'],
                    });
                    if (boxed)
                        body.push(
                            { head: 'if (!value.as.v0)', body: ['return LM_CONV_INVALID;'] },
                            cc`${payloadType} ${value0} = *value.as.v0;`,
                        );
                    else body.push(cc`${payloadType} ${value0} = value.as.v0;`);
                    body.push(cc`return ${use(child)}(${value0}, out, arena${da(plan)});`);
                }
                return;
            }
            if (plan.kind === 'record') {
                const concrete = layout(layoutId);
                if (concrete.kind === 'unit' || plan.fields.length === 0) {
                    // An empty record erases to the unit layout; the wire struct's reserved
                    // byte must be zero and carries no language data.
                    if (direction === 'in')
                        body.push(
                            {
                                head: 'if (value.reserved != 0)',
                                body: ['return LM_CONV_INVALID;'],
                            },
                            cc`*out = (${ctype}){0};`,
                            'return LM_CONV_OK;',
                        );
                    else body.push(cc`*out = (${wtype}){0};`, 'return LM_CONV_OK;');
                    return;
                }
                if (concrete.kind !== 'record')
                    unsupported('Wire record conversion needs a concrete record layout');
                if (direction === 'in') {
                    body.push(cc`*out = (${ctype}){0};`);
                    // A failed conversion releases its own partial value and leaves its slot
                    // zero, which is not necessarily a droppable value (a zero union may name a
                    // boxed case). So cleanup releases exactly the fields already converted.
                    const completed: { index: number; layout: string }[] = [];
                    for (const field of plan.fields) {
                        const child = concrete.fields[field.concreteIndex];
                        if (!child || child.kind !== 'value')
                            return unsupported('Wire record field has no concrete value storage');
                        const helper = wireHelper(field.plan, child.layout, 'in');
                        const s = wireVar('status');
                        const failWith: Statement[] = [];
                        for (const done of completed)
                            drop(
                                { expression: cc`out->item${done.index}`, layout: done.layout },
                                failWith,
                            );
                        failWith.push(cc`*out = (${ctype}){0};`);
                        body.push(
                            cc`int ${s} = ${use(helper)}(value.${cWireField(field)}, &out->item${field.concreteIndex}${da(field.plan)});`,
                            { head: `if (${s})`, body: [...failWith, cc`return ${s};`] },
                        );
                        completed.push({ index: field.concreteIndex, layout: child.layout });
                    }
                    body.push('return LM_CONV_OK;');
                } else {
                    body.push(cc`*out = (${wtype}){0};`);
                    for (const field of plan.fields) {
                        const child = concrete.fields[field.concreteIndex];
                        if (!child || child.kind !== 'value')
                            return unsupported('Wire record field has no concrete value storage');
                        const helper = wireHelper(field.plan, child.layout, 'out');
                        const s = wireVar('status');
                        body.push(
                            cc`int ${s} = ${use(helper)}(value.item${field.concreteIndex}, &out->${cWireField(field)}, arena${da(field.plan)});`,
                            { head: `if (${s})`, body: [cc`return ${s};`] },
                        );
                    }
                    body.push('return LM_CONV_OK;');
                }
            } else if (plan.kind === 'unit') {
                if (direction === 'in')
                    body.push(
                        { head: 'if (value != 0)', body: ['return LM_CONV_INVALID;'] },
                        cc`*out = (${ctype}){0};`,
                        'return LM_CONV_OK;',
                    );
                else body.push('*out = 0;', 'return LM_CONV_OK;');
            } else if (plan.kind === 'bool') {
                if (direction === 'in')
                    body.push(
                        { head: 'if (value > 1)', body: ['return LM_CONV_INVALID;'] },
                        '*out = value != 0;',
                        'return LM_CONV_OK;',
                    );
                else body.push('*out = value ? 1 : 0;', 'return LM_CONV_OK;');
            } else if (plan.kind === 'string') {
                const helpers = ensureStringHelpers();
                body.push(
                    direction === 'in'
                        ? cc`return ${use(helpers.input)}(value, out);`
                        : cc`return ${use(helpers.output)}(value, out, arena);`,
                );
            } else if (plan.kind === 'bytes') {
                const helpers = ensureBytesHelpers();
                body.push(
                    direction === 'in'
                        ? cc`return ${use(helpers.input)}(value, out);`
                        : cc`return ${use(helpers.output)}(value, out, arena);`,
                );
            } else if (direction === 'in') {
                body.push('*out = value;', 'return LM_CONV_OK;');
            } else {
                body.push('*out = value;', 'return LM_CONV_OK;');
            }
        });
        boundaryHelpers.push({ signature, body });
        return name;
    };
    /** The payload shape of one checked-error case in the concrete union layout. */
    const errorPayload = (errorLayout: string, caseName: string) => {
        const union = layout(errorLayout);
        const index = union.fields.findIndex((field) => field.name === caseName);
        if (index < 0) return undefined;
        const variant = union.fields[index]!;
        if (variant.kind !== 'value' && variant.kind !== 'pointer') return undefined;
        if (!variant.layout) return undefined;
        return {
            index,
            layout: variant.layout,
            tag: tagValue(errorLayout, index),
            boxed: variant.kind === 'pointer',
        };
    };
    const emitHostWrapper = (w: Extract<ConcreteProgram['wrappers'][number], { kind: 'host' }>) => {
        if (!boundary) return;
        const plan =
            boundary.hosts.find((entry) => entry.definition === w.definition) ??
            unsupported(`Missing host plan for ${w.definition}`);
        const abi = program.abis.find((entry) => entry.id === w.abi)!;
        const name = cText`native${nativeCodes.size}`;
        nativeCodes.set(w.id, name);
        // Unnamed, so always printed: whatever it mentions is kept.
        refs.roots.add(name);
        refs.within(name, () => {
            const signature = cText`${returns(abi)} ${name}(void *environment${abi.arguments.map((id, i) => cText`, ${type(id)} arg${i}`).join('')})`;
            declarations.push(signature + ';');
            const body: Statement[] = [
                '(void)environment;',
                ...abi.arguments.map((_, i) => cc`(void)arg${i};`),
                'lm_instance *instance = lm_current();',
                {
                    head: 'if (!instance)',
                    body: ['lm_boundary_fail("host-fault", "no current instance");'],
                },
                'lm_arena inputs = {0};',
            ];
            const args: Statement[] = [];
            plan.signature.parameters.forEach((parameter, index) => {
                const wire = cWireType(parameter);
                const value = wireVar('wire');
                const helper = wireHelper(parameter, abi.arguments[index]!, 'out');
                const s = wireVar('status');
                body.push(cc`${wire} ${value} = (${wire}){0};`);
                body.push(
                    cc`int ${s} = ${use(helper)}(arg${index}, &${value}, &inputs${da(parameter, '0')});`,
                    {
                        head: `if (${s})`,
                        body: [
                            'lm_arena_reset(&inputs);',
                            cc`lm_boundary_fail(${`${s} == LM_CONV_ALLOC ? "allocation" : "invalid-value"`}, "invalid operation argument");`,
                        ],
                    },
                );
                if (parameter.kind === 'unit') {
                    // A unit parameter carries no payload at all.
                } else if (parameter.kind === 'record' || parameter.kind === 'union')
                    args.push(cc`, &${value}`);
                else args.push(cc`, ${value}`);
            });
            const outcome = wireVar('outcome');
            const status = wireVar('status');
            body.push(
                cc`${plan.outcomeType} ${outcome} = {0};`,
                cc`lm_status ${status} = instance->host.${plan.symbol}(instance->host.context${joinCode(args, '')}, &${outcome});`,
                'lm_arena_reset(&inputs);',
            );
            const resultType = type(abi.result);
            const result = wireVar('result');
            const releaseOutcome: Statement = cc`if (${outcome}.owner.release) ${outcome}.owner.release(${outcome}.owner.context);`;
            const failHost = (_code: string): Statement[] => [
                {
                    head: `if (${status} == LM_STATUS_FATAL)`,
                    body: [
                        `lm_boundary_host_fail(${outcome}.as.failure.code, ${outcome}.as.failure.message, ${outcome}.owner);`,
                    ],
                },
                releaseOutcome,
                cc`lm_boundary_fail("invalid-value", "invalid host outcome status");`,
            ];
            body.push({
                head: `if (${status} != ${outcome}.status)`,
                body: [
                    releaseOutcome,
                    'lm_boundary_fail("invalid-value", "inconsistent host outcome status");',
                ],
            });
            if (abi.error) {
                const errorType = type(abi.error);
                const err = wireVar('error');
                const arms: Statement[] = [];
                plan.signature.errors.cases.forEach((entry) => {
                    const concrete = errorPayload(abi.error!, entry.name);
                    if (!concrete) return;
                    const arm: Statement[] = [cc`${err}.tag = ${concrete.tag};`];
                    const box = concrete.boxed ? wireVar('errorBox') : undefined;
                    if (box)
                        arm.push(
                            cc`${type(concrete.layout)} *${box} = ${use('allocate_context')}(sizeof *${box});`,
                            cc`*${box} = (${type(concrete.layout)}){0};`,
                            cc`${err}.as.v${concrete.index} = ${box};`,
                        );
                    entry.payload.forEach((payload, item) => {
                        const payloadLayout =
                            entry.payload.length === 1
                                ? concrete.layout
                                : (
                                      layout(concrete.layout).fields[item] as
                                          | { layout?: string }
                                          | undefined
                                  )?.layout;
                        if (!payloadLayout) return;
                        const helper = wireHelper(payload, payloadLayout, 'in');
                        const s = wireVar('status');
                        const target = box
                            ? entry.payload.length === 1
                                ? cc`*${box}`
                                : cc`${box}->item${item}`
                            : entry.payload.length === 1
                              ? cc`${err}.as.v${concrete.index}`
                              : cc`${err}.as.v${concrete.index}.item${item}`;
                        arm.push(
                            cc`int ${s} = ${use(helper)}(${outcome}.as.declared.error.as.c${entry.discriminator}.v${item}, &${target}${da(payload, '0')});`,
                            {
                                head: `if (${s})`,
                                body: [
                                    releaseOutcome,
                                    cc`lm_boundary_fail(${`${s} == LM_CONV_ALLOC ? "allocation" : "invalid-value"`}, "invalid declared error");`,
                                ],
                            },
                        );
                    });
                    arm.push(
                        releaseOutcome,
                        cc`return (${returns(abi)}){.failed = true, .as.error = ${err}};`,
                    );
                    arms.push({
                        head: `if (${outcome}.as.declared.error.tag == ${entry.discriminator})`,
                        body: arm,
                    });
                });
                body.push(
                    cc`${errorType} ${err} = (${errorType}){0};`,
                    {
                        head: `if (${outcome}.status == LM_STATUS_OK)`,
                        body: [
                            cc`${resultType} ${result};`,
                            ...(() => {
                                const helper = wireHelper(plan.signature.result, abi.result, 'in');
                                const s = wireVar('status');
                                return [
                                    cc`int ${s} = ${use(helper)}(${outcome}.as.ok.value, &${result}${da(plan.signature.result, '0')});`,
                                    {
                                        head: `if (${s})`,
                                        body: [
                                            releaseOutcome,
                                            cc`lm_boundary_fail(${`${s} == LM_CONV_ALLOC ? "allocation" : "invalid-value"`}, "invalid host result");`,
                                        ],
                                    },
                                    releaseOutcome,
                                    cc`return (${returns(abi)}){.failed = false, .as.ok = ${result}};`,
                                ];
                            })(),
                        ],
                    },
                    {
                        head: `if (${outcome}.status == LM_STATUS_DECLARED_ERROR)`,
                        body: [
                            ...arms,
                            releaseOutcome,
                            cc`lm_boundary_fail("invalid-value", "invalid declared error tag");`,
                        ],
                    },
                    {
                        head: 'else',
                        body: failHost('host-fault'),
                    },
                    cc`return (${returns(abi)}){.failed = true, .as.error = ${err}};`,
                );
            } else {
                body.push(
                    {
                        head: `if (${status} != LM_STATUS_OK)`,
                        body: failHost('host-fault'),
                    },
                    cc`${resultType} ${result};`,
                    ...(() => {
                        const helper = wireHelper(plan.signature.result, abi.result, 'in');
                        const s = wireVar('status');
                        return [
                            cc`int ${s} = ${use(helper)}(${outcome}.as.ok.value, &${result}${da(plan.signature.result, '0')});`,
                            {
                                head: `if (${s})`,
                                body: [
                                    releaseOutcome,
                                    cc`lm_boundary_fail(${`${s} == LM_CONV_ALLOC ? "allocation" : "invalid-value"`}, "invalid host result");`,
                                ],
                            },
                            releaseOutcome,
                            cc`return ${result};`,
                        ];
                    })(),
                );
            }
            boundaryHelpers.push({ signature, body });
        });
    };
    const emitBoundaryExport = (entry: CBoundaryExportPlan) => {
        if (!boundary) return;
        const code =
            program.code.find((candidate) => candidate.id === program.entries[entry.entry]) ??
            unsupported('Missing exported entry code');
        const abi = program.abis.find((candidate) => candidate.id === code.abi)!;
        const symbol = entry.symbol;
        refs.use(symbol);
        refs.within(symbol, () => {
            const argsParameter = entry.argsType ? `const ${entry.argsType} *args, ` : '';
            const signature = `lm_status ${symbol}(lm_instance *instance, ${argsParameter}${entry.outcomeType} *out)`;
            declarations.push(signature + ';');
            const body: Statement[] = [
                { head: 'if (!out)', body: ['return LM_STATUS_FATAL;'] },
                cc`*out = (${entry.outcomeType}){0};`,
                {
                    head: 'if (!instance)',
                    body: [
                        cc`out->status = LM_STATUS_LIFECYCLE_ERROR;`,
                        `out->as.failure = (lm_failure){"lifecycle", "null instance"};`,
                        'return LM_STATUS_LIFECYCLE_ERROR;',
                    ],
                },
                {
                    head: 'if (!lm_enter(instance))',
                    body: [
                        cc`out->status = LM_STATUS_LIFECYCLE_ERROR;`,
                        `out->as.failure = (lm_failure){"lifecycle", "entry is not available"};`,
                        'return LM_STATUS_LIFECYCLE_ERROR;',
                    ],
                },
                'lm_instance *previous_instance = lm_current();',
                'lm_set_current(instance);',
                'jmp_buf jump;',
                'instance->jump = &jump;',
                {
                    head: 'if (setjmp(jump))',
                    body: [
                        'instance->jump = NULL;',
                        'lm_set_current(previous_instance);',
                        'lm_complete(instance, 1);',
                        cc`out->status = LM_STATUS_FATAL;`,
                        'out->as.failure = instance->pending;',
                        'out->owner = (lm_owner){instance->failure_message, free};',
                        'instance->failure_message = NULL;',
                        'return LM_STATUS_FATAL;',
                    ],
                },
            ];
            if (entry.argsType)
                body.push({
                    head: 'if (!args)',
                    body: ['lm_boundary_fail("invalid-value", "null entry arguments");'],
                });
            const concreteArgs: Statement[] = [];
            const callArgs: string[] = [];
            /** Lens cells made for borrowed resource parameters; released once the call returns. */
            const borrowedCells: string[] = [];
            entry.signature.parameters.forEach((parameter, index) => {
                const layoutId = abi.arguments[index]!;
                const value = wireVar('argument');
                const helper = wireHelper(parameter, layoutId, 'in');
                const s = wireVar('status');
                body.push(cc`${type(layoutId)} ${value} = (${type(layoutId)}){0};`);
                if (entry.argsType) {
                    body.push(
                        cc`int ${s} = ${use(helper)}(args->a${index}, &${value}${da(parameter, '0')});`,
                        {
                            head: `if (${s})`,
                            body: [
                                cc`lm_boundary_fail(${`${s} == LM_CONV_ALLOC ? "allocation" : "invalid-value"`}, "invalid entry argument");`,
                            ],
                        },
                    );
                } else unsupported('Parameter without an argument struct');
                callArgs.push(value);
                if (parameter.kind === 'resource') borrowedCells.push(value);
            });
            const raised = wireVar('raised');
            const call = cc`${use(codes.get(code.id)!)}(NULL${callArgs.map((a) => cc`, ${a}`).join('')})`;
            const finish = (statusExpr: string): Statement[] => [
                'instance->jump = NULL;',
                'lm_set_current(previous_instance);',
                cc`lm_complete(instance, ${statusExpr} == LM_STATUS_FATAL);`,
                cc`return ${statusExpr};`,
            ];
            const arena = wireVar('arena');
            const allocateArena: Statement[] = [
                `lm_arena *${arena} = malloc(sizeof *${arena});`,
                {
                    head: `if (!${arena})`,
                    body: ['lm_boundary_fail("allocation", "output arena allocation failed");'],
                },
                cc`*${arena} = (lm_arena){0};`,
            ];
            const releaseBorrows = borrowedCells.map(
                (cell) => cc`${use('release_context')}(${cell}.read);`,
            );
            if (abi.error) {
                const err = wireVar('error');
                body.push(cc`${returns(abi)} ${raised} = ${call};`, ...releaseBorrows);
                const arms: Statement[] = [];
                entry.signature.errors.cases.forEach((casePlan) => {
                    const concrete = errorPayload(abi.error!, casePlan.name);
                    if (!concrete) return;
                    const arm: Statement[] = [
                        ...allocateArena,
                        `out->as.declared.error.tag = ${casePlan.discriminator};`,
                    ];
                    if (concrete.boxed)
                        arm.push({
                            head: `if (!${raised}.as.error.as.v${concrete.index})`,
                            body: [
                                `lm_release_arena(${arena});`,
                                'lm_boundary_fail("invalid-value", "null declared error payload");',
                            ],
                        });
                    casePlan.payload.forEach((payload, item) => {
                        const payloadLayout =
                            casePlan.payload.length === 1
                                ? concrete.layout
                                : (
                                      layout(concrete.layout).fields[item] as
                                          | { layout?: string }
                                          | undefined
                                  )?.layout;
                        if (!payloadLayout) return;
                        const helper = wireHelper(payload, payloadLayout, 'out');
                        const s = wireVar('status');
                        const source = concrete.boxed
                            ? casePlan.payload.length === 1
                                ? cc`*${raised}.as.error.as.v${concrete.index}`
                                : cc`${raised}.as.error.as.v${concrete.index}->item${item}`
                            : casePlan.payload.length === 1
                              ? cc`${raised}.as.error.as.v${concrete.index}`
                              : cc`${raised}.as.error.as.v${concrete.index}.item${item}`;
                        arm.push(
                            cc`int ${s} = ${use(helper)}(${source}, &out->as.declared.error.as.c${casePlan.discriminator}.v${item}, ${arena}${da(payload, '0')});`,
                            {
                                head: `if (${s})`,
                                body: [
                                    cc`${use('lm_release_arena')}(${arena});`,
                                    cc`lm_boundary_fail(${`${s} == LM_CONV_ALLOC ? "allocation" : "invalid-value"`}, "invalid declared error");`,
                                ],
                            },
                        );
                    });
                    arm.push(
                        `out->status = LM_STATUS_DECLARED_ERROR;`,
                        `out->owner.context = ${arena};`,
                        `out->owner.release = lm_release_arena;`,
                        ...finish('LM_STATUS_DECLARED_ERROR'),
                    );
                    arms.push({
                        head: `if (${raised}.as.error.tag == ${concrete.tag})`,
                        body: arm,
                    });
                });
                body.push(
                    {
                        head: `if (${raised}.failed)`,
                        body: [
                            ...arms,
                            'lm_boundary_fail("invalid-value", "unknown declared error tag");',
                        ],
                    },
                    ...allocateArena,
                    cc`${type(abi.result)} ${err} = ${raised}.as.ok;`,
                );
                const helper = wireHelper(entry.signature.result, abi.result, 'out');
                const s = wireVar('status');
                body.push(
                    cc`int ${s} = ${use(helper)}(${err}, &out->as.ok.value, ${arena}${da(entry.signature.result, '0')});`,
                    {
                        head: `if (${s})`,
                        body: [
                            cc`${use('lm_release_arena')}(${arena});`,
                            cc`lm_boundary_fail(${`${s} == LM_CONV_ALLOC ? "allocation" : "invalid-value"`}, "invalid entry result");`,
                        ],
                    },
                    `out->status = LM_STATUS_OK;`,
                    `out->owner.context = ${arena};`,
                    `out->owner.release = lm_release_arena;`,
                    ...finish('LM_STATUS_OK'),
                );
            } else {
                body.push(
                    cc`${type(abi.result)} ${raised} = ${call};`,
                    ...releaseBorrows,
                    ...allocateArena,
                );
                const helper = wireHelper(entry.signature.result, abi.result, 'out');
                const s = wireVar('status');
                body.push(
                    cc`int ${s} = ${use(helper)}(${raised}, &out->as.ok.value, ${arena}${da(entry.signature.result, '0')});`,
                    {
                        head: `if (${s})`,
                        body: [
                            cc`${use('lm_release_arena')}(${arena});`,
                            cc`lm_boundary_fail(${`${s} == LM_CONV_ALLOC ? "allocation" : "invalid-value"`}, "invalid entry result");`,
                        ],
                    },
                    `out->status = LM_STATUS_OK;`,
                    `out->owner.context = ${arena};`,
                    `out->owner.release = lm_release_arena;`,
                    ...finish('LM_STATUS_OK'),
                );
            }
            boundaryHelpers.push({ name: symbol, signature, body });
        });
    };
    const nativeCodes = new Map<string, string>();
    return { wireHelper, emitBoundaryExport, emitHostWrapper, boundaryHelpers, nativeCodes };
}
