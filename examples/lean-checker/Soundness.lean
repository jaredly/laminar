import GeneratedChecker

open Generated

inductive HasType : Expr → Ty → Prop where
  | num : HasType .Num .Number
  | truth : HasType .Truth .Boolean
  | add {left right : Expr} :
      HasType left .Number → HasType right .Number →
      HasType (.Add left right) .Number

private theorem addTypes_accepted (left right : Verdict) (ty : Ty)
    (h : addTypes left right = .Accepted ty) :
    left = .Accepted .Number ∧ right = .Accepted .Number ∧ ty = .Number := by
  cases left <;> cases right
  case Accepted.Accepted a b =>
    cases a <;> cases b <;> first
    | change Verdict.Accepted Ty.Number = Verdict.Accepted ty at h
      cases h
      exact ⟨rfl, rfl, rfl⟩
    | change Verdict.Rejected = Verdict.Accepted ty at h
      cases h
  case Accepted.Rejected a =>
    cases a <;> change Verdict.Rejected = Verdict.Accepted ty at h <;> cases h
  all_goals
    change Verdict.Rejected = Verdict.Accepted ty at h
    cases h

theorem infer_sound (expr : Expr) (ty : Ty)
    (accepted : infer expr = .Accepted ty) : HasType expr ty := by
  induction expr generalizing ty with
  | Num =>
      cases accepted
      exact HasType.num
  | Truth =>
      cases accepted
      exact HasType.truth
  | Add left right ihLeft ihRight =>
      change addTypes (infer left) (infer right) = .Accepted ty at accepted
      obtain ⟨hl, hr, rfl⟩ := addTypes_accepted _ _ _ accepted
      exact HasType.add (ihLeft _ hl) (ihRight _ hr)

#print axioms infer_sound
