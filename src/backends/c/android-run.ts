// `laminar run --target android`: build output is an APK; install it with adb and launch the
// exported MainActivity. Device selection fails clearly when none or several are attached.
import { existsSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import type { CompletedArtifact } from '@/src/boundary/assemble/assemble.ts';
import { runTool } from '@/src/boundary/assemble/toolchain.ts';
import { CompileError } from '@/src/core/errors.ts';

const ACTIVITY = 'dev.laminar.android.MainActivity';

function envValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
    const exact = env[name];
    if (exact !== undefined && exact !== '') return exact;
    if (process.platform !== 'win32') return undefined;
    const upper = name.toUpperCase();
    for (const [key, value] of Object.entries(env))
        if (key.toUpperCase() === upper && value !== undefined && value !== '') return value;
    return undefined;
}

function isFile(path: string): boolean {
    try {
        return statSync(path).isFile();
    } catch {
        return false;
    }
}

/** The adb executable selected by ANDROID_ADB, the SDK platform-tools or PATH. */
export function resolveAndroidAdb(environment: NodeJS.ProcessEnv = process.env): string {
    const explicit = envValue(environment, 'ANDROID_ADB');
    if (explicit) {
        const path = isAbsolute(explicit) ? explicit : resolve(explicit);
        if (!isFile(path))
            throw new CompileError(
                'build',
                'assembly/tool-missing',
                `adb selected by ANDROID_ADB is missing: ${explicit}`,
            );
        return path;
    }
    const sdk = envValue(environment, 'ANDROID_SDK_ROOT') ?? envValue(environment, 'ANDROID_HOME');
    if (sdk) {
        const candidate = join(
            sdk,
            'platform-tools',
            process.platform === 'win32' ? 'adb.exe' : 'adb',
        );
        if (isFile(candidate)) return candidate;
    }
    const path = envValue(environment, 'PATH');
    if (path) {
        const names =
            process.platform === 'win32' ? ['adb.exe', 'adb.cmd', 'adb.bat', 'adb'] : ['adb'];
        for (const dir of path.split(delimiter)) {
            if (!dir) continue;
            for (const name of names) {
                const candidate = join(dir, name);
                if (isFile(candidate)) return candidate;
            }
        }
    }
    throw new CompileError(
        'build',
        'assembly/tool-missing',
        `Android run needs adb: install Android SDK platform-tools under ${
            sdk ? join(sdk, 'platform-tools') : 'ANDROID_SDK_ROOT'
        } or set ANDROID_ADB`,
    );
}

type AdbDevice = { readonly serial: string; readonly state: string };

function listDevices(adb: string, environment: NodeJS.ProcessEnv): AdbDevice[] {
    const result = runTool(adb, ['devices'], { env: environment, timeout: 30000 });
    if (result.status !== 0)
        throw new CompileError(
            'build',
            'android/run',
            `adb devices failed (${adb}): ${result.stderr.trim() || result.stdout.trim() || result.error?.message || `exit ${result.status}`}`,
        );
    const devices: AdbDevice[] = [];
    for (const line of result.stdout.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (
            !trimmed ||
            trimmed.startsWith('List of devices') ||
            trimmed.startsWith('* daemon') ||
            trimmed.startsWith('adb server')
        )
            continue;
        const [serial, state] = trimmed.split(/\s+/);
        if (serial && state) devices.push({ serial, state });
    }
    return devices;
}

