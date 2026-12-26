// Labels and fields: the checks at generation time (labels.ts), what the emitter prints for them, and
// that the Laminar grammar labels what the highlight captures need.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { laminarCaptures } from '../../highlight-metadata.ts';
import type { Pat } from '../../grammar-lexer.ts';
import laminarEditor from '../../../src/frontend/laminar-editor.ts';
import { syntax as laminarSyntax } from '../../../src/frontend/laminar-syntax.ts';
import type { EditorMetadata } from './emit.ts';
import { laminarCstPath, loadGenerated } from './laminar-build.ts';
import { loweredLaminar } from './laminar-parity.ts';
import { cst } from './lower-fixtures.ts';
import { emitCst } from './make.ts';
import { dropSubsumed } from './subsume.ts';
import { treeText } from './tree-text.ts';

const meta: EditorMetadata = { name: 'labels', entry: 'Top', docComment: null, conflicts: [] };
const emit = (rules: Record<string, string[]>, more: Partial<EditorMetadata> = {}) =>
    emitCst(cst(rules), { ...meta, ...more });

describe('a label that can never appear is an error', () => {
    test('when an earlier alternative covers it', () => {
        expect(() => emit({ Top: ['@list ["(," ...xs:id]', '@unit ["("]'] })).toThrow(
            '@unit on alternative 1 of Top: alternative 0 (@list) matches everything that it does and comes first',
        );
        // The label of the covering alternative is not needed for the report.
        expect(() => emit({ Top: ['["(," ...xs:id]', '@unit ["("]'] })).toThrow(
            '@unit on alternative 1 of Top: alternative 0 matches',
        );
    });

    test('when the alternative matches nothing', () => {
        expect(() => emit({ Top: ['x:id', '@one [" " x:id]'] })).toThrow(
            /@one on alternative 1 of Top: it matches nothing here: a list holds two entries/,
        );
        expect(() => emit({ Top: ['x:id'], Unused: ['@never x:id'] })).toThrow(
            '@never on alternative 0 of Unused: the entry does not reach it',
        );
    });
});

describe('an alternative that the metadata calls refused', () => {
    const rules = { Top: ['x:id', '@bad [" " "no" x:id]', '@good [" " "yes" x:id]'] };

    test('is left out of the parser, and its label is no error', () => {
        const all = emit(rules);
        expect(all.nodes.map((node) => node.label)).toEqual(['bad', 'good']);
        const { nodes, alternatives, grammarJs } = emit(rules, { refused: ['Top#bad'] });
        expect(nodes.map((node) => node.label)).toEqual(['good']);
        // The others keep their positions.
        expect([...alternatives]).toEqual(['Top#0', 'Top#2']);
        expect(grammarJs).not.toContain('"no"');
    });

    test('has to exist, and to be named by its label', () => {
        for (const key of ['Top#gone', 'None#bad', 'Top#1', 'Top'])
            expect(() => emit(rules, { refused: [key] })).toThrow(
                `refused ${key} names no labelled alternative of the grammar`,
            );
    });
});

describe('alternatives that share a label agree on their fields', () => {
    const rules = (second: string): Record<string, string[]> => ({
        Top: ['e:E', 'p:P'],
        E: ['@arm [" " "a" body:X]', `@arm [" " "b" body:${second}]`],
        X: ['@num x:re"^[0-9]+$"', '@neg ["" "-" x:id]'],
        // Only in the grammar when E needs it, since a label that is never reached is an error.
        ...(second === 'N' && { N: ['@num x:re"^[0-9]+$"'] }),
        P: ['@pat ["" "~" x:id]', '@num x:re"^[0-9]+$"'],
    });

    test('a field that holds a part of what the other does is fine', () => {
        const { nodes } = emit(rules('N'));
        expect(nodes.find((node) => node.label === 'arm')).toEqual({
            label: 'arm',
            from: ['E#0', 'E#1'],
            fields: { body: ['neg', 'num'] },
        });
    });

    test('a field that holds something else is refused, with both sides', () => {
        expect(() => emit(rules('P'))).toThrow(
            'field body of @arm: only E#0 can hold neg, and only E#1 can hold pat',
        );
    });

    test('unless the metadata says that the rules are one kind', () => {
        const { nodes } = emit(rules('P'), { kinds: { expression: ['X', 'P'] } });
        expect(nodes.find((node) => node.label === 'arm')!.fields).toEqual({
            body: ['<expression>'],
        });
        expect(() => emit(rules('P'), { kinds: { expression: ['Gone'] } })).toThrow(
            'the kind expression names Gone, which is not a rule',
        );
    });
});

