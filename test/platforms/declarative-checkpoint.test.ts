import { afterAll, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { emitProject, prepareProject } from '@/src/platform-project.ts';
import { declarativeUiIn, temporaryDirectory } from '../dev/helpers.ts';

const probe = `
    fn probeView(~state: ~Int): View(Ui.Action(Int)) { View.text("\${state}") }
    fn probeOwners(~state: ~Int): List(String) { ["test"] }

    fn lateCheckpoint(mail: Chan(Mail(Int)), job: Job) {
        chanRecv(job.stop)
        let pending = ~async checkpoint(mail, job.id, fn (mut ~state: mut ~Int) {
            state := state + 1
            ()
        })
        // Queue the old job's checkpoint before letting the owner finish cancellation.
        sleep(0)
        chanSend(job.joined, ())
        Task.await(~pending)
        chanSend(mail, Mail.Input(Event.Unmount))
    }

    fn oldJob(): Job {
        {id: 1, owner: Some("test"), slot: Some("read"), stop: chanNew(), joined: chanNew()}
    }

    fn initialFrames(): List(Frame(Int)) { [(0, [(0, Click(Ui.cancel("test", "read")))])] }

    fn staleProbe() {
        let mail = chanNew()
        let old = oldJob()
        let worker = ~async lateCheckpoint(mail, old)
        let click = ~async chanSend(mail, Mail.Input(Event.Click(0, 0, 1)))
        let mut state = 0
        loop(mail, probeView, probeOwners, ~state, initialFrames(), 1, 2, [old])
        Task.await(~worker)
        Task.await(~click)
        Browser.present(1, Dom.Text("\${state}"))
    }
`;

const roots: string[] = [];
afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
});

for (const optimize of [false, true]) {
    test(`a queued checkpoint is acknowledged after its job is invalidated (optimize=${optimize})`, async () => {
        const root = temporaryDirectory();
        roots.push(root);
        const project = declarativeUiIn(root, 'stream');
        const main = 'apps/stream/main.lm';
        project.edit('platform/Driver.lm', 'import Browser', 'import Browser\nimport Dom');
        project.edit('platform/Driver.lm', 'impl Driver {', `impl Driver {${probe}`);
        project.edit('platform/entry.lm', 'Driver.run(init, view, owners)', 'Driver.staleProbe()');
        const output = emitProject(
            prepareProject({
                file: project.path(main),
                text: project.read(main),
                sourceId: project.path(main),
                target: 'ts-browser',
                typeErrors: 'strict',
            }),
            { optimize },
        );
        const generated = 'host/ts-browser/laminar_generated/';
        for (const file of output.files) {
            if (file.path.startsWith(generated)) project.write(file.path, file.text);
        }
        const { createProgram } = await import(project.path(`${generated}program.ts`));
        const presented: unknown[] = [];
        const unexpected = () => {
            throw new Error('Unexpected browser operation in checkpoint probe');
        };
        await createProgram({
            browserPresent(_frame: number, tree: unknown) {
                presented.push(tree);
                return null;
            },
            browserIsMounted: (mount: number) => mount === 1,
            browserNextEvent: unexpected,
            streamReserve: unexpected,
            streamRelease: unexpected,
            streamRead: unexpected,
        }).platformRun();
        expect(presented).toEqual([{ tag: 'Text', items: ['0'] }]);
    }, 120_000);
}
