// The compiler-supplied `Task` module, which `async` and the names in `Task` come from
// (docs/done/async-plan.md).
//
// This is ordinary Laminar source, parsed and checked like any dependency. It joins only programs
// that write `async` or name `Task`, so any other program keeps its module graph. It alone sees the
// natives `taskStart`, `taskWait`, `taskWaitAll`, `taskEnd` and
// `taskDetach` (`src/runtime-imports.ts`), which are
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

// What a task that has finished returned or threw.
fn outcome(mut result) {
    match result {
        mut Ok(value) -> value
        mut Err(error) -> throw error
    }
}

fn channels(~tasks) {
    match ~tasks {
        [] -> []
        [Task.(running), ...rest] -> [!running, ...channels(~rest)]
    }
}

// The list from a position on.
fn from(running, at) {
    match running {
        [] -> []
        [_, ...rest] -> if at == 0 { running } else { from(rest, at - 1) }
    }
}

// What the tasks of a list returned, in its order, each taken in turn. One that threw makes this
// throw, so a list that holds one that threw must start with it.
fn values(running) {
    match running {
        [] -> []
        [task, ...rest] -> {
            let mut (_, result) = taskWait([task])
            let mut value = outcome(result)
            [!value, ...values(rest)]
        }
    }
}

// What all of these returned, in their order. Waits once, so that the work is in proportion to how
// many there are.
fn gather(running) {
    let failed = taskWaitAll(running)
    values(if failed < 0 { running } else { from(running, failed) })
}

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
        let mut (_, result) = taskWait([!running])
        outcome(result)
    }

    // Waits for every task, and gives what they returned, in the order of the list. Throws the first
    // error to happen, wherever in the list it does, and the other tasks are cancelled.
    all :: (own =List(Task(t, [...e]))) ={[...e], !Async}> mut List(t)
    fn all(own ~tasks) { gather(channels(~tasks)) }

    // Waits for the first task to finish, and gives what it returned or throws what it threw. The
    // others are cancelled, and what those that also finished gave is dropped. If there are no tasks,
    // none ever finishes, so this waits until it is cancelled itself.
    race :: (own =List(Task(t, [...e]))) ={[...e], !Async}> mut t
    fn race(own ~tasks) {
        let mut (_, result) = taskWait(channels(~tasks))
        outcome(result)
    }

    // Cancels the task, and returns once it has unwound. Leaving the scope of a task does the same.
    cancel :: (own ~Task(t, e)) => mut ()
    fn cancel(own ~task) { () }

    // Lets the task outlive its scope. It is never cancelled, and ends with the program.
    detach :: (own ~Task((), [])) => mut ()
    fn detach(own ~Task.(running)) { taskDetach(!running) }
}
`;
