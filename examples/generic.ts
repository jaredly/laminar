type N_List<l_constructor_u2f_List_u2f_nil_u2f_q0> =
  | { readonly tag: "nil"; readonly items: readonly [] }
  | {
      readonly tag: "cons";
      readonly items: readonly [
        l_constructor_u2f_List_u2f_nil_u2f_q0,
        N_List<l_constructor_u2f_List_u2f_nil_u2f_q0>
      ];
    };
type N_Option<l_constructor_u2f_Option_u2f_Some_u2f_q0> =
  | {
      readonly tag: "Some";
      readonly items: readonly [l_constructor_u2f_Option_u2f_Some_u2f_q0];
    }
  | { readonly tag: "None"; readonly items: readonly [] };

const rt = createRuntime({ debug: false });
function l_unit_u2f_definition_u2f_identity<
  l_unit_u2f_definition_u2f_identity_u2f_q0
>(
  a0: l_unit_u2f_definition_u2f_identity_u2f_q0
): l_unit_u2f_definition_u2f_identity_u2f_q0 {
  const entryContext = rt.context();
  const pending: {
    ok: () => void;
    lens: () => void;
    prepare: () => void;
    raised: () => void;
  }[] = [];
  const drain = (raised: boolean, lens = false) => {
    while (pending.length) {
      const step = pending.pop()!;
      if (raised) step.raised();
      else if (lens) step.lens();
      else step.ok();
    }
  };
  const settle = (
    result: l_unit_u2f_definition_u2f_identity_u2f_q0
  ): l_unit_u2f_definition_u2f_identity_u2f_q0 => {
    drain(false);
    return result;
  };
  try {
    tail: while (true) {
      let l_unit_u2f_definition_u2f_identity_u2f_p65: unknown;
      const ownedState = rt.ownedLenses();
      l_unit_u2f_definition_u2f_identity_u2f_p65 = a0;
      const l_unit_u2f_definition_u2f_identity_u2f_v0: l_unit_u2f_definition_u2f_identity_u2f_q0 =
        (() => {
          const value =
            l_unit_u2f_definition_u2f_identity_u2f_p65 as l_unit_u2f_definition_u2f_identity_u2f_q0;
          l_unit_u2f_definition_u2f_identity_u2f_p65 = EMPTY;
          return value;
        })();
      rt.dispose(
        rt
          .project<null, null>(
            rt.ref<unknown, unknown>(
              () => l_unit_u2f_definition_u2f_identity_u2f_p65,
              (v) => {
                l_unit_u2f_definition_u2f_identity_u2f_p65 = v;
              }
            ),
            []
          )
          .replace(EMPTY)
      );
      ownedState.checkExit();
      return settle(l_unit_u2f_definition_u2f_identity_u2f_v0);
    }
  } catch (error) {
    if (error instanceof LaminarThrow) drain(true);
    throw error;
  } finally {
    rt.restoreContext(entryContext);
  }
}

export function disposalCount() {
  return rt.disposalCount();
}
export function main(host: TsHost = {}) {
  rt.setHost(host);
  return ((): readonly [number, boolean] => {
    const ownedState = rt.ownedLenses();
    const l_unit_u2f_expression_u2f_0_u2f_v0: (a0: number) => number = (
      a0: number
    ) => l_unit_u2f_definition_u2f_identity<number>(a0);
    const l_unit_u2f_expression_u2f_0_u2f_v1: number = 42;
    const l_unit_u2f_expression_u2f_0_u2f_v2: number =
      l_unit_u2f_expression_u2f_0_u2f_v0(l_unit_u2f_expression_u2f_0_u2f_v1);
    const l_unit_u2f_expression_u2f_0_u2f_v3: (a0: boolean) => boolean = (
      a0: boolean
    ) => l_unit_u2f_definition_u2f_identity<boolean>(a0);
    const l_unit_u2f_expression_u2f_0_u2f_v4: boolean = true;
    const l_unit_u2f_expression_u2f_0_u2f_v5: boolean =
      l_unit_u2f_expression_u2f_0_u2f_v3(l_unit_u2f_expression_u2f_0_u2f_v4);
    const l_unit_u2f_expression_u2f_0_u2f_v6: readonly [number, boolean] = [
      l_unit_u2f_expression_u2f_0_u2f_v2,
      l_unit_u2f_expression_u2f_0_u2f_v5,
    ];
    ownedState.checkExit();
    return l_unit_u2f_expression_u2f_0_u2f_v6;
  })();
}
export function* startProgram(host: TsHost = {}) {
  rt.setHost(host);
  return ((): readonly [number, boolean] => {
    const ownedState = rt.ownedLenses();
    const l_unit_u2f_expression_u2f_0_u2f_v0: (a0: number) => number = (
      a0: number
    ) => l_unit_u2f_definition_u2f_identity<number>(a0);
    const l_unit_u2f_expression_u2f_0_u2f_v1: number = 42;
    const l_unit_u2f_expression_u2f_0_u2f_v2: number =
      l_unit_u2f_expression_u2f_0_u2f_v0(l_unit_u2f_expression_u2f_0_u2f_v1);
    const l_unit_u2f_expression_u2f_0_u2f_v3: (a0: boolean) => boolean = (
      a0: boolean
    ) => l_unit_u2f_definition_u2f_identity<boolean>(a0);
    const l_unit_u2f_expression_u2f_0_u2f_v4: boolean = true;
    const l_unit_u2f_expression_u2f_0_u2f_v5: boolean =
      l_unit_u2f_expression_u2f_0_u2f_v3(l_unit_u2f_expression_u2f_0_u2f_v4);
    const l_unit_u2f_expression_u2f_0_u2f_v6: readonly [number, boolean] = [
      l_unit_u2f_expression_u2f_0_u2f_v2,
      l_unit_u2f_expression_u2f_0_u2f_v5,
    ];
    ownedState.checkExit();
    return l_unit_u2f_expression_u2f_0_u2f_v6;
  })();
}
