// Inventory of schema rules covered by ./fixtures.ts and the deliberate gaps.
//
// Phase 1 of docs/plans/schema-spec-unification.md asks that the fixture corpus cover every
// node kind and rule the plan names, and that gaps in that coverage stay visible. The list
// below is checked by test/schema-conformance.test.ts (every listed fixture exists and every
// covered rule points at at least one fixture).

export type RuleCoverage = {
    /** Stable rule id, matching the vocabulary in docs/plans/schema-spec-unification.md. */
    rule: string;
    status: 'covered' | 'gap';
    /** Fixtures (or compilation cases) that exercise the rule. */
    fixtures?: readonly string[];
    /** Named cases inside the fixtures, where useful for locating them. */
    cases?: readonly string[];
    note?: string;
};

export const ruleCoverage: readonly RuleCoverage[] = [
    {
        rule: 'scalar: Bool, String, U8, U32, Int, U64, Float',
        status: 'covered',
        fixtures: ['scalars', 'nominalWrappers'],
        cases: ['all-boundaries', 'zero-and-signed-zero', 'negative-int-and-min'],
    },
    {
        rule: 'integer bounds: U8/U32/U64 maxima and overflow',
        status: 'covered',
        fixtures: ['scalars', 'recordPolicy'],
        cases: ['u8-overflow', 'u32-overflow', 'u64-overflow', 'canonical-width'],
    },
    {
        rule: 'integer bounds: Int default shared-safe domain',
        status: 'covered',
        fixtures: ['scalars'],
        cases: ['int-overflow', 'int-underflow-default-domain', 'negative-int-and-min'],
    },
    {
        rule: 'integer bounds: Int exact 64-bit domain and edges',
        status: 'covered',
        fixtures: ['exactInts'],
        cases: ['int64-max', 'int64-min', 'int64-max-overflow', 'int64-min-underflow'],
    },
    {
        rule: 'integer canonical text: no leading zeros, no negative zero, unsigned negatives',
        status: 'covered',
        fixtures: ['scalars', 'lists', 'recordPolicy', 'recordDefaults', 'mutualRecursion'],
        cases: [
            'int-non-canonical-leading-zero',
            'u64-non-canonical-negative-zero',
            'non-canonical-elements',
            'u32-input-canonical-text',
            'explicit-bad-id',
            'deep-record-canonical',
        ],
    },
    {
        rule: 'floats: finite values, signed zero in values/defaults and transport bytes',
        status: 'covered',
        fixtures: ['scalars', 'recordDefaults'],
        cases: ['zero-and-signed-zero', 'omitted-defaults', 'all-explicit'],
    },
    {
        rule: 'floats: non-finite rejected by the JS validator',
        status: 'covered',
        fixtures: ['scalars'],
        cases: ['float-non-finite'],
        note: 'Validator-only: Laminar Float values cannot name a non-finite literal.',
    },
    {
        rule: 'option: Some/None, nested options, absent option field is None',
        status: 'covered',
        fixtures: ['options', 'lists', 'crossModuleUnions', 'importedDefault'],
        cases: [
            'some-and-nested-u64',
            'nested-none',
            'omitted-option-is-none',
            'option-list-element',
            'omitted-option-list',
        ],
    },
    {
        rule: 'option: malformed external option objects (tag/value/extra keys/accessors)',
        status: 'covered',
        fixtures: ['options'],
        cases: [
            'missing-some-value',
            'bad-option-tag',
            'unknown-key-on-none',
            'accessor-on-option-value',
        ],
        note: 'Validator-only: Schema.Input distinguishes None/Some constructors and cannot spell a malformed option object.',
    },
    {
        rule: 'record defaults: omitted fields, explicit override, nested default, signed zero',
        status: 'covered',
        fixtures: ['recordDefaults', 'integerDefaults', 'importedDefault'],
        cases: [
            'omitted-defaults',
            'all-explicit',
            'inner-partial-default',
            'integer-extrema-defaults',
        ],
    },
    {
        rule: 'record defaults: explicit bad value does not fall back',
        status: 'covered',
        fixtures: ['recordDefaults'],
        cases: ['explicit-bad-title', 'explicit-bad-mode', 'explicit-bad-inner', 'explicit-bad-id'],
    },
    {
        rule: 'record unknown/missing fields: sorted errors, missing option is None',
        status: 'covered',
        fixtures: ['recordPolicy', 'scalars', 'emptyRecord', 'lists', 'crossModuleNominal'],
        cases: [
            'missing-width-and-mode',
            'unknown-extra',
            'unknown-keys-sorted-with-missing',
            'missing-lists',
            'missing-list-field',
            'missing-title',
        ],
    },
    {
        rule: 'record duplicate keys and duplicate-field errors',
        status: 'covered',
        fixtures: ['recordPolicy'],
        cases: ['duplicate-title'],
        note: 'Laminar-only: an external JS object cannot carry duplicate keys; Schema.Input.IRecord preserves them as ordered Schema.InputField entries.',
    },
    {
        rule: 'record prototype-sensitive key __proto__ stays own data',
        status: 'covered',
        fixtures: ['prototypeKeys'],
        cases: ['own-proto-key', 'missing-proto-key'],
    },
    {
        rule: 'enum: cases, unknown case, wrong external type',
        status: 'covered',
        fixtures: ['enums', 'recordPolicy', 'recordDefaults'],
        cases: [
            'compact',
            'full',
            'unknown-case',
            'wrong-type',
            'enum-case-mode',
            'explicit-bad-mode',
        ],
    },
    {
        rule: 'list: elements, nested lists, list of records/nominals, option of list, missing list',
        status: 'covered',
        fixtures: ['lists', 'nominalList', 'crossModuleUnions'],
        cases: [
            'all-kinds',
            'empty-lists-and-none',
            'option-list-empty',
            'two-names',
            'element-types',
            'nested-list-errors',
            'u8-range-in-list',
            'item-enum-and-unknown',
        ],
    },
    {
        rule: 'list validator-only values: holes, extra keys, accessors, cycles, hostile proxies',
        status: 'covered',
        fixtures: ['lists'],
        cases: ['array-hole', 'array-extra-key', 'array-accessor', 'cyclic-grid', 'hostile-proxy'],
        note: 'array-hole, array-extra-key, array-accessor, cyclic-grid and hostile-proxy are JS validator-only; huge-sparse-array exercises the bounded sparse check.',
    },
    {
        rule: 'union payloads: nullary, one/multi-payload, list/option payloads, normalization',
        status: 'covered',
        fixtures: ['unions', 'crossModuleUnions'],
        cases: [
            'nullary-zed',
            'nullary-alpha',
            'nullary-empty-items',
            'circle',
            'rect',
            'labeled',
            'labeled-empty-none',
            'model-all-kinds',
        ],
    },
    {
        rule: 'union errors: tag, arity, shape, indexed payload paths, extra keys (JS-only), cycles (JS-only)',
        status: 'covered',
        fixtures: ['unions', 'crossModuleUnions'],
        cases: [
            'unknown-tag',
            'nullary-with-payload',
            'payload-without-items',
            'too-few-payload-items',
            'too-many-payload-items',
            'given-enum-string',
            'given-list',
            'payload-types',
            'labeled-payload-errors',
            'deep-union-payload',
            'nested-union-list',
            'unknown-key-on-union',
            'union-items-not-list',
            'union-accessor-tag',
            'cyclic-union',
        ],
    },
    {
        rule: 'nesting limits: transport writer depth 64 accepted and 65 rejected',
        status: 'covered',
        fixtures: ['recursiveChain'],
        cases: ['transport-depth-64', 'transport-depth-65'],
        note: 'transport-depth-65 is a JS encodeInput rejection; chain64 round-trips through Schema.decodeBytes.',
    },
    {
        rule: 'nominal types: transparent wrappers of scalars, lists and records; same-file aliases',
        status: 'covered',
        fixtures: ['nominalWrappers', 'nominalList', 'crossModuleNominal', 'lists'],
        cases: ['u32-value', 'two-names', 'nested-nominals', 'all-kinds'],
    },
    {
        rule: 'recursive types: union through list, direct payload, mutual, record Option/List, nominal wrapper, cross-module',
        status: 'covered',
        fixtures: [
            'recursiveTree',
            'recursiveChain',
            'mutualRecursion',
            'recursiveDoc',
            'recursiveForest',
        ],
        cases: ['branch', 'two-links', 'mutual', 'nested-doc', 'forest'],
    },
    {
        rule: 'recursive errors and validator-only cycles/DAGs',
        status: 'covered',
        fixtures: [
            'recursiveTree',
            'recursiveChain',
            'mutualRecursion',
            'recursiveDoc',
            'recursiveForest',
        ],
        cases: [
            'deep-leaf-type',
            'unknown-tag-below-branch',
            'deep-arity',
            'deep-record-canonical',
            'body-field-type',
            'tree-element-error',
            'cyclic-tree',
            'shared-substructure-is-a-dag',
        ],
    },
    {
        rule: 'cross-module references and module aliases',
        status: 'covered',
        fixtures: [
            'crossModuleUnions',
            'recursiveDoc',
            'recursiveForest',
            'importedDefault',
            'crossModuleNominal',
            'wireConversion',
        ],
        note: 'crossModuleNominal imports Settings as Config and follows an Inner import and a same-file alias.',
    },
    {
        rule: 'wire conversions: public wire shape, positive token, conversion error, wire field errors',
        status: 'covered',
        fixtures: ['wireConversion'],
        cases: ['positive-token', 'zero-token-laminar-conversion', 'u8-overflow'],
        note: 'zero-token is a Laminar-only conversion error; the JS artifact validates the published wire shape.',
    },
    {
        rule: 'derivation rejections and productive recursive shapes',
        status: 'covered',
        fixtures: ['compilationCases'],
        cases: [
            'reject-record-self-cycle',
            'reject-mutual-record-cycle',
            'reject-structural-union-field',
            'reject-list-default',
            'reject-imported-nominal-default',
            'reject-wire-non-nominal',
            'reject-pure-mode',
            'reject-opaque-representation',
            'reject-missing-permission-module',
            'accept-productive-list-cycle',
            'accept-productive-mutual-cycle',
        ],
    },
];

