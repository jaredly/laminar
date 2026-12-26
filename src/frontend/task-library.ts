// The compiler-supplied `Task` module, which `async` and the names in `Task` come from
// (docs/plans/async-plan.md).
//
// This is ordinary Laminar source, parsed and checked like any dependency. It joins only programs
// that write `async` or name `Task`, so any other program keeps its module graph. It alone sees the
// natives `taskStart`, `taskWait`, `taskEnd` and `taskDetach` (`src/runtime-imports.ts`), which are
// all that a target has to implement.
import { declarationIdentity } from './identity.ts';

/** The virtual module's path and identity. The basename must be the exported type's name. */
export const taskModulePath = '/laminar/Task.lm';
export const taskModuleId = 'laminar:task';
export const taskTypeName = 'Task';

/** The type `Task`, and the member that `~async f(x)` calls, whatever a file calls them. */
export const taskType = declarationIdentity(taskModuleId, [taskTypeName]);
export const taskStart = declarationIdentity(taskModuleId, [taskTypeName, 'start']);

export const taskLibrarySource = `// A call that runs beside the code that started it, and gives a \`t\` or throws an \`e\`.
//
// What it holds is the channel that its result arrives on, by which the runtime also knows the task.
// It is linear, and only ever behind an owned lens, so there is one holder, who ends it once.
type linear opaque Task(t, e) = Chan([Ok(t), Err(e)])

impl Task {
    // \`~async f(x)\` is \`~Task.start(fn () { try f(x) })\`, with \`f\` and \`x\` evaluated first. To end
    // the lens is to cancel the task and wait until it has unwound. A cleanup is never cancelled.
    fn start(mut work): (own ~Task(t, e)!Async) ~{
        lens Task.(running) <- Task.(taskStart(work))
        taskEnd(running)
    }

    // Waits for the task to finish, and gives what it returned or throws what it threw.
    await :: (own ~Task(t, [...e])) ={[...e], !Async}> mut t
    fn await(own ~Task.(running)) {
        match taskWait(!running) {
            mut Ok(value) -> value
            mut Err(error) -> throw error
        }
    }

    // Cancels the task, and returns once it has unwound. Leaving the scope of a task does the same.
    cancel :: (own ~Task(t, e)) => mut ()
    fn cancel(own ~task) { () }

    // Lets the task outlive its scope. It is never cancelled, and ends with the program.
    detach :: (own ~Task((), [])) => mut ()
    fn detach(own ~Task.(running)) { taskDetach(!running) }
}
`;
