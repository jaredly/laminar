-- Written without a Lean toolchain at hand, and not checked yet.
import GeneratedStackWalk

open Generated

def holds : Tree → Bool
  | .Tip => false
  | .Node left value right => holds left || value || holds right

def onStack : Stack → Bool
  | .Empty => false
  | .Push tree rest => holds tree || onStack rest

/-- What a walk that finishes has found. That it finishes is not shown. -/
private theorem walk_finds (visit : Bool → Bool → Unit → Unit × Bool × Unit)
    (step : ∀ value found, visit value found () = ((), found || value, ()))
    (stack : Stack) (found : Bool) (result : Unit × Bool × Unit)
    (finished : Stack.walkShared stack found () visit = some result) :
    result.2.1 = (found || onStack stack) := by
  refine Stack.walkShared.partial_correctness (v3 := visit)
    (motive := fun stack found _ result => result.2.1 = (found || onStack stack))
    ?_ stack found () result finished
  intro walk ih stack found view result finished
  cases view
  cases stack with
  | Empty =>
      simp at finished
      subst finished
      simp [onStack]
  | Push tree rest =>
      cases tree with
      | Tip =>
          cases walked : walk rest found () with
          | none => simp [walked] at finished
          | some last =>
              have known := ih _ _ _ _ walked
              simp [walked] at finished
              subst finished
              simpa [onStack, holds] using known
      | Node left value right =>
          cases walked : walk (.Push left (.Push right rest)) (found || value) () with
          | none => simp [step, walked] at finished
          | some last =>
              have known := ih _ _ _ _ walked
              simp [step, walked] at finished
              subst finished
              cases found <;> cases value <;>
                simpa [onStack, holds, Bool.or_assoc] using known

private theorem of_bind {α β : Type} {first : Option α} {next : α → Option β} {result : β}
    (finished : first >>= next = some result) :
    ∃ value, first = some value ∧ next value = some result := by
  cases first with
  | none => simp at finished
  | some value => exact ⟨value, rfl, finished⟩

theorem stack_loop_finds (stack : Stack) (answer : Bool)
    (finished : anyOnStack stack = some answer) : answer = onStack stack := by
  simp only [anyOnStack] at finished
  obtain ⟨result, walked, given⟩ := of_bind finished
  have known := walk_finds _
    (by intro value found; cases value <;> cases found <;> rfl) stack false result walked
  simp only [Option.some.injEq] at given
  simpa [known] using given.symm

#print axioms stack_loop_finds
