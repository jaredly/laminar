import { createChat } from './host.js';

const connect = document.querySelector<HTMLButtonElement>('#connect')!;
const disconnect = document.querySelector<HTMLButtonElement>('#disconnect')!;
const status = document.querySelector<HTMLElement>('#status')!;
const log = document.querySelector<HTMLElement>('#log')!;
const form = document.querySelector<HTMLFormElement>('#command')!;
const input = document.querySelector<HTMLInputElement>('#line')!;
const send = document.querySelector<HTMLButtonElement>('#send')!;

let chat: ReturnType<typeof createChat> | undefined;

function line(text: string, error: boolean): void {
    const item = document.createElement('li');
    item.textContent = text;
    if (error) item.className = 'error';
    log.append(item);
    if (log.children.length > 500) log.firstElementChild?.remove();
    log.scrollTop = log.scrollHeight;
}

async function start(): Promise<void> {
    if (chat) return;
    const url = new URL('/ws', location.href);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const session = createChat(url.href, {
        ready() {
            status.textContent = 'Connected';
            input.disabled = send.disabled = false;
            input.focus();
        },
        line,
    });
    chat = session;
    status.textContent = 'Connecting…';
    connect.disabled = true;
    disconnect.disabled = false;
    try {
        await session.run(8000);
    } catch (error) {
        line(`Client error: ${error instanceof Error ? error.message : String(error)}`, true);
    } finally {
        chat = undefined;
        status.textContent = 'Disconnected';
        connect.disabled = false;
        disconnect.disabled = input.disabled = send.disabled = true;
        input.value = '';
        connect.focus();
    }
}

connect.onclick = () => {
    void start();
};
disconnect.onclick = () => {
    disconnect.disabled = input.disabled = send.disabled = true;
    status.textContent = 'Disconnecting…';
    chat?.disconnect();
};
form.onsubmit = (event) => {
    event.preventDefault();
    if (!chat || input.disabled || !input.value.trim()) return;
    if (!chat.submit(input.value)) line('Too many pending commands.', true);
    input.value = '';
};
window.addEventListener('pagehide', () => {
    chat?.disconnect();
});
