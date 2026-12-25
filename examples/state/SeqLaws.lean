import GeneratedSeq

-- The namespaces encode the stable source IDs used by emit-seq-proof.ts.
open Generated.Imports.M2f_6c_69_62_2f_73_74_61_74_65_2f_53_65_71_2e_6c_6d
open Generated.Imports.M2f_65_78_61_6d_70_6c_65_73_2f_73_74_61_74_65_2f_49_74_65_6d_2e_6c_6d

abbrev Row := String × Item

private theorem place_none (rs : List Row) (id : String) (value : Item) :
    Seq.place rs none id value = some ((id, value) :: rs) := by rw [Seq.place.eq_def]

private theorem place_cons (row : Row) (rs : List Row) (target id : String) (value : Item) :
    Seq.place (row :: rs) (some target) id value =
      if row.1 == target then some (row :: (id, value) :: rs)
      else (Seq.place rs (some target) id value).map (row :: ·) := by
  obtain ⟨key, here⟩ := row
  rw [Seq.place.eq_def]
  dsimp only
  cases h : (key == target)
  · simp only [h, Bool.false_eq_true, ↓reduceIte]
    cases Seq.place rs (some target) id value <;> rfl
  · simp only [h, ↓reduceIte, place_none]

private theorem take_cons (row : Row) (rs : List Row) (id : String) (prev : Option String) :
    Seq.take (row :: rs) id prev =
      if row.1 == id then some (.mk (prev, rs, row.2))
      else (Seq.take rs id (some row.1)).map (fun
        | .mk (after, remaining, item) => .mk (after, row :: remaining, item)) := by
  obtain ⟨key, here⟩ := row
  rw [Seq.take.eq_def]
  dsimp only
  cases h : (key == id)
  · simp only [h, Bool.false_eq_true, ↓reduceIte]
    cases Seq.take rs id (some key) <;> rfl
  · simp only [h, ↓reduceIte]

private theorem has_cons (row : Row) (rs : List Row) (id : String) :
    Seq.has (row :: rs) id = (row.1 == id || Seq.has rs id) := by
  obtain ⟨key, value⟩ := row
  rw [Seq.has.eq_def]
  dsimp only
  cases h : (key == id) <;> rfl


abbrev keys (rs : List Row) := rs.map Prod.fst

private def predecessor (initial : Option String) : List Row → Option String
  | [] => initial
  | row :: rest => predecessor (some row.1) rest

private theorem has_false (rows : List Row) (id : String) :
    Seq.has rows id = false ↔ id ∉ keys rows := by
  induction rows with
  | nil =>
    exact ⟨fun _ => List.not_mem_nil, fun _ => rfl⟩
  | cons row tail ih =>
    rw [has_cons]
    cases h : (row.1 == id) with
    | false =>
      change Seq.has tail id = false ↔ id ∉ row.1 :: keys tail
      have ne := beq_eq_false_iff_ne.mp h
      exact ⟨fun no member => (List.mem_cons.mp member).elim
        (fun equal => ne equal.symm) (ih.mp no),
        fun no => ih.mpr (fun mem => no (List.mem_cons_of_mem _ mem))⟩
    | true =>
      have member : id ∈ row.1 :: keys tail :=
        List.mem_cons.mpr (Or.inl (beq_iff_eq.mp h).symm)
      exact ⟨fun impossible => Bool.noConfusion impossible, fun no => False.elim (no member)⟩

private theorem take_split (left right : List Row) (id : String) (value : Item)
    (initial : Option String) (fresh : id ∉ keys left) :
    Seq.take (left ++ (id, value) :: right) id initial =
      some (.mk (predecessor initial left, left ++ right, value)) := by
  induction left generalizing initial with
  | nil =>
    rw [List.nil_append, take_cons]
    exact if_pos (beq_iff_eq.mpr rfl)
  | cons row tail ih =>
    have neq : row.1 ≠ id := fun eq => fresh (List.mem_cons.mpr (Or.inl eq.symm))
    have freshTail : id ∉ keys tail := fun h => fresh (List.mem_cons_of_mem _ h)
    rw [List.cons_append, take_cons, if_neg (fun eq => neq (beq_iff_eq.mp eq))]
    rw [ih (some row.1) freshTail]
    rfl

