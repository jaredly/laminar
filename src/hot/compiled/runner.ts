/**
 * `run --hot-reload` for compiled targets (docs/done/hot-reload-compiled.md). The program runs
 * as a process of its own. This harness watches its sources, compiles each edit as a whole new
 * version, and has the process load it. An edit that cannot be loaded changes nothing.
 */
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HotSlots, HotVersion } from '@/src/backend/hot.ts';
import { CompileError } from '@/src/core/errors.ts';
import {
    emitProject,
    requireExecutable,
    stageEmission,
    type PlatformProjectRequest,
    type PreparedPlatformProject,
} from '@/src/platform-project.ts';
import { renderDisagreements } from '../cli.ts';
import type { HotDisagreement } from '../protocol.ts';
import { changedDefinitions, disagreements, type HotBuild } from './agreement.ts';
import { platformEntryFile } from '@/src/platform/manifest.ts';
import { HotChild, signalStatus } from './child.ts';
import { HotSignals } from './signals.ts';
import type { CompiledHotTarget } from './target.ts';
import { openHotTerminal, type HotConfirm } from './terminal.ts';
import { sleep, SourceWatch, textOf } from './watch.ts';

/** What the harness sets in the request that a project is checked with. */
export type HotProjectOptions = Pick<PlatformProjectRequest, 'resolveTarget'> & {
    /** Nothing for the first version, which has the mode that the command was given. */
    typeErrors?: 'strict';
};

export type CompiledHotRequest = {
    /** The entry file, and its text. */
    file: string;
    source: string;
    target: CompiledHotTarget;
    optimize?: boolean;
    /** Arguments of the program. */
    args?: readonly string[];
    /** Checks one text of the entry for the target. It must write no files beside the sources. */
    prepare(source: string, options: HotProjectOptions): PreparedPlatformProject;
    /** An error as the command prints it. */
    describe(error: unknown): string;
    /** Asks whether to restart. The default asks at the terminal, if there is one. */
    confirm?: HotConfirm;
    /** How often to look for edits. */
    intervalMs?: number;
};

/** A version of the program, with the emission that its artifact is built from. */
type Emission = HotBuild & {
    project: PreparedPlatformProject;
    emitted: ReturnType<typeof emitProject>;
};

/** A built program that is not running yet. */
type Host = { emission: Emission; slots: HotSlots; directory: string; executable: string };

/** How long a signal or an exit may take to arrive after what else it caused. */
const arrivalMs = 20;

const say = (text: string): void => void process.stderr.write(`[hot] ${text}\n`);

/** Runs a program until it ends, and gives its status. Throws if its first version is refused. */
export async function runCompiledHot(request: CompiledHotRequest): Promise<number> {
    const directory = realpathSync(mkdtempSync(join(tmpdir(), 'laminar-hot-')));
    const signals = new HotSignals();
    const terminal = openHotTerminal();
    const confirm = request.confirm ?? terminal?.confirm;
    const session = new CompiledHotSession(request, directory, signals, confirm, () =>
        terminal?.reset(),
    );
    try {
        return await session.run();
    } finally {
        await session.end();
        terminal?.reset();
        rmSync(directory, { recursive: true, force: true });
        signals.close();
    }
}

/** The files a project was made of that are on disk, with the texts that were compiled. */
function projectSources(project: PreparedPlatformProject): (readonly [string, string])[] {
    const { packageRoot, platform, adapter } = project;
    const units = project.checked.graph.sources.list();
    // The compiler has the text of the linked source only as a part of the entry's.
    const others = [
        ...project.files.map(({ path }) => path),
        ...((adapter.entries ?? platform.entries)?.length ? [platformEntryFile] : []),
    ];
    return [
        ...units.map(({ path, text }) => [path, text] as const).filter(([p]) => existsSync(p)),
        ...others.flatMap((name) => {
            const path = join(packageRoot, name);
            const text = textOf(path);
            return text === undefined ? [] : [[path, text] as const];
        }),
    ];
}

class CompiledHotSession {
    private child: HotChild | undefined;
    private slots = new HotSlots();
    /** Where the running host is staged. */
    private host = '';
    /** The last version that the program loaded, and the texts it was made from. */
    private published!: Emission;
    private publishedSources = '';
    private readonly watch: SourceWatch;
    /** The number of hosts and modules made so far, so that no path is used twice. */
    private made = 0;

    constructor(
        private readonly request: CompiledHotRequest,
        private readonly directory: string,
        private readonly signals: HotSignals,
        private readonly confirm: HotConfirm | undefined,
        private readonly resetTerminal: () => void,
    ) {
        this.watch = new SourceWatch(realpathSync(request.file), request.source);
    }

