import GeneratedEnvironment

open Generated

theorem lookup_after_insert (env : Env) (key value : Bool) :
    insertAndLookup env key value = Entry.Found value := by
  cases key <;> rfl

#print axioms lookup_after_insert