private theorem take_found (rows : List Row) (id : String) (initial old : Option String)
    (remaining : List Row) (value : Item)
    (found : Seq.take rows id initial = some (.mk (old, remaining, value))) :
    ∃ left right, rows = left ++ (id, value) :: right ∧
      remaining = left ++ right ∧ old = predecessor initial left := by
  induction rows generalizing initial old remaining value with
  | nil => simp [Seq.take.eq_def] at found
  | cons row tail ih =>
    rw [take_cons] at found
    by_cases h : row.1 = id
    · have hb : (row.1 == id) = true := beq_iff_eq.mpr h
      simp only [hb, ↓reduceIte] at found
      cases found
      have same : (id, row.2) = row := by rw [← h]
      exact ⟨[], tail, by simp [same], rfl, rfl⟩
    · have hb : (row.1 == id) = false := beq_eq_false_iff_ne.mpr h
      simp only [hb, Bool.false_eq_true, ↓reduceIte] at found
      cases got : Seq.take tail id (some row.1) with
      | none => simp [got] at found
      | some result =>
        obtain ⟨prior, shorter, item⟩ := result
        rw [got] at found
        cases found
        obtain ⟨left, right, htail, shortened, prev⟩ := ih _ _ _ _ got
        exact ⟨row :: left, right, by simp [htail], by simp [shortened], prev⟩

private theorem place_found (rows next : List Row) (target : Option String) (id : String) (value : Item)
    (found : Seq.place rows target id value = some next) :
    ∃ left right, rows = left ++ right ∧ next = left ++ (id, value) :: right ∧
      target = predecessor none left := by
  cases target with
  | none =>
    rw [place_none] at found
    cases found
    exact ⟨[], rows, rfl, rfl, rfl⟩
  | some target =>
    suffices h : ∃ left right, left ≠ [] ∧ rows = left ++ right ∧
        next = left ++ (id, value) :: right ∧ some target = predecessor none left by
      obtain ⟨left, right, _, parts, next, target⟩ := h
      exact ⟨left, right, parts, next, target⟩
    induction rows generalizing next with
    | nil => simp [Seq.place.eq_def] at found
    | cons row tail ih =>
      rw [place_cons] at found
      by_cases h : row.1 = target
      · simp only [beq_iff_eq.mpr h, ↓reduceIte] at found
        cases found
        exact ⟨[row], tail, List.cons_ne_nil _ _, rfl, rfl, by simp [predecessor, h]⟩
      · simp only [beq_eq_false_iff_ne.mpr h, Bool.false_eq_true, ↓reduceIte] at found
        cases put : Seq.place tail (some target) id value with
        | none => simp [put] at found
        | some placed =>
          rw [put] at found
          cases found
          obtain ⟨left, right, nonempty, parts, next, prev⟩ := ih placed put
          cases left with
          | nil => exact False.elim (nonempty rfl)
          | cons first rest =>
            exact ⟨row :: first :: rest, right, List.cons_ne_nil _ _,
              by simp [parts], by simp [next], prev⟩

private theorem place_split (left right : List Row) (id : String) (value : Item)
    (unique : (keys left).Nodup) :
    Seq.place (left ++ right) (predecessor none left) id value =
      some (left ++ (id, value) :: right) := by
  -- Every nonempty prefix ends at an ID it contains.
  have lastMem : ∀ (row : Row) rest initialTarget,
      predecessor none (row :: rest) = some initialTarget → initialTarget ∈ keys (row :: rest) := by
    intro row rest
    induction rest generalizing row with
    | nil => intro key h; simpa [predecessor] using h.symm
    | cons next rest ih =>
      intro key h
      exact List.mem_cons_of_mem _ (ih next key h)
  induction left with
  | nil => exact place_none right id value
  | cons row rest ih =>
    cases rest with
    | nil => simp [predecessor, place_cons]
    | cons next tail =>
      cases h : predecessor none (next :: tail) with
      | none =>
        have impossible : ∀ (first : Row) rest, predecessor none (first :: rest) ≠ none := by
          intro first rest
          induction rest generalizing first with
          | nil => simp [predecessor]
          | cons x xs ih => exact ih x
        exact False.elim (impossible _ _ h)
      | some target =>
        have different : row.1 ≠ target := by
          intro e
          have mem := lastMem next tail target h
          exact (List.nodup_cons.mp unique).1 (e ▸ mem)
        have smaller := ih (List.nodup_cons.mp unique).2
        rw [h] at smaller
        have current : predecessor none (row :: next :: tail) = some target := h
        rw [List.cons_append, current, place_cons]
        simp only [beq_eq_false_iff_ne.mpr different, Bool.false_eq_true, ↓reduceIte]
        rw [smaller]
        rfl