    async run(): Promise<number> {
        const project = this.request.prepare(this.request.source, {});
        requireExecutable(project);
        const host = this.buildHost(project);
        // A signal that came while this was building has not been seen yet.
        await sleep(arrivalMs);
        if (!this.signals.received) this.start(host);
        while (this.child && this.child.status === undefined) {
            await Promise.race([this.child.ended, sleep(this.request.intervalMs ?? 250)]);
            this.signals.clear();
            if (this.child.status === undefined) await this.poll();
        }
        return this.child?.status ?? signalStatus(this.signals.received!);
    }

    /** Ends a program that is still running because the harness failed. */
    async end(): Promise<void> {
        if (this.child && this.child.status === undefined) await this.child.terminate();
    }

    private buildHost(project: PreparedPlatformProject): Host {
        const slots = new HotSlots();
        const emission = this.emit(project, new HotVersion(slots, false));
        const directory = join(this.directory, `host-${++this.made}`);
        stageEmission(project, emission.emitted, { destination: directory });
        const executable = this.request.target.buildHost(emission.emitted, directory);
        return { emission, slots, directory, executable };
    }

    private emit(project: PreparedPlatformProject, version: HotVersion): Emission {
        const { optimize } = this.request;
        return { project, version, emitted: emitProject(project, { optimize, hot: version }) };
    }

    private start({ emission, slots, directory, executable }: Host): void {
        this.slots = slots;
        this.host = directory;
        const { args = [], target } = this.request;
        this.child = new HotChild(executable, args, directory, target.handlesSignals?.(executable));
        this.signals.child = this.child;
        this.publish(emission);
    }

    private publish(emission: Emission): void {
        this.published = emission;
        this.watch.follow(projectSources(emission.project));
        this.publishedSources = this.watch.version();
    }

    private async poll(): Promise<void> {
        const source = await this.watch.edited();
        if (source === undefined) return;
        try {
            await this.reload(source);
        } catch (error) {
            // A file that the edit started to use may be what has to be corrected.
            if (error instanceof CompileError) this.followError(error);
            await this.report(`reload rejected:\n${this.request.describe(error)}`);
        }
    }

    private followError(error: CompileError): void {
        const sources = (error.sources?.list() ?? []).filter(({ path }) => existsSync(path));
        this.watch.follow(
            sources.map(({ path, text }) => [path, text] as const),
            true,
        );
    }

    /** Says something, unless the program has ended or is about to: then it is of no use. */
    private async report(message: string): Promise<void> {
        await sleep(arrivalMs);
        if (this.child!.status === undefined && !this.signals.received) say(message);
    }

    private async reload(source: string): Promise<void> {
        const { spec } = this.published.project;
        const project = this.request.prepare(source, {
            typeErrors: 'strict',
            // The toolchain stays, so it is not probed again.
            resolveTarget: () => spec.target,
        });
        requireExecutable(project);
        this.watch.follow(projectSources(project));
        if (this.watch.version() === this.publishedSources) return;
        const emission = this.emit(project, new HotVersion(this.slots, true));
        const found = disagreements(this.published, emission);
        if (found.length) await this.disagree(found, project);
        else await this.load(emission);
    }

    private async load(emission: Emission): Promise<void> {
        const version = ++this.made;
        const place = { host: this.host, directory: `hot/v${version}` };
        const path = this.request.target.buildModule(emission.emitted, place);
        const reply = await this.child!.load(version, path);
        if (reply.kind === 'exited') return;
        if (reply.kind === 'failed')
            throw new CompileError('build', 'hot-reload/load', reply.message);
        const changed = changedDefinitions(
            this.published.project.program,
            emission.project.program,
        );
        this.publish(emission);
        await this.report(
            changed.length ? `reload applied (changed: ${changed.join(', ')})` : 'reload applied',
        );
    }

    /** Says why the edit cannot be loaded, and restarts the program if that is wanted. */
    private async disagree(
        found: readonly HotDisagreement[],
        project: PreparedPlatformProject,
    ): Promise<void> {
        const reasons = `the running program cannot take this edit:\n${renderDisagreements(found)}`;
        if (!this.confirm) {
            await this.report(reasons);
            await this.report(
                'kept the running program and its old definitions; run the command again to use the edit',
            );
            return;
        }
        const child = this.child!;
        // The program has the terminal, so it must not read or write while there is a question.
        child.signal('SIGSTOP');
        try {
            await this.report(reasons);
            const wanted = await this.confirm(
                'Restart and discard state? [y/N] ',
                this.signals.aborted,
            );
            if (wanted && !this.signals.received) await this.restart(project);
            else await this.report('kept the running program and its old definitions');
        } finally {
            child.signal('SIGCONT');
        }
    }

    /** The old program ends only once the new one is built. */
    private async restart(project: PreparedPlatformProject): Promise<void> {
        const host = this.buildHost(project);
        await this.child!.terminate();
        // Its status says how the harness ended it. A signal that came meanwhile decides instead.
        this.child = undefined;
        this.resetTerminal();
        if (this.signals.received) return;
        this.start(host);
        say('restarted the program');
    }
}
