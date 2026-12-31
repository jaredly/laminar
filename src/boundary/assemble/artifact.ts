// Version-1 artifact description (`artifact.json`).
//
// The description is the stable, machine-readable interface between assembly, the cache
// (stage 4), and runners. Validation rejects unknown schema versions/fields and every invalid
// state/kind/execution combination before anything is published or run.
import type { BoundaryDiagnostic, Validation } from '../types.ts';
import { invalid, valid } from '../types.ts';
import { findPathCollisions, isPathProblem, normalizeRelativePath } from './path.ts';

export const ARTIFACT_SCHEMA_VERSION = 1;
export const ARTIFACT_FILE_NAME = 'artifact.json';

export type ArtifactState = 'emitted' | 'built';
export type ArtifactKind =
    | 'native-executable'
    | 'node-script'
    | 'library-source'
    | 'browser-module'
    | 'android-apk'
    | 'android-aab';

/** Per-ABI target identity recorded for an Android package. */
export type ArtifactAndroidTarget = {
    readonly abi: string;
    readonly triple: string;
    readonly targetKey: string;
    readonly abiFingerprint: string;
};

/** Android package identity recorded with an `android-apk` or `android-aab` artifact. */
export type ArtifactAndroidPackage = {
    readonly applicationId: string;
    readonly label: string;
    readonly versionName: string;
    readonly versionCode: number;
    readonly abi: string;
    readonly abis: readonly string[];
    readonly artifact: 'apk' | 'aab';
    readonly abiTargets: readonly ArtifactAndroidTarget[];
    readonly minSdk: number;
    readonly compileSdk: number;
    readonly targetSdk: number;
    readonly orientation: string;
    readonly templateVersion: number;
    readonly sdl2Version?: string;
};
export type ArtifactFileRole = 'source' | 'binding' | 'recipe' | 'asset' | 'executable';
export type ArtifactExecution = {
    /** Artifact-relative executable path; must name an inventoried executable. */
    readonly command: string;
    readonly args: readonly string[];
    /** Artifact-relative working directory; `.` is the artifact root. */
    readonly cwd: string;
};
export type ArtifactFileEntry = {
    readonly path: string;
    readonly role: ArtifactFileRole;
    readonly sha256: string;
    readonly executable: boolean;
};
export type ArtifactToolchainRequirement = {
    readonly id: string;
    readonly fingerprint: string | null;
};
export type ArtifactRequirements = {
    readonly toolchain: ArtifactToolchainRequirement;
    readonly runtime: readonly string[];
};
export type ArtifactDescriptionV1 = {
    readonly schemaVersion: 1;
    readonly state: ArtifactState;
    readonly kind: ArtifactKind;
    readonly profile: string;
    readonly targetKey: string;
    readonly ownerId: string;
    readonly adapterId: string;
    readonly abiVersion: number;
    readonly abiFingerprint: string;
    readonly files: readonly ArtifactFileEntry[];
    readonly execution?: ArtifactExecution;
    readonly android?: ArtifactAndroidPackage;
    readonly exports: readonly string[];
    readonly requirements: ArtifactRequirements;
};

const SHA256 = /^[a-f0-9]{64}$/;
const FINGERPRINT = /^sha256:[a-f0-9]{64}$/;
const ROLES: readonly ArtifactFileRole[] = ['source', 'binding', 'recipe', 'asset', 'executable'];

