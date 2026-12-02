type List<T> =
  | { readonly tag: "nil"; readonly items: readonly [] }
  | { readonly tag: "cons"; readonly items: readonly [T, List<T>] };
type Option<T> =
  | { readonly tag: "Some"; readonly items: readonly [T] }
  | { readonly tag: "None"; readonly items: readonly [] };

const rt = createRuntime({ debug: false });
function replace<T>(needle: T, repl: T, lst: Lens<List<T>, List<T>>): null {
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
  const settle = (result: null): null => {
    drain(false);
    return result;
  };
  try {
    tail: while (true) {
      let needle_2: unknown;
      let repl_2: unknown;
      let lst_2: unknown;
      let one: unknown;
      let tmp_19: unknown;
      needle_2 = needle;
      repl_2 = repl;
      lst_2 = lst;
      const tmp: Lens<List<T>, List<T>> = rt.borrow<List<T>, List<T>>(
        lst_2 as Lens<unknown, unknown>,
        []
      );
      const tmp_2 = tmp;

      const tmp_3: Lens<List<T>, List<T>> = rt.borrow<List<T>, List<T>>(
        lst_2 as Lens<unknown, unknown>,
        []
      );
      {
        const matched: List<T> = rt.read(tmp_3) as List<T>;
        if (matched.tag === "cons" && true && true) {
          const held = rt.cell<readonly [T, List<T>], unknown>([
            matched.items[0],
            matched.items[1],
          ] as unknown as readonly [T, List<T>]);
          const tmp_4 = rt.scoped(held, () => {
            tmp_3.replace(
              markReported(
                {
                  tag: "cons",
                  items: [
                    (rt.read(held) as unknown as readonly [T, List<T>])[0],
                    (rt.read(held) as unknown as readonly [T, List<T>])[1],
                  ],
                },
                undefined
              ) as unknown as never
            );
            tmp_3.finish();
          });
          one = tmp_4;
          const tmp_5: (a0: T, a1: T) => boolean = (a0: T, a1: T): boolean =>
            scalarEqual(a0, a1);
          const tmp_6: Lens<T, T> = rt.borrow<T, T>(
            one as Lens<unknown, unknown>,
            [0]
          );
          const tmp_7: (a0: Lens<T, T>) => T = (a0: Lens<T, T>): T =>
            rt.copy(rt.read(a0));
          const tmp_8: T = (() => {
            tmp_6.replace(tmp_6.peek() as T as unknown as T);
            let result: T;
            try {
              result = tmp_7(tmp_6);
            } catch (error) {
              if (!(error instanceof LaminarThrow)) throw error;
              tmp_6.finish();
              throw error;
            }
            tmp_6.finish();
            return result;
          })();
          const tmp_9: Lens<T, T> = rt.project<T, T>(
            rt.ref<unknown, unknown>(
              () => needle_2,
              (v) => {
                needle_2 = v;
              }
            ),
            []
          );
          const tmp_10: (a0: Lens<T, T>) => T = (a0: Lens<T, T>): T =>
            rt.copy(rt.read(a0));
          const tmp_11: T = (() => {
            tmp_9.replace(tmp_9.peek() as T as unknown as T);
            let result: T;
            try {
              result = tmp_10(tmp_9);
            } catch (error) {
              if (!(error instanceof LaminarThrow)) throw error;
              tmp_9.finish();
              throw error;
            }
            tmp_9.finish();
            return result;
          })();
          const tmp_12: boolean = tmp_5(tmp_8, tmp_11);
          {
            const matched: boolean = tmp_12 as boolean;
            if (scalarEqual(matched, true)) {
              const tmp_13: Lens<T, T> = rt.borrow<T, T>(
                one as Lens<unknown, unknown>,
                [0]
              );
              const tmp_14: T = (() => {
                const value = repl_2 as T;
                repl_2 = EMPTY;
                return value;
              })();
              rt.swap(tmp_13, tmp_14) as T;
              tmp_4.finish();
              tmp_2.finish();
              return settle(null);
            }
            if (scalarEqual(matched, false)) {
              const tmp_15: Lens<List<T>, List<T>> = rt.borrow<
                List<T>,
                List<T>
              >(one as Lens<unknown, unknown>, [1]);
              const tmp_16: T = (() => {
                const value = needle_2 as T;
                needle_2 = EMPTY;
                return value;
              })();
              const tmp_17: T = (() => {
                const value = repl_2 as T;
                repl_2 = EMPTY;
                return value;
              })();
              pending.push({
                ok: () => {
                  tmp_15.finish();
                  tmp_4.finish();
                  tmp_2.finish();
                },
                lens: () => {
                  tmp_15.finish();
                  tmp_4.finish();
                  tmp_2.finish();
                },
                prepare: () => {},
                raised: () => {
                  tmp_15.finish();
                },
              });
              tmp_15.replace(tmp_15.peek() as List<T> as unknown as List<T>);
              needle = tmp_16 as unknown as T;
              repl = tmp_17 as unknown as T;
              lst = tmp_15 as unknown as Lens<List<T>, List<T>>;
              continue tail;
            }
            throw new LaminarTrap("unmatched-case");
          }
        }
        if (matched.tag === "nil" && true) {
          const held = rt.cell<null, unknown>(null as unknown as null);
          const tmp_18 = rt.scoped(held, () => {
            tmp_3.replace(
              markReported(
                { tag: "nil", items: [] },
                undefined
              ) as unknown as never
            );
            tmp_3.finish();
          });
          tmp_19 = tmp_18;
          tmp_18.finish();
          tmp_2.finish();
          return settle(null);
        }
        throw new LaminarTrap("unmatched-case");
      }
    }
  } catch (error) {
    if (error instanceof LaminarThrow) drain(true);
    throw error;
  }
}
function find<T>(
  needle: T,
  lst: Lens<List<T>, List<T>>
): Lens<Option<T>, Option<T>> {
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
    result: Lens<Option<T>, Option<T>>
  ): Lens<Option<T>, Option<T>> => {
    for (let k = pending.length - 1; k >= 0; k--) pending[k]!.prepare();
    return rt.scoped(result, () => drain(false, true));
  };
  try {
    tail: while (true) {
      let needle_2: unknown;
      let lst_2: unknown;
      let one: unknown;
      let tmp_18: unknown;
      needle_2 = needle;
      lst_2 = lst;
      const tmp: Lens<List<T>, List<T>> = rt.borrow<List<T>, List<T>>(
        lst_2 as Lens<unknown, unknown>,
        []
      );
      const tmp_2 = tmp;

      const tmp_3: Lens<List<T>, List<T>> = rt.borrow<List<T>, List<T>>(
        lst_2 as Lens<unknown, unknown>,
        []
      );
      {
        const matched: List<T> = rt.read(tmp_3) as List<T>;
        if (matched.tag === "cons" && true && true) {
          const held = rt.cell<readonly [T, List<T>], unknown>([
            matched.items[0],
            matched.items[1],
          ] as unknown as readonly [T, List<T>]);
          const tmp_4 = rt.scoped(held, () => {
            tmp_3.replace(
              markReported(
                {
                  tag: "cons",
                  items: [
                    (rt.read(held) as unknown as readonly [T, List<T>])[0],
                    (rt.read(held) as unknown as readonly [T, List<T>])[1],
                  ],
                },
                undefined
              ) as unknown as never
            );
            tmp_3.finish();
          });
          one = tmp_4;
          const tmp_5: (a0: T, a1: T) => boolean = (a0: T, a1: T): boolean =>
            scalarEqual(a0, a1);
          const tmp_6: Lens<T, T> = rt.borrow<T, T>(
            one as Lens<unknown, unknown>,
            [0]
          );
          const tmp_7: (a0: Lens<T, T>) => T = (a0: Lens<T, T>): T =>
            rt.copy(rt.read(a0));
          const tmp_8: T = (() => {
            tmp_6.replace(tmp_6.peek() as T as unknown as T);
            let result: T;
            try {
              result = tmp_7(tmp_6);
            } catch (error) {
              if (!(error instanceof LaminarThrow)) throw error;
              tmp_6.finish();
              throw error;
            }
            tmp_6.finish();
            return result;
          })();
          const tmp_9: Lens<T, T> = rt.project<T, T>(
            rt.ref<unknown, unknown>(
              () => needle_2,
              (v) => {
                needle_2 = v;
              }
            ),
            []
          );
          const tmp_10: (a0: Lens<T, T>) => T = (a0: Lens<T, T>): T =>
            rt.copy(rt.read(a0));
          const tmp_11: T = (() => {
            tmp_9.replace(tmp_9.peek() as T as unknown as T);
            let result: T;
            try {
              result = tmp_10(tmp_9);
            } catch (error) {
              if (!(error instanceof LaminarThrow)) throw error;
              tmp_9.finish();
              throw error;
            }
            tmp_9.finish();
            return result;
          })();
          const tmp_12: boolean = tmp_5(tmp_8, tmp_11);
          {
            const matched: boolean = tmp_12 as boolean;
            if (scalarEqual(matched, true)) {
              const tmp_13: Lens<T, T> = rt.borrow<T, T>(
                one as Lens<unknown, unknown>,
                [0]
              );
              const tmp_14: Lens<Option<T>, Option<T>> = rt.constructorLens(
                "Some",
                [tmp_13] as const,
                undefined
              );
              return settle(
                rt.scoped(tmp_14, () => {
                  tmp_4.finish();
                  tmp_2.finish();
                })
              );
            }
            if (scalarEqual(matched, false)) {
              const tmp_15: Lens<List<T>, List<T>> = rt.borrow<
                List<T>,
                List<T>
              >(one as Lens<unknown, unknown>, [1]);
              const tmp_16: T = (() => {
                const value = needle_2 as T;
                needle_2 = EMPTY;
                return value;
              })();
              pending.push({
                ok: () => {
                  tmp_15.finish();
                  tmp_4.finish();
                  tmp_2.finish();
                },
                lens: () => {
                  tmp_15.finish();
                  tmp_4.finish();
                  tmp_2.finish();
                },
                prepare: () => {},
                raised: () => {
                  tmp_15.finish();
                },
              });
              tmp_15.replace(tmp_15.peek() as List<T> as unknown as List<T>);
              needle = tmp_16 as unknown as T;
              lst = tmp_15 as unknown as Lens<List<T>, List<T>>;
              continue tail;
            }
            throw new LaminarTrap("unmatched-case");
          }
        }
        if (matched.tag === "nil" && true) {
          const held = rt.cell<null, unknown>(null as unknown as null);
          const tmp_17 = rt.scoped(held, () => {
            tmp_3.replace(
              markReported(
                { tag: "nil", items: [] },
                undefined
              ) as unknown as never
            );
            tmp_3.finish();
          });
          tmp_18 = tmp_17;
          const tmp_19: Lens<Option<T>, Option<T>> = rt.constructorLens(
            "None",
            [] as const,
            undefined
          );
          return settle(
            rt.scoped(tmp_19, () => {
              tmp_17.finish();
              tmp_2.finish();
            })
          );
        }
        throw new LaminarTrap("unmatched-case");
      }
    }
  } catch (error) {
    if (error instanceof LaminarThrow) drain(true);
    throw error;
  }
}