private theorem nodup_omit {left right : List String} {id : String}
    (unique : (left ++ id :: right).Nodup) :
    id ∉ left ++ right ∧ (left ++ right).Nodup := by
  induction left with
  | nil => exact List.nodup_cons.mp unique
  | cons key rest ih =>
    have ⟨different, smaller⟩ := List.nodup_cons.mp unique
    have ⟨absent, valid⟩ := ih smaller
    constructor
    · intro member
      rcases List.mem_cons.mp member with equal | remains
      · exact different (by simp [equal])
      · exact absent remains
    · exact List.nodup_cons.mpr ⟨fun member => different (by
        rcases List.mem_append.mp member with inLeft | inRight
        · exact List.mem_append.mpr (Or.inl inLeft)
        · exact List.mem_append.mpr (Or.inr (List.mem_cons_of_mem _ inRight))), valid⟩

private theorem undo_take (rows remaining : List Row) (id : String) (old : Option String) (value : Item)
    (unique : (keys rows).Nodup)
    (found : Seq.take rows id none = some (.mk (old, remaining, value))) :
    Seq.place remaining old id value = some rows ∧
      Seq.has remaining id = false ∧ (keys remaining).Nodup := by
  obtain ⟨left, right, rfl, rfl, rfl⟩ := take_found rows id none old remaining value found
  have uniqueSplit : (keys left ++ id :: keys right).Nodup := by
    simpa only [keys, List.map_append, List.map_cons] using unique
  have uniqueLeft := List.Nodup.sublist
    (List.sublist_append_left (keys left) (id :: keys right)) uniqueSplit
  have ⟨absent, uniqueRest⟩ := nodup_omit uniqueSplit
  exact ⟨place_split left right id value uniqueLeft,
    (has_false _ _).mpr (by simpa only [keys, List.map_append] using absent),
    by simpa only [keys, List.map_append] using uniqueRest⟩

private theorem undo_place (rows next : List Row) (target : Option String) (id : String) (value : Item)
    (absent : Seq.has rows id = false)
    (found : Seq.place rows target id value = some next) :
    Seq.take next id none = some (.mk (target, rows, value)) := by
  obtain ⟨left, right, rfl, rfl, rfl⟩ := place_found rows next target id value found
  exact take_split left right id value none
    (fun member => (has_false _ _).mp absent (by
      rw [keys, List.map_append]
      exact List.mem_append.mpr (Or.inl member)))

abbrev TodoSeq := Seq String Item
abbrev TodoEdit := Seq.Edit String Item Item.Edit

private theorem inserted (rows next : List Row) (target : Option String) (id : String) (value : Item)
    (fresh : Seq.has rows id = false)
    (placed : Seq.place rows target id value = some next) :
    Generated.applySeq (.Insert id target value) (.mk rows) = (some (.Remove id), .mk next) := by
  unfold Generated.applySeq Seq.apply.«$eac6a928f3d610c1e56a4850cbc28288aa698a5637f35cc9dc88fbc1ecf7c8bf»
  dsimp only
  rw [fresh]
  dsimp only
  rw [placed]

private theorem removed (rows remaining : List Row) (id : String) (old : Option String) (value : Item)
    (taken : Seq.take rows id none = some (.mk (old, remaining, value))) :
    Generated.applySeq (.Remove id) (.mk rows) =
      (some (.Insert id old value), .mk remaining) := by
  unfold Generated.applySeq Seq.apply.«$eac6a928f3d610c1e56a4850cbc28288aa698a5637f35cc9dc88fbc1ecf7c8bf»
  dsimp only
  rw [taken]

