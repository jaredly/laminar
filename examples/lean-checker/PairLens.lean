import GeneratedPairLens

open Generated

theorem replace_first_preserves_second (pair : Bool × Bool) (value : Bool) :
    replaceFirst pair value = (value, pair.2) := by
  cases pair
  rfl

#print axioms replace_first_preserves_second
