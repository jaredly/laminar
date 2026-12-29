-- Written without a Lean toolchain at hand, and not checked yet.
import GeneratedTreeWalk

open Generated

def holds : Tree → Bool
  | .Tip => false
  | .Node left value right => holds left || value || holds right

private theorem walk_finds (visit : Bool → Bool → Unit → Unit × Bool × Unit)
    (step : ∀ value found, visit value found () = ((), found || value, ())) (tree : Tree) :
    ∀ found, Tree.walkShared tree found () visit = ((), found || holds tree, ()) := by
  induction tree with
  | Tip => intro found; cases found <;> rfl
  | Node left value right ihLeft ihRight =>
      intro found
      simp only [Tree.walkShared, ihLeft, step, ihRight, holds, Bool.or_assoc]

theorem tree_loop_finds (tree : Tree) : anyInTree tree = holds tree := by
  simp only [anyInTree]
  rw [walk_finds]
  case step => intro value found; cases value <;> cases found <;> rfl
  all_goals simp

#print axioms tree_loop_finds