/** Pick the one ready device, or the explicitly named serial; ambiguity is an error. */
export function selectAndroidDevice(
    adb: string,
    environment: NodeJS.ProcessEnv,
    requestedSerial?: string,
): string {
    const devices = listDevices(adb, environment);
    if (requestedSerial !== undefined) {
        const found = devices.find((device) => device.serial === requestedSerial);
        if (!found)
            throw new CompileError(
                'build',
                'android/run',
                `Android device ${JSON.stringify(requestedSerial)} is not attached (attached: ${
                    devices.map((device) => `${device.serial} (${device.state})`).join(', ') ||
                    'none'
                })`,
            );
        if (found.state !== 'device')
            throw new CompileError(
                'build',
                'android/run',
                `Android device ${JSON.stringify(requestedSerial)} is not ready (state: ${found.state})`,
            );
        return found.serial;
    }
    const ready = devices.filter((device) => device.state === 'device');
    if (ready.length === 0) {
        const other = devices.map((device) => `${device.serial} (${device.state})`).join(', ');
        throw new CompileError(
            'build',
            'android/run',
            `No Android device or emulator attached${other ? ` (found ${other})` : ''}; start an emulator or attach a device and check \`adb devices\`${devices.length ? ', or pass --serial <serial>' : ''}`,
        );
    }
    if (ready.length > 1)
        throw new CompileError(
            'build',
            'android/run',
            `Multiple Android devices attached (${ready
                .map((device) => device.serial)
                .join(', ')}); pass --serial <serial> to choose one`,
        );
    return ready[0]!.serial;
}

export type AndroidRunOptions = {
    readonly serial?: string;
    readonly environment?: NodeJS.ProcessEnv;
};

export type AndroidRunResult = {
    readonly status: number;
    readonly stdout: string;
    readonly stderr: string;
    readonly serial: string;
    readonly apk: string;
};

/** Install a built `android-apk` artifact and launch MainActivity. */
export function runAndroidArtifact(
    artifact: CompletedArtifact,
    options: AndroidRunOptions = {},
): AndroidRunResult {
    const description = artifact.description;
    if (description.kind === 'android-aab')
        throw new CompileError(
            'usage',
            'android/run',
            'Android run only installs debug APK artifacts, not an android-aab release bundle; build with `laminar build` or set "artifact": "apk" in android.json for an installable debug build',
        );
    if (description.kind !== 'android-apk' || !description.android)
        throw new CompileError(
            'build',
            'android/run',
            `Android run needs a built android-apk artifact, got ${description.kind}`,
        );
    const apkEntry = description.files.find(
        (file) => file.role === 'executable' && file.path.endsWith('.apk'),
    );
    if (!apkEntry)
        throw new CompileError(
            'build',
            'android/run',
            'Android artifact inventory has no APK executable',
        );
    const apk = join(artifact.root, apkEntry.path);
    if (!existsSync(apk))
        throw new CompileError('build', 'android/run', `Built APK is missing: ${apk}`);
    const environment = options.environment ?? process.env;
    const adb = resolveAndroidAdb(environment);
    const serial = selectAndroidDevice(adb, environment, options.serial);
    const component = `${description.android.applicationId}/${ACTIVITY}`;
    const installed = runTool(adb, ['-s', serial, 'install', '-r', apk], {
        env: environment,
        timeout: 120000,
    });
    if (installed.status !== 0)
        throw new CompileError(
            'build',
            'android/run',
            `adb install failed for ${apk} on ${serial}: ${
                installed.stderr.trim() ||
                installed.stdout.trim() ||
                installed.error?.message ||
                `exit ${installed.status}`
            }`,
        );
    const launched = runTool(adb, ['-s', serial, 'shell', 'am', 'start', '-n', component], {
        env: environment,
        timeout: 60000,
    });
    const launchOutput = `${launched.stdout}${launched.stderr}`;
    if (launched.status !== 0 || /^\s*Error:/m.test(launchOutput))
        throw new CompileError(
            'build',
            'android/run',
            `adb activity launch failed for ${component} on ${serial}: ${
                launchOutput.trim() || launched.error?.message || `exit ${launched.status}`
            }`,
        );
    return {
        status: 0,
        stdout: `${installed.stdout}${launched.stdout}`,
        stderr: `${installed.stderr}${launched.stderr}`,
        serial,
        apk,
    };
}