private theorem moved (rows remaining next : List Row) (id : String) (old target : Option String)
    (value : Item) (taken : Seq.take rows id none = some (.mk (old, remaining, value)))
    (placed : Seq.place remaining target id value = some next) :
    Generated.applySeq (.Move id target) (.mk rows) = (some (.Move id old), .mk next) := by
  unfold Generated.applySeq Seq.apply.«$eac6a928f3d610c1e56a4850cbc28288aa698a5637f35cc9dc88fbc1ecf7c8bf»
  dsimp only
  rw [taken]
  dsimp only
  rw [placed]

private theorem insert_inverse_restores (rows next : List Row) (target : Option String) (id : String)
    (value : Item) (fresh : Seq.has rows id = false)
    (placed : Seq.place rows target id value = some next) :
    Generated.applySeq (.Insert id target value) (.mk rows) = (some (.Remove id), .mk next) ∧
      Generated.applySeq (.Remove id) (.mk next) = (some (.Insert id target value), .mk rows) :=
  ⟨inserted rows next target id value fresh placed,
    removed next rows id target value (undo_place rows next target id value fresh placed)⟩

private theorem remove_inverse_restores (rows remaining : List Row) (id : String) (old : Option String)
    (value : Item) (unique : (keys rows).Nodup)
    (taken : Seq.take rows id none = some (.mk (old, remaining, value))) :
    Generated.applySeq (.Remove id) (.mk rows) = (some (.Insert id old value), .mk remaining) ∧
      Generated.applySeq (.Insert id old value) (.mk remaining) = (some (.Remove id), .mk rows) := by
  have ⟨placed, fresh, _⟩ := undo_take rows remaining id old value unique taken
  exact ⟨removed rows remaining id old value taken, inserted remaining rows old id value fresh placed⟩

private theorem move_inverse_restores (rows remaining next : List Row) (id : String) (old target : Option String)
    (value : Item) (unique : (keys rows).Nodup)
    (taken : Seq.take rows id none = some (.mk (old, remaining, value)))
    (placed : Seq.place remaining target id value = some next) :
    Generated.applySeq (.Move id target) (.mk rows) = (some (.Move id old), .mk next) ∧
      Generated.applySeq (.Move id old) (.mk next) = (some (.Move id target), .mk rows) := by
  have ⟨putBack, fresh, _⟩ := undo_take rows remaining id old value unique taken
  exact ⟨moved rows remaining next id old target value taken placed,
    moved next remaining rows id target old value
      (undo_place remaining next target id value fresh placed) putBack⟩


def StructuralEdit : TodoEdit → Prop
  | .At _ _ => False
  | _ => True

/-- Any successful structural edit on a sequence with unique IDs can be undone.
Replaying its inverse also produces the original edit for redo. -/
theorem structural_inverse_restores (edit inverse : TodoEdit) (rows : List Row) (after : TodoSeq)
    (structural : StructuralEdit edit) (unique : (keys rows).Nodup)
    (accepted : Generated.applySeq edit (.mk rows) = (some inverse, after)) :
    Generated.applySeq inverse after = (some edit, .mk rows) := by
  cases edit with
  | Insert id target value =>
    cases fresh : Seq.has rows id
    · cases placed : Seq.place rows target id value with
      | none =>
        unfold Generated.applySeq Seq.apply.«$eac6a928f3d610c1e56a4850cbc28288aa698a5637f35cc9dc88fbc1ecf7c8bf» at accepted
        dsimp only at accepted
        rw [fresh] at accepted
        dsimp only at accepted
        rw [placed] at accepted
        cases accepted
      | some next =>
        have ⟨forward, backward⟩ := insert_inverse_restores rows next target id value fresh placed
        rw [forward] at accepted
        cases accepted
        exact backward
    · unfold Generated.applySeq Seq.apply.«$eac6a928f3d610c1e56a4850cbc28288aa698a5637f35cc9dc88fbc1ecf7c8bf» at accepted
      dsimp only at accepted
      rw [fresh] at accepted
      cases accepted
  | Remove id =>
    cases taken : Seq.take rows id none with
    | none =>
      unfold Generated.applySeq Seq.apply.«$eac6a928f3d610c1e56a4850cbc28288aa698a5637f35cc9dc88fbc1ecf7c8bf» at accepted
      dsimp only at accepted
      rw [taken] at accepted
      cases accepted
    | some result =>
      obtain ⟨old, remaining, value⟩ := result
      have ⟨forward, backward⟩ := remove_inverse_restores rows remaining id old value unique taken
      rw [forward] at accepted
      cases accepted
      exact backward
  | Move id target =>
    cases taken : Seq.take rows id none with
    | none =>
      unfold Generated.applySeq Seq.apply.«$eac6a928f3d610c1e56a4850cbc28288aa698a5637f35cc9dc88fbc1ecf7c8bf» at accepted
      dsimp only at accepted
      rw [taken] at accepted
      cases accepted
    | some result =>
      obtain ⟨old, remaining, value⟩ := result
      cases placed : Seq.place remaining target id value with
      | none =>
        unfold Generated.applySeq Seq.apply.«$eac6a928f3d610c1e56a4850cbc28288aa698a5637f35cc9dc88fbc1ecf7c8bf» at accepted
        dsimp only at accepted
        rw [taken] at accepted
        dsimp only at accepted
        rw [placed] at accepted
        cases accepted
      | some next =>
        have ⟨forward, backward⟩ :=
          move_inverse_restores rows remaining next id old target value unique taken placed
        rw [forward] at accepted
        cases accepted
        exact backward
  | At id inner => exact False.elim structural


