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
  return a0;
}

export function disposalCount() {
  return rt.disposalCount();
}
function program(): readonly [number, boolean] {
  return [
    l_unit_u2f_definition_u2f_identity<number>(42),
    l_unit_u2f_definition_u2f_identity<boolean>(true),
  ];
}
export function main(host: TsHost = {}) {
  rt.setHost(host);
  return program();
}
export function* startProgram(host: TsHost = {}) {
  rt.setHost(host);
  return program();
}
