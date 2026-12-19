/** Runtime-service table shapes and task-service slots. Pure data, shared by the platform manifest and the runtime. */
export type ServiceBindingInput = { service: string; version: number; effects: readonly string[] };

export type RuntimeServiceTable = {
    schemaVersion: 1;
    operations: Readonly<Record<string, ServiceBindingInput>>;
    slots?: Partial<Record<TaskServiceSlot, string>>;
};

export const taskServiceSlots = ['spawn', 'chanNew', 'chanSend', 'chanRecv', 'sleep'] as const;
export type TaskServiceSlot = (typeof taskServiceSlots)[number];