private abbrev atEdit := Seq.at.«$4887887e98f27b73ee0b9879ac45a80308c9856996cbb53874dda6f44e89f1bd»

private theorem at_cons (row : Row) (rs : List Row) (id : String) (edit : Item.Edit) :
    atEdit (row :: rs) id edit =
      match row.1 == id with
      | true =>
        let changed := Item.Edit.apply edit row.2
        (changed.1, (row.1, changed.2) :: rs)
      | false =>
        let changed := atEdit rs id edit
        (changed.1, row :: changed.2) := by
  obtain ⟨key, value⟩ := row
  change Seq.at.«$4887887e98f27b73ee0b9879ac45a80308c9856996cbb53874dda6f44e89f1bd» _ _ _ = _
  rw [Seq.at.«$4887887e98f27b73ee0b9879ac45a80308c9856996cbb53874dda6f44e89f1bd».eq_def]
  dsimp only
  cases h : (key == id) <;> rfl

def ItemInverses (valid : Item → Prop) : Prop :=
  ∀ (edit inverse : Item.Edit) (before after : Item), valid before →
    Item.Edit.apply edit before = (some inverse, after) →
    Item.Edit.apply inverse after = (some edit, before)

private theorem at_inverse (valid : Item → Prop) (itemLaw : ItemInverses valid)
    (rows next : List Row) (id : String) (edit inverse : Item.Edit)
    (validRows : ∀ row ∈ rows, valid row.2)
    (accepted : atEdit rows id edit = (some inverse, next)) :
    atEdit next id inverse = (some edit, rows) := by
  induction rows generalizing next with
  | nil =>
    change (none, ([] : List Row)) = (some inverse, next) at accepted
    cases accepted
  | cons row tail ih =>
    rw [at_cons] at accepted
    cases key : (row.1 == id)
    · rw [key] at accepted
      cases forward : atEdit tail id edit with
      | mk result updated =>
        rw [forward] at accepted
        cases result with
        | none => cases accepted
        | some inverseEdit =>
          cases accepted
          have reverse := ih updated (fun row mem => validRows row (List.mem_cons_of_mem _ mem)) forward
          rw [at_cons, key]
          dsimp only
          rw [reverse]
    · rw [key] at accepted
      cases forward : Item.Edit.apply edit row.2 with
      | mk result updated =>
        rw [forward] at accepted
        cases result with
        | none => cases accepted
        | some inverseEdit =>
          cases accepted
          have reverse := itemLaw edit inverse row.2 updated (validRows row (List.mem_cons_self ..)) forward
          rw [at_cons]
          change (match row.1 == id with
            | true => let changed := Item.Edit.apply inverse updated
                      (changed.1, (row.1, changed.2) :: tail)
            | false => _) = _
          rw [key]
          dsimp only
          rw [reverse]

