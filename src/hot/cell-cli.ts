/**
 * A terminal REPL with no running program: every cell is checked on top of the accepted
 * declarations and run from scratch on one engine. `laminar repl` uses it for a session with no
 * file, and for the engines that cannot attach to a running program. Like `./cli.ts`, every side
 * effect is injected.
 */
import { BackendDiagnostic } from '../backend/target.ts';
import { continuationPrompt, readReplCell } from '../repl-input.ts';
import type { ReplEngine, ReplEngineHost } from '../repl-engines.ts';
import { prepareReplCell, type ReplChecker, type ReplFragment, type ReplOutcome } from '../repl.ts';
import { renderOutcome, type HotCliInput, type HotCliOutput } from './cli.ts';

export type CellCliOptions = {
    engine: ReplEngine;
    /** Checks a cell against a document; without one a cell is standalone source. */
    check?: ReplChecker;
    input: Pick<HotCliInput, 'line' | 'key'>;
    output: HotCliOutput;
    optimizationMemo?: ReplEngineHost['optimizationMemo'];
};

/** Run one cell on an engine, answering the input it asks for from the terminal. */
export function runCell(
    accepted: readonly ReplFragment[],
    cell: { id: string; text: string },
    { engine, check, input, output, optimizationMemo }: CellCliOptions,
): ReplOutcome {
    const prepared = prepareReplCell(accepted, cell, check ? { check } : {});
    if (prepared.kind === 'done') return prepared.outcome;
    try {
        const started = engine.start(prepared, {
            stdout: output.write,
            ...(optimizationMemo ? { optimizationMemo } : {}),
        });
        if (started.kind === 'done') return started.outcome;
        const { execution, finish, fault } = started;
        try {
            let step = execution.next();
            while (!step.done) {
                const { op } = step.value;
                if (op === 'poll') step = execution.next();
                else if (op === 'input') step = execution.next(input.line() ?? '');
                else if (op === 'key') step = execution.next(input.key() ?? '');
                else
                    return fault(
                        new BackendDiagnostic(
                            'repl-host-request',
                            `the cell asked the host for \`${op}\`, which this REPL does not provide`,
                        ),
                    );
            }
            return finish(step.value);
        } catch (error) {
            return fault(error);
        }
    } catch (error) {
        return prepared.fault(error);
    }
}

/** Read and run cells until the input ends or `:quit`. Returns the process status. */
export function runCellCli(options: CellCliOptions): number {
    const { input, output } = options;
    const say = (text: string): void => output.write(text + '\n');
    const ledger: ReplFragment[] = [];
    let nextCell = 0;
    for (;;) {
        output.write('repl> ');
        const line = readReplCell(
            () => input.line(),
            () => output.write(continuationPrompt),
        );
        if (line === undefined) return 0;
        const command = line.trim();
        if (!command) continue;
        if (command.startsWith(':')) {
            if (command === ':quit' || command === ':q') return 0;
            if (command === ':help') {
                say('commands:');
                say('  :help     show this help');
                say('  :quit     exit (also :q)');
                say('A cell goes on until it is complete; a blank line submits it as it is.');
            } else output.error(`unknown command: ${command} (try :help)\n`);
            continue;
        }
        const outcome = runCell(ledger, { id: String(nextCell++), text: line }, options);
        const rendered = renderOutcome(outcome);
        if (rendered) {
            if (outcome.kind === 'error') output.error(rendered + '\n');
            else say(rendered);
        }
        if (outcome.kind === 'declared') ledger.push(outcome.fragment);
        else if (outcome.kind === 'value' && outcome.fragment) ledger.push(outcome.fragment);
    }
}