/** Cases that remain in the dedicated test files or later phases rather than this corpus. */
export const deliberateGaps: readonly { rule: string; note: string }[] = [
    {
        rule: 'descriptor structure, sorted cases, descriptions and published defaults (dedicated tests)',
        note: 'Pinned in detail by test/schema-stage1..5, test/schema-lists-js.test.ts and test/schema-shapes-lists.test.ts. Phase 2 additionally compares the Laminar Schema.describe descriptor with the JS artifact descriptor for every fixture (scalar names, keys and order, descriptions, defaults including signed zero, enum/union cases, recursive back-edge names).',
    },
    {
        rule: 'schemaFingerprint, schemaEncodingVersion and schemaTransportVersion goldens',
        note: 'Existing tests assert version 4/3 and fingerprint sensitivity; test/schema-spec-golden.test.ts (phase 3) pins the exact fingerprint values for recursive and cross-module fixtures and both version constants.',
    },
    {
        rule: 'generated TypeScript declarations, jsModule text and tsc --strict type checking',
        note: 'Existing stage 4 and recursive artifact tests cover declaration text and type checking; Phase 6 owns emitter parity.',
    },
    {
        rule: 'backend parity for C, Go, TypeScript and sanitized/optimized C',
        note: 'Covered by test/schema-stage4.test.ts and test/schema-stage5.test.ts through compareModuleBackends; the fixture runner uses the reference evaluator and JS artifact.',
    },
    {
        rule: 'byte-size and array-count limits, long-list/performance stress',
        note: 'The 300k list transport-too-large, 200k error accumulation, 2000-element linear decode and 150-deep Input-only recursion round trip stay in test/schema-lists-js.test.ts and test/schema-stage2-lists.test.ts. The 150-deep tree cannot have golden bytes because the transport writer refuses depth > 64; chain64/chain65 cover that limit.',
    },
    {
        rule: 'expected text for every shared error code',
        note: 'Phase 2 compares the Laminar and JS expected text for every shared reject case. They agree except where a nominal field is missing: Laminar names the type, JS the structural kind (documented blocker nominal-field-expected-text in ./blockers.ts). The phase 4 planner decides slot expected text uses the canonical nominal name (node.expected) while structural errors use node.kindExpected; the phase 5/6 emitters render those, then drop the blocker. Fixtures pin code and path; validatorOnly cases and rejects pin JS expected text where an existing test does.',
    },
    {
        rule: 'userland capability use: JSON, CLI, Form and application schema resolution',
        note: 'test/schema-stage1.test.ts, test/schema-stage5.test.ts and platform schema tests exercise the consumers; fixture runtime cases call the codecs directly.',
    },
    {
        rule: 'wire encodeWire rejection branch and nested nominal declarations inside impl',
        note: 'Existing wire fixtures have an infallible encodeWire; test/schema-stage2.test.ts covers the nested-type-through-impl case and schema-stage2-lists.test.ts covers the remaining shape diagnostics.',
    },
];