private theorem applied_at (rows : List Row) (id : String) (edit : Item.Edit) :
    Generated.applySeq (.At id edit) (.mk rows) =
      let changed := atEdit rows id edit
      (changed.1.map (Seq.Edit.At id), .mk changed.2) := by
  unfold Generated.applySeq Seq.apply.«$eac6a928f3d610c1e56a4850cbc28288aa698a5637f35cc9dc88fbc1ecf7c8bf»
  dsimp only
  delta atEdit

  generalize Seq.at.«$4887887e98f27b73ee0b9879ac45a80308c9856996cbb53874dda6f44e89f1bd» rows id edit = changed
  cases changed with
  | mk result next => cases result <;> rfl

theorem at_inverse_restores (valid : Item → Prop) (itemLaw : ItemInverses valid)
    (rows : List Row) (after : TodoSeq) (id : String) (edit innerInverse : Item.Edit)
    (validRows : ∀ row ∈ rows, valid row.2)
    (accepted : Generated.applySeq (.At id edit) (.mk rows) = (some (.At id innerInverse), after)) :
    Generated.applySeq (.At id innerInverse) after = (some (.At id edit), .mk rows) := by
  rw [applied_at] at accepted
  cases forward : atEdit rows id edit with
  | mk result next =>
    rw [forward] at accepted
    cases result with
    | none => cases accepted
    | some inverse =>
      cases accepted
      rw [applied_at, at_inverse valid itemLaw rows next id edit innerInverse validRows forward]
      rfl


/-- Every accepted edit on a sequence of valid items returns an inverse that
restores the sequence and produces the original edit for redo. -/
theorem seq_inverse_restores (valid : Item → Prop) (itemLaw : ItemInverses valid)
    (rows : List Row) (after : TodoSeq) (edit inverse : TodoEdit)
    (unique : (keys rows).Nodup) (validRows : ∀ row ∈ rows, valid row.2)
    (accepted : Generated.applySeq edit (.mk rows) = (some inverse, after)) :
    Generated.applySeq inverse after = (some edit, .mk rows) := by
  cases edit with
  | Insert id target value => exact structural_inverse_restores _ _ _ _ trivial unique accepted
  | Remove id => exact structural_inverse_restores _ _ _ _ trivial unique accepted
  | Move id target => exact structural_inverse_restores _ _ _ _ trivial unique accepted
  | At id inner =>
    have outcome := accepted
    rw [applied_at] at outcome
    cases forward : atEdit rows id inner with
    | mk result next =>
      rw [forward] at outcome
      cases result with
      | none => cases outcome
      | some innerInverse =>
        cases outcome
        exact at_inverse_restores valid itemLaw rows _ id inner innerInverse validRows accepted


/-- The validity condition of the todo item's title edit. -/
def ValidTodoItem : Item → Prop
  | .mk (_, title) => (title == "") = false

private theorem todo_item_inverses : ItemInverses ValidTodoItem := by
  intro edit inverse before after valid accepted
  obtain ⟨done, title⟩ := before
  cases edit with
  | Title next =>
    cases empty : (next == "")
    · have updated : (some (Item.Edit.Title title), Item.mk (done, next)) =
          (some inverse, after) := by
        simpa only [Item.Edit.apply, empty] using accepted
      cases updated
      change (title == "") = false at valid
      unfold Item.Edit.apply
      dsimp only
      rw [valid]
    · have refused : (none, Item.mk (done, title)) = (some inverse, after) := by
        simpa only [Item.Edit.apply, empty] using accepted
      cases refused
  | Done next =>
    have updated : (some (Item.Edit.Done done), Item.mk (next, title)) =
        (some inverse, after) := accepted
    cases updated
    rfl

theorem todo_seq_inverse_restores (rows : List Row) (after : TodoSeq) (edit inverse : TodoEdit)
    (unique : (keys rows).Nodup) (validRows : ∀ row ∈ rows, ValidTodoItem row.2)
    (accepted : Generated.applySeq edit (.mk rows) = (some inverse, after)) :
    Generated.applySeq inverse after = (some edit, .mk rows) :=
  seq_inverse_restores ValidTodoItem todo_item_inverses rows after edit inverse unique validRows accepted


#print axioms structural_inverse_restores
#print axioms at_inverse_restores
#print axioms todo_seq_inverse_restores