const diag = (code: string, message: string, path?: readonly string[]): BoundaryDiagnostic => ({
    stage: 'backend',
    code,
    message,
    related: [],
    help: [],
    ...(path ? { path: [...path] } : {}),
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const unknownKeys = (
    value: Record<string, unknown>,
    allowed: readonly string[],
    where: string,
    path: readonly string[],
): BoundaryDiagnostic[] => {
    const allowedSet = new Set(allowed);
    return Object.keys(value)
        .filter((key) => !allowedSet.has(key))
        .map((key) =>
            diag(
                'assembly/artifact-unknown-field',
                `Unknown field ${JSON.stringify(key)} in ${where}`,
                [...path, key],
            ),
        );
};

const stringField = (
    value: Record<string, unknown>,
    key: string,
    where: string,
    path: readonly string[],
    diagnostics: BoundaryDiagnostic[],
    options: { allowEmpty?: boolean } = {},
): string | undefined => {
    const field = value[key];
    if (typeof field !== 'string' || (!options.allowEmpty && field.length === 0)) {
        diagnostics.push(
            diag(
                'assembly/artifact-invalid',
                `Field ${JSON.stringify(key)} in ${where} must be a${
                    options.allowEmpty ? '' : ' non-empty'
                } string`,
                [...path, key],
            ),
        );
        return undefined;
    }
    return field;
};

const relativePath = (
    value: Record<string, unknown>,
    key: string,
    where: string,
    path: readonly string[],
    diagnostics: BoundaryDiagnostic[],
    options: { allowRoot?: boolean } = {},
): string | undefined => {
    const field = stringField(value, key, where, path, diagnostics);
    if (field === undefined) return undefined;
    const normalized = normalizeRelativePath(field, options);
    if (isPathProblem(normalized)) {
        diagnostics.push(diag(normalized.code, `${normalized.message} (${where})`, [...path, key]));
        return undefined;
    }
    return normalized;
};

/**
 * Validate an artifact description. Diagnostics are source-independent (the description is
 * generated data), so they carry only a field `path`.
 */
export function parseArtifactDescription(value: unknown): Validation<ArtifactDescriptionV1> {
    const diagnostics: BoundaryDiagnostic[] = [];
    if (!isRecord(value))
        return invalid(diag('assembly/artifact-invalid', 'Artifact description must be an object'));
    diagnostics.push(
        ...unknownKeys(
            value,
            [
                'schemaVersion',
                'state',
                'kind',
                'profile',
                'targetKey',
                'ownerId',
                'adapterId',
                'abiVersion',
                'abiFingerprint',
                'files',
                'execution',
                'android',
                'exports',
                'requirements',
            ],
            'artifact',
            [],
        ),
    );

    const schemaVersion = value.schemaVersion;
    if (typeof schemaVersion !== 'number' || schemaVersion !== ARTIFACT_SCHEMA_VERSION)
        diagnostics.push(
            diag(
                'assembly/artifact-schema',
                `Unsupported artifact schemaVersion ${JSON.stringify(schemaVersion)}; expected ${ARTIFACT_SCHEMA_VERSION}`,
                ['schemaVersion'],
            ),
        );

    const state = value.state;
    if (state !== 'emitted' && state !== 'built')
        diagnostics.push(
            diag('assembly/artifact-invalid', 'Field "state" must be "emitted" or "built"', [
                'state',
            ]),
        );
    const kind = value.kind;
    if (
        kind !== 'native-executable' &&
        kind !== 'node-script' &&
        kind !== 'library-source' &&
        kind !== 'browser-module' &&
        kind !== 'android-apk' &&
        kind !== 'android-aab'
    )
        diagnostics.push(
            diag(
                'assembly/artifact-invalid',
                'Field "kind" must be "native-executable", "node-script", "browser-module", "android-apk", "android-aab" or "library-source"',
                ['kind'],
            ),
        );

    const profile = stringField(value, 'profile', 'artifact', [], diagnostics);
    const targetKey = stringField(value, 'targetKey', 'artifact', [], diagnostics, {
        allowEmpty: true,
    });
    const ownerId = stringField(value, 'ownerId', 'artifact', [], diagnostics);
    const adapterId = stringField(value, 'adapterId', 'artifact', [], diagnostics);
    const abiVersion = value.abiVersion;
    if (typeof abiVersion !== 'number' || !Number.isInteger(abiVersion) || abiVersion < 1)
        diagnostics.push(
            diag('assembly/artifact-invalid', 'Field "abiVersion" must be a positive integer', [
                'abiVersion',
            ]),
        );
    const abiFingerprint = stringField(value, 'abiFingerprint', 'artifact', [], diagnostics);
    if (abiFingerprint !== undefined && !FINGERPRINT.test(abiFingerprint))
        diagnostics.push(
            diag(
                'assembly/artifact-invalid',
                'Field "abiFingerprint" must be "sha256:" followed by 64 lowercase hex digits',
                ['abiFingerprint'],
            ),
        );

    const files: ArtifactFileEntry[] = [];
    if (!Array.isArray(value.files)) {
        diagnostics.push(
            diag('assembly/artifact-invalid', 'Field "files" must be an array', ['files']),
        );
    } else {
        value.files.forEach((entry, index) => {
            if (!isRecord(entry)) {
                diagnostics.push(
                    diag('assembly/artifact-invalid', `files[${index}] must be an object`, [
                        'files',
                        String(index),
                    ]),
                );
                return;
            }
            diagnostics.push(
                ...unknownKeys(entry, ['path', 'role', 'sha256', 'executable'], `files[${index}]`, [
                    'files',
                    String(index),
                ]),
            );
            const path = relativePath(entry, 'path', `files[${index}]`, ['files'], diagnostics);
            const role = entry.role;
            if (typeof role !== 'string' || !ROLES.includes(role as ArtifactFileRole))
                diagnostics.push(
                    diag(
                        'assembly/artifact-invalid',
                        `files[${index}].role must be one of ${ROLES.join(', ')}`,
                        ['files', String(index), 'role'],
                    ),
                );
            const sha256 = entry.sha256;
            if (typeof sha256 !== 'string' || !SHA256.test(sha256))
                diagnostics.push(
                    diag(
                        'assembly/artifact-invalid',
                        `files[${index}].sha256 must be 64 lowercase hex digits`,
                        ['files', String(index), 'sha256'],
                    ),
                );
            const executable = entry.executable;
            if (typeof executable !== 'boolean')
                diagnostics.push(
                    diag(
                        'assembly/artifact-invalid',
                        `files[${index}].executable must be boolean`,
                        ['files', String(index), 'executable'],
                    ),
                );
            if (
                path !== undefined &&
                typeof role === 'string' &&
                ROLES.includes(role as ArtifactFileRole) &&
                typeof sha256 === 'string' &&
                SHA256.test(sha256) &&
                typeof executable === 'boolean'
            ) {
                files.push({ path, role: role as ArtifactFileRole, sha256, executable });
            }
        });
    }

    if (files.some((file) => file.path === ARTIFACT_FILE_NAME))
        diagnostics.push(
            diag('assembly/artifact-invalid', 'artifact.json must not list itself', ['files']),
        );
    for (const problem of findPathCollisions(files.map((file) => ({ path: file.path }))))
        diagnostics.push(diag(problem.code, problem.message, ['files']));

    for (const file of files) {
        if (file.role === 'recipe' && file.path !== 'build/recipe.json')
            diagnostics.push(
                diag(
                    'assembly/artifact-invalid',
                    `Recipe files must be at build/recipe.json, not ${JSON.stringify(file.path)}`,
                    ['files'],
                ),
            );
        if (file.role === 'asset' && !file.path.startsWith('assets/'))
            diagnostics.push(
                diag(
                    'assembly/artifact-invalid',
                    `Asset files must be under assets/, not ${JSON.stringify(file.path)}`,
                    ['files'],
                ),
            );
        if (
            file.role === 'executable' &&
            !file.path.startsWith('bin/') &&
            !(
                kind === 'node-script' &&
                (file.path.startsWith('dist/') ||
                    (profile === 'wasm-direct-node' && file.path.startsWith('host/')))
            ) &&
            !(kind === 'android-apk' && /^[^/]+\.apk$/.test(file.path)) &&
            !(kind === 'android-aab' && /^[^/]+\.aab$/.test(file.path))
        )
            diagnostics.push(
                diag(
                    'assembly/artifact-invalid',
                    `Executable files must be under bin/ or dist/ (or host/ for wasm-direct-node), not ${JSON.stringify(file.path)}`,
                    ['files'],
                ),
            );
        if (file.role === 'executable' && !file.executable)
            diagnostics.push(
                diag(
                    'assembly/artifact-invalid',
                    `Executable file ${JSON.stringify(file.path)} must have executable: true`,
                    ['files'],
                ),
            );
    }

    const exportsValue = value.exports;
    const exported: string[] = [];
    if (!Array.isArray(exportsValue) || exportsValue.some((entry) => typeof entry !== 'string'))
        diagnostics.push(
            diag('assembly/artifact-invalid', 'Field "exports" must be an array of strings', [
                'exports',
            ]),
        );
    else exported.push(...(exportsValue as string[]));

    let execution: ArtifactExecution | undefined;
    if (value.execution !== undefined) {
        const raw = value.execution;
        if (!isRecord(raw)) {
            diagnostics.push(
                diag('assembly/artifact-invalid', 'Field "execution" must be an object', [
                    'execution',
                ]),
            );
        } else {
            diagnostics.push(
                ...unknownKeys(raw, ['command', 'args', 'cwd'], 'execution', ['execution']),
            );
            const command = relativePath(raw, 'command', 'execution', ['execution'], diagnostics);
            const cwd = relativePath(raw, 'cwd', 'execution', ['execution'], diagnostics, {
                allowRoot: true,
            });
            const args: string[] = [];
            if (!Array.isArray(raw.args) || raw.args.some((arg) => typeof arg !== 'string'))
                diagnostics.push(
                    diag(
                        'assembly/artifact-invalid',
                        'execution.args must be an array of strings',
                        ['execution', 'args'],
                    ),
                );
            else args.push(...(raw.args as string[]));
            if (command !== undefined && cwd !== undefined) execution = { command, args, cwd };
        }
    }

    let android: ArtifactAndroidPackage | undefined;
    if (value.android !== undefined) {
        const raw = value.android;
        if (!isRecord(raw)) {
            diagnostics.push(
                diag('assembly/artifact-invalid', 'Field "android" must be an object', ['android']),
            );
        } else {
            const allowed = [
                'applicationId',
                'label',
                'versionName',
                'versionCode',
                'abi',
                'abis',
                'artifact',
                'abiTargets',
                'minSdk',
                'compileSdk',
                'targetSdk',
                'orientation',
                'templateVersion',
                'sdl2Version',
            ] as const;
            diagnostics.push(...unknownKeys(raw, allowed, 'android', ['android']));
            const strings: Record<string, string> = {};
            for (const key of [
                'applicationId',
                'label',
                'versionName',
                'abi',
                'artifact',
                'orientation',
                'sdl2Version',
            ] as const) {
                if (key === 'sdl2Version' && raw[key] === undefined) continue;
                const field = stringField(raw, key, 'android', ['android'], diagnostics);
                if (field !== undefined) strings[key] = field;
            }
            if (
                strings.artifact !== undefined &&
                strings.artifact !== 'apk' &&
                strings.artifact !== 'aab'
            )
                diagnostics.push(
                    diag(
                        'assembly/artifact-invalid',
                        'Field "artifact" in android must be "apk" or "aab"',
                        ['android', 'artifact'],
                    ),
                );
            const integers: Record<string, number> = {};
            for (const key of [
                'versionCode',
                'minSdk',
                'compileSdk',
                'targetSdk',
                'templateVersion',
            ] as const) {
                const value = raw[key];
                if (typeof value !== 'number' || !Number.isInteger(value) || value < 0)
                    diagnostics.push(
                        diag(
                            'assembly/artifact-invalid',
                            `Field ${JSON.stringify(key)} in android must be a non-negative integer`,
                            ['android', key],
                        ),
                    );
                else integers[key] = value;
            }
            const abis: string[] = [];
            if (!Array.isArray(raw.abis) || raw.abis.some((one) => typeof one !== 'string'))
                diagnostics.push(
                    diag(
                        'assembly/artifact-invalid',
                        'Field "abis" in android must be an array of strings',
                        ['android', 'abis'],
                    ),
                );
            else abis.push(...(raw.abis as string[]));
            const abiTargets: ArtifactAndroidTarget[] = [];
            let abiTargetsValid = Array.isArray(raw.abiTargets);
            if (!Array.isArray(raw.abiTargets)) {
                diagnostics.push(
                    diag(
                        'assembly/artifact-invalid',
                        'Field "abiTargets" in android must be an array of objects',
                        ['android', 'abiTargets'],
                    ),
                );
            } else {
                raw.abiTargets.forEach((entry, index) => {
                    if (!isRecord(entry)) {
                        abiTargetsValid = false;
                        diagnostics.push(
                            diag(
                                'assembly/artifact-invalid',
                                `android.abiTargets[${index}] must be an object`,
                                ['android', 'abiTargets', String(index)],
                            ),
                        );
                        return;
                    }
                    diagnostics.push(
                        ...unknownKeys(
                            entry,
                            ['abi', 'triple', 'targetKey', 'abiFingerprint'],
                            `android.abiTargets[${index}]`,
                            ['android', 'abiTargets', String(index)],
                        ),
                    );
                    const fields: Record<string, string> = {};
                    for (const key of ['abi', 'triple', 'targetKey', 'abiFingerprint'] as const) {
                        const field = stringField(
                            entry,
                            key,
                            `android.abiTargets[${index}]`,
                            ['android', 'abiTargets', String(index)],
                            diagnostics,
                        );
                        if (field !== undefined) fields[key] = field;
                    }
                    if (
                        fields.abi !== undefined &&
                        fields.triple !== undefined &&
                        fields.targetKey !== undefined &&
                        fields.abiFingerprint !== undefined
                    ) {
                        abiTargets.push({
                            abi: fields.abi,
                            triple: fields.triple,
                            targetKey: fields.targetKey,
                            abiFingerprint: fields.abiFingerprint,
                        });
                    } else {
                        abiTargetsValid = false;
                    }
                });
            }
            if (
                ['applicationId', 'label', 'versionName', 'abi', 'artifact', 'orientation'].every(
                    (key) => strings[key] !== undefined,
                ) &&
                Object.keys(integers).length === 5 &&
                Array.isArray(raw.abis) &&
                abiTargetsValid &&
                (strings.artifact === 'apk' || strings.artifact === 'aab')
            )
                android = {
                    applicationId: strings.applicationId!,
                    label: strings.label!,
                    versionName: strings.versionName!,
                    abi: strings.abi!,
                    abis,
                    artifact: strings.artifact,
                    abiTargets,
                    orientation: strings.orientation!,
                    ...(strings.sdl2Version !== undefined
                        ? { sdl2Version: strings.sdl2Version }
                        : {}),
                    versionCode: integers.versionCode!,
                    minSdk: integers.minSdk!,
                    compileSdk: integers.compileSdk!,
                    targetSdk: integers.targetSdk!,
                    templateVersion: integers.templateVersion!,
                };
        }
    }

    let requirements: ArtifactRequirements | undefined;
    if (!isRecord(value.requirements)) {
        diagnostics.push(
            diag('assembly/artifact-invalid', 'Field "requirements" must be an object', [
                'requirements',
            ]),
        );
    } else {
        const raw = value.requirements;
        diagnostics.push(
            ...unknownKeys(raw, ['toolchain', 'runtime'], 'requirements', ['requirements']),
        );
        let toolchain: ArtifactToolchainRequirement | undefined;
        if (!isRecord(raw.toolchain)) {
            diagnostics.push(
                diag('assembly/artifact-invalid', 'requirements.toolchain must be an object', [
                    'requirements',
                    'toolchain',
                ]),
            );
        } else {
            const entry = raw.toolchain;
            diagnostics.push(
                ...unknownKeys(entry, ['id', 'fingerprint'], 'requirements.toolchain', [
                    'requirements',
                    'toolchain',
                ]),
            );
            const id = stringField(
                entry,
                'id',
                'requirements.toolchain',
                ['requirements', 'toolchain'],
                diagnostics,
            );
            const fingerprint = entry.fingerprint;
            const validFingerprint =
                fingerprint === null ||
                (typeof fingerprint === 'string' && FINGERPRINT.test(fingerprint));
            if (!validFingerprint)
                diagnostics.push(
                    diag(
                        'assembly/artifact-invalid',
                        'requirements.toolchain.fingerprint must be null or "sha256:<hex>"',
                        ['requirements', 'toolchain', 'fingerprint'],
                    ),
                );
            if (id !== undefined && validFingerprint)
                toolchain = { id, fingerprint: fingerprint as string | null };
        }
        const runtime: string[] = [];
        if (!Array.isArray(raw.runtime) || raw.runtime.some((item) => typeof item !== 'string'))
            diagnostics.push(
                diag(
                    'assembly/artifact-invalid',
                    'requirements.runtime must be an array of strings',
                    ['requirements', 'runtime'],
                ),
            );
        else runtime.push(...(raw.runtime as string[]));
        if (toolchain) requirements = { toolchain, runtime };
    }

    // state/kind/execution combinations.
    if (state === 'emitted' && execution !== undefined)
        diagnostics.push(
            diag(
                'assembly/artifact-invalid',
                'An emitted artifact must not carry an execution descriptor',
                ['execution'],
            ),
        );
    if (
        state === 'built' &&
        (kind === 'native-executable' || kind === 'node-script') &&
        execution === undefined
    )
        diagnostics.push(
            diag(
                'assembly/artifact-invalid',
                `A built ${kind} artifact must carry an execution descriptor`,
                ['execution'],
            ),
        );
    if (kind === 'browser-module' && execution !== undefined)
        diagnostics.push(
            diag(
                'assembly/artifact-invalid',
                'A browser-module artifact is imported by a page and must not carry an execution descriptor',
                ['execution'],
            ),
        );
    if ((kind === 'android-apk' || kind === 'android-aab') && execution !== undefined)
        diagnostics.push(
            diag(
                'assembly/artifact-invalid',
                `An ${kind} artifact is installed or uploaded with Android tools and must not carry an execution descriptor`,
                ['execution'],
            ),
        );
    if (
        (kind === 'android-apk' || kind === 'android-aab') &&
        state === 'built' &&
        android === undefined
    )
        diagnostics.push(
            diag(
                'assembly/artifact-invalid',
                `A built ${kind} artifact requires an "android" package description`,
                ['android'],
            ),
        );
    if (kind !== 'android-apk' && kind !== 'android-aab' && android !== undefined)
        diagnostics.push(
            diag(
                'assembly/artifact-invalid',
                'Only an android-apk or android-aab artifact may carry an "android" package description',
                ['android'],
            ),
        );
    if (state === 'built' && kind === 'library-source' && execution !== undefined)
        diagnostics.push(
            diag(
                'assembly/artifact-invalid',
                'A library-source artifact must not carry an execution descriptor',
                ['execution'],
            ),
        );
    if (state === 'built' && requirements && requirements.toolchain.fingerprint === null)
        diagnostics.push(
            diag(
                'assembly/artifact-invalid',
                'A built artifact requires a non-null toolchain fingerprint',
                ['requirements', 'toolchain', 'fingerprint'],
            ),
        );
    if (kind === 'library-source' && files.some((file) => file.role === 'executable'))
        diagnostics.push(
            diag(
                'assembly/artifact-invalid',
                'A library-source artifact must not inventory an executable',
                ['files'],
            ),
        );
    if (
        (kind === 'native-executable' ||
            kind === 'node-script' ||
            kind === 'android-apk' ||
            kind === 'android-aab') &&
        state === 'built'
    ) {
        const executables = files.filter((file) => file.role === 'executable');
        if (executables.length === 0)
            diagnostics.push(
                diag(
                    'assembly/artifact-invalid',
                    `A built ${kind} artifact must inventory an executable`,
                    ['files'],
                ),
            );
    }
    if (execution) {
        const command = files.find(
            (file) => file.path === execution!.command && file.role === 'executable',
        );
        if (!command)
            diagnostics.push(
                diag(
                    'assembly/artifact-invalid',
                    `Execution command ${JSON.stringify(
                        execution.command,
                    )} must name an inventoried executable`,
                    ['execution', 'command'],
                ),
            );
    }

    if (diagnostics.length) return invalid(...diagnostics);
    return valid({
        schemaVersion: 1,
        state: state as ArtifactState,
        kind: kind as ArtifactKind,
        profile: profile!,
        targetKey: targetKey ?? '',
        ownerId: ownerId!,
        adapterId: adapterId!,
        abiVersion: abiVersion as number,
        abiFingerprint: abiFingerprint!,
        files,
        ...(execution ? { execution } : {}),
        ...(android ? { android } : {}),
        exports: exported,
        requirements: requirements!,
    });
}

/** Canonical-ish description text written to `artifact.json`. */
export function serializeArtifactDescription(description: ArtifactDescriptionV1): string {
    return `${JSON.stringify(description, null, 2)}\n`;
}
