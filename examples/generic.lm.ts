const rt = createRuntime({ debug: false });
function identity<T>(x: T): T {
  return x;
}

export function disposalCount() {
  return rt.disposalCount();
}
function program(): readonly [number, boolean] {
  return [identity<number>(42), identity<boolean>(true)];
}
export function main(host: TsHost = {}) {
  rt.setHost(host);
  return program();
}
export function* startProgram(host: TsHost = {}) {
  rt.setHost(host);
  return program();
}
