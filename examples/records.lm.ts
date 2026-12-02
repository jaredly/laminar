const rt = createRuntime({ debug: false });
function main_2(): { readonly age: number; readonly name: string } {
  let person: unknown;
  const tmp: string = "Lam";
  const tmp_2: { readonly age: number; readonly name: string } = {
    ["age"]: 5,
    ["name"]: tmp,
  };
  person = tmp_2;

  const tmp_3: Lens<
    { readonly age: number; readonly name: string },
    { readonly age: number; readonly name: string }
  > = rt.project<
    { readonly age: number; readonly name: string },
    { readonly age: number; readonly name: string }
  >(
    rt.ref<unknown, unknown>(
      () => person,
      (v) => {
        person = v;
      }
    ),
    []
  );
  let tmp_4: string;
  {
    const tmp_5 = tmp_3;

    const tmp_6: Lens<string, string> = rt.project<string, string>(
      rt.ref<unknown, unknown>(
        () => person,
        (v) => {
          person = v;
        }
      ),
      ["name"]
    );
    const tmp_7: string = "Yes";
    const tmp_8: string = rt.swap(tmp_6, tmp_7) as string;
    tmp_5.finish();
    tmp_4 = tmp_8;
  }
  const tmp_9: { readonly age: number; readonly name: string } = (() => {
    const value = person as { readonly age: number; readonly name: string };
    person = EMPTY;
    return value;
  })();
  return tmp_9;
}

export function disposalCount() {
  return rt.disposalCount();
}
function program(): { readonly age: number; readonly name: string } {
  return main_2();
}
export function main(host: TsHost = {}) {
  rt.setHost(host);
  return program();
}
export function* startProgram(host: TsHost = {}) {
  rt.setHost(host);
  return program();
}
