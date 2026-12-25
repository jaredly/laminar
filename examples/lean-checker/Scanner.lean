import GeneratedScanner

open Generated

theorem scan_success_keeps_tail (tail : Tokens) (flag : Bool) :
    scanOrRecover (Tokens.Next Token.Delimiter tail, flag) = ScanResult.Scanned (tail, flag) := by
  rfl

theorem scan_recovery_keeps_tail (tail : Tokens) (flag : Bool) :
    scanOrRecover (Tokens.Next Token.Text tail, flag) = ScanResult.Recovered (tail, flag) := by
  rfl

#print axioms scan_success_keeps_tail
#print axioms scan_recovery_keeps_tail
