import GeneratedItem

open Generated

/-- The original title must be nonempty so that a saved title is accepted on replay. -/
def ValidItem : Item → Prop
  | .mk (_, title) => (title == "") = false

theorem refused_edit_preserves_item (edit : Item.Edit) (before after : Item)
    (refused : Item.Edit.apply edit before = (none, after)) : after = before := by
  obtain ⟨done, title⟩ := before
  cases edit with
  | Title next =>
    cases h : (next == "") with
    | false =>
      have impossible : (some (Item.Edit.Title title), Item.mk (done, next)) =
          (none, after) := by
        simpa only [Item.Edit.apply, h] using refused
      cases impossible
    | true =>
      have same : ((none : Option Item.Edit), Item.mk (done, title)) = (none, after) := by
        simpa only [Item.Edit.apply, h] using refused
      exact (congrArg Prod.snd same).symm
  | Done next =>
    have impossible : (some (Item.Edit.Done done), Item.mk (next, title)) =
        (none, after) := refused
    cases impossible

theorem accepted_edit_preserves_validity (edit inverse : Item.Edit) (before after : Item)
    (valid : ValidItem before)
    (accepted : Item.Edit.apply edit before = (some inverse, after)) : ValidItem after := by
  obtain ⟨done, title⟩ := before
  cases edit with
  | Title next =>
    cases h : (next == "") with
    | false =>
      have updated : (some (Item.Edit.Title title), Item.mk (done, next)) =
          (some inverse, after) := by
        simpa only [Item.Edit.apply, h] using accepted
      cases updated
      exact h
    | true =>
      have impossible : (none, Item.mk (done, title)) = (some inverse, after) := by
        simpa only [Item.Edit.apply, h] using accepted
      cases impossible
  | Done next =>
    have updated : (some (Item.Edit.Done done), Item.mk (next, title)) =
        (some inverse, after) := accepted
    cases updated
    exact valid

theorem inverse_restores_valid_item (edit inverse : Item.Edit) (before after : Item)
    (valid : ValidItem before)
    (accepted : Item.Edit.apply edit before = (some inverse, after)) :
    Item.Edit.apply inverse after = (some edit, before) := by
  obtain ⟨done, title⟩ := before
  cases edit with
  | Title next =>
    cases h : (next == "") with
    | false =>
      have updated : (some (Item.Edit.Title title), Item.mk (done, next)) =
          (some inverse, after) := by
        simpa only [Item.Edit.apply, h] using accepted
      cases updated
      change (title == "") = false at valid
      unfold Item.Edit.apply
      dsimp only
      rw [valid]
    | true =>
      have impossible : (none, Item.mk (done, title)) = (some inverse, after) := by
        simpa only [Item.Edit.apply, h] using accepted
      cases impossible
  | Done next =>
    have updated : (some (Item.Edit.Done done), Item.mk (next, title)) =
        (some inverse, after) := accepted
    cases updated
    rfl

#print axioms refused_edit_preserves_item
#print axioms accepted_edit_preserves_validity
#print axioms inverse_restores_valid_item