describe('what is printed', () => {
    const load = async (name: string, rules: Record<string, string[]>) =>
        (await loadGenerated({ name: `labels-${name}`, cst: cst(rules), meta })).parser;
    const show = (parser: Awaited<ReturnType<typeof load>>, text: string) => {
        const { rootNode } = parser.parse(text)!;
        expect(rootNode.hasError).toBe(false);
        return treeText(rootNode).replace(/\s+/g, ' ');
    };

    test('labelled alternatives are nodes with fields, and the others add neither', async () => {
        const parser = await load('nodes', {
            Top: ['@call ["" fn:id args:Args]', '[" " "say" what:Args]', 'x:id'],
            Args: ['@args ["(," ...items:Item]'],
            Item: ['inner:id', '@named [":" name:id value:id]'],
        });
        expect(show(parser, 'f(a, b: c)')).toBe(
            '(source_file (call fn: (other_identifier "f") args: (args ' +
                'items: (other_identifier "a") ' +
                'items: (named name: (other_identifier "b") value: (other_identifier "c")))))',
        );
        // `what` and `inner` are bindings of alternatives without a label.
        expect(show(parser, 'say (a)')).toBe('(source_file (args items: (other_identifier "a")))');
    });

    test('a run of parts gives its field to the first part too', async () => {
        const parser = await load('runs', {
            Top: ['@path ["" ...parts:**Part]'],
            Part: ['["" "." name:id]', '["" name:id]'],
        });
        expect(show(parser, 'a.b')).toBe(
            '(source_file (path parts: (other_identifier "a") parts: "." parts: (other_identifier "b")))',
        );
    });

    test('the label of a part of a string names the interpolation', async () => {
        const parser = await load('string', {
            Top: ['@string ["\\"" head:chars ...rest:**Part]'],
            Part: ['@interpolation ["\\"" value:Code tail:chars]'],
            Code: ['x:id'],
        });
        expect(show(parser, '"a${b}c"')).toBe(
            '(source_file (string head: (string_content "a") ' +
                'rest: (interpolation value: (other_identifier "b")) rest: (string_content "c")))',
        );
    });

    test('narrowing an alternative keeps its bindings', () => {
        // The second alternative no longer takes an upper-case name, and `name` is still its field.
        const { grammarJs, nodes } = emit({
            Top: ['@upper ["" "." name:re"^[A-Z]"]', '@any ["" "." name:id]'],
        });
        expect(grammarJs).toMatch(/_Top_any: .*field\("name", \$\.other_identifier\)/);
        expect(nodes.map((node) => Object.keys(node.fields))).toEqual([['name'], ['name']]);
    });

    test('a label cannot be the name of a token', () => {
        expect(() => emit({ Top: ['@operator [" " x:id "+" y:id]'] })).toThrow(
            'the label @operator (Top#0) is the name of a token',
        );
    });

    test('a priority uses the label, and says so when it is given the position', () => {
        const rules = { Top: ['x:id', '@sum [" " x:id "+" y:id]'] };
        expect(emit(rules, { priorities: { 'Top#sum': 500 } }).grammarJs).toContain(
            'prec.dynamic(490, seq(field("x"',
        );
        expect(() => emit(rules, { priorities: { 'Top#1': 500 } })).toThrow(
            'priority Top#1 names an alternative with a label; write Top#sum',
        );
        expect(() => emit(rules, { priorities: { 'Top#0': 500 } })).toThrow(
            'priority Top#0 names an alternative with one part and no label, which has no rank',
        );
    });
});

describe('the Laminar labels', () => {
    const { nodes } = emitCst(readFileSync(laminarCstPath, 'utf8'), laminarEditor);

    test('every binding that a highlight capture names is a field of a labelled node', () => {
        const reachable = new Set(
            dropSubsumed(loweredLaminar(), ['upper', 'lower']).grammar.rules.flatMap((rule) =>
                rule.alternatives.map((alt) => `${rule.rule}#${alt.rank}`),
            ),
        );
        const parts = (pat: Pat): Pat[] =>
            pat.type === 'wrapper' && pat.child
                ? [pat, ...parts(pat.child)]
                : pat.type === 'list' || pat.type === 'many-items'
                  ? [pat, ...pat.items.flatMap(parts)]
                  : [pat];
        const fieldsOf = new Map(nodes.map((node) => [node.label, node.fields]));
        let checked = 0;
        const check = (rule: string, when: string | undefined, path: string[]) => {
            laminarSyntax.rules[rule].forEach((pattern, rank) => {
                const all = parts(pattern);
                if (!reachable.has(`${rule}#${rank}`)) return;
                if (when && !all.some((p) => p.type === 'literal' && p.text.text === when)) return;
                const bound = all.filter((p) => 'name' in p && p.name.text === path[0]);
                if (!bound.length) return;
                const label = laminarSyntax.labels![rule]?.[rank];
                const field = label ? fieldsOf.get(label)?.[path[0]] : undefined;
                expect({ at: `${rule}#${rank}`, found: !!field }).toEqual({
                    at: `${rule}#${rank}`,
                    found: true,
                });
                checked++;
                for (const p of bound)
                    if (path.length > 1 && 'rule' in p && p.rule.type === 'id')
                        check(p.rule.text, undefined, path.slice(1));
            });
        };
        for (const { rule, when, bindings } of laminarCaptures)
            for (const path of Object.keys(bindings)) check(rule, when, path.split('.'));
        expect(checked).toBeGreaterThan(40);
    });

    test('the nodes for scopes, definitions, outline and runnables have the fields they need', () => {
        const need: Record<string, string[]> = {
            block: [],
            function_declaration: ['name', 'args', 'ann', 'body'],
            function_expression: ['args', 'ann', 'body'],
            parameter: ['pat', 'typ'],
            match_arm: ['pat', 'rest', 'body'],
            let_statement: ['pat', 'value'],
            inject_statement: ['name', 'value'],
            field_pattern: ['name', 'pat'],
            rest_pattern: ['rest'],
            const_declaration: ['name', 'value'],
            type_declaration: ['name', 'args', 'alias', 'backing'],
            signature_declaration: ['name', 'ann'],
            impl_declaration: ['name', 'items'],
            test_declaration: ['name', 'body'],
            import_declaration: ['path', 'alias', 'exposing'],
            app_header: ['app'],
            platform_header: ['name'],
        };
        for (const [label, fields] of Object.entries(need)) {
            const node = nodes.find((n) => n.label === label);
            expect({ label, missing: fields.filter((f) => !node?.fields[f]) }).toEqual({
                label,
                missing: [],
            });
        }
    });
});
