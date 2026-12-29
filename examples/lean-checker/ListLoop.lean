-- Written without a Lean toolchain at hand, and not checked yet.
import GeneratedListLoop

open Generated

private theorem loop_finds (values : List Bool) :
    ∀ found, «anyInList$loop1» values found = (found || values.any id) := by
  induction values with
  | nil => intro found; cases found <;> rfl
  | cons value rest ih =>
      intro found
      cases value with
      | true =>
          change «anyInList$loop1» rest true = _
          exact (ih true).trans (by cases found <;> rfl)
      | false =>
          change «anyInList$loop1» rest found = _
          exact (ih found).trans (by cases found <;> rfl)

theorem list_loop_finds (values : List Bool) :
    anyInList values = values.any id :=
  loop_finds values false

#print axioms list_loop_finds