export function disposalCount() {
  return rt.disposalCount();
}
function program(): List<number> {
  let x: unknown;
  let tmp_12: unknown;
  let one: unknown;
  let tmp_18: unknown;
  const tmp: List<number> = { tag: "nil", items: [] };
  const tmp_2: List<number> = { tag: "cons", items: [4, tmp] };
  const tmp_3: List<number> = { tag: "cons", items: [3, tmp_2] };
  const tmp_4: List<number> = { tag: "cons", items: [2, tmp_3] };
  const tmp_5: List<number> = { tag: "cons", items: [1, tmp_4] };
  x = tmp_5;

  const tmp_6: Lens<List<number>, List<number>> = rt.project<
    List<number>,
    List<number>
  >(
    rt.ref<unknown, unknown>(
      () => x,
      (v) => {
        x = v;
      }
    ),
    []
  );
  (() => {
    tmp_6.replace(tmp_6.peek() as List<number> as unknown as List<number>);
    let result: null;
    try {
      result = replace<number>(2, 5, tmp_6);
    } catch (error) {
      if (!(error instanceof LaminarThrow)) throw error;
      tmp_6.finish();
      throw error;
    }
    tmp_6.finish();
    return result;
  })();
  let tmp_7: List<number>;
  {
    const tmp_8: Lens<List<number>, List<number>> = rt.project<
      List<number>,
      List<number>
    >(
      rt.ref<unknown, unknown>(
        () => x,
        (v) => {
          x = v;
        }
      ),
      []
    );
    const tmp_9: Lens<Option<number>, Option<number>> = (() => {
      tmp_8.replace(tmp_8.peek() as List<number> as unknown as List<number>);
      let result: Lens<Option<number>, Option<number>>;
      try {
        result = find<number>(3, tmp_8);
      } catch (error) {
        if (!(error instanceof LaminarThrow)) throw error;
        tmp_8.finish();
        throw error;
      }
      return rt.scoped(result, () => {
        tmp_8.finish();
      });
    })();
    let tmp_10: null;
    {
      const tmp_11 = tmp_9;

      tmp_12 = tmp_11;

      const tmp_13: Lens<Option<number>, Option<number>> = rt.borrow<
        Option<number>,
        Option<number>
      >(tmp_12 as Lens<unknown, unknown>, []);
      const tmp_19: null = (() => {
        const matched: Option<number> = rt.read(tmp_13) as Option<number>;
        if (matched.tag === "Some" && true) {
          const held = rt.cell<number, unknown>(
            matched.items[0] as unknown as number
          );
          const tmp_14 = rt.scoped(held, () => {
            tmp_13.replace(
              markReported(
                { tag: "Some", items: [rt.read(held) as unknown as number] },
                undefined
              ) as unknown as never
            );
            tmp_13.finish();
          });
          one = tmp_14;
          const result = (() => {
            const tmp_15: Lens<number, number> = rt.borrow<number, number>(
              one as Lens<unknown, unknown>,
              []
            );
            rt.swap(tmp_15, 3) as number;
            let tmp_16: null;
            {
              tmp_16 = null;
            }
            tmp_14.finish();
            return tmp_16;
          })();
          return (() => {
            return result;
          })();
        }
        if (matched.tag === "None" && true) {
          const held = rt.cell<null, unknown>(null as unknown as null);
          const tmp_17 = rt.scoped(held, () => {
            tmp_13.replace(
              markReported(
                { tag: "None", items: [] },
                undefined
              ) as unknown as never
            );
            tmp_13.finish();
          });
          tmp_18 = tmp_17;
          const result = (() => {
            tmp_17.finish();
            return null;
          })();
          return (() => {
            return result;
          })();
        }
        throw new LaminarTrap("unmatched-case");
      })();
      tmp_11.finish();
      tmp_10 = tmp_19;
    }
    let tmp_20: List<number>;
    {
      const tmp_21: List<number> = (() => {
        const value = x as List<number>;
        x = EMPTY;
        return value;
      })();
      tmp_20 = tmp_21;
    }
    tmp_7 = tmp_20;
  }
  return tmp_7;
}
export function main(host: TsHost = {}) {
  rt.setHost(host);
  return program();
}
export function* startProgram(host: TsHost = {}) {
  rt.setHost(host);
  return program();
}
