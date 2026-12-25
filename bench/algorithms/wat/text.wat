;; Append the decimal digits of $x at $p, returning the end.
(func $decimal (param $p i32) (param $x i32) (result i32)
  (if (i32.ge_u (local.get $x) (i32.const 10))
    (then (local.set $p (call $decimal (local.get $p) (i32.div_u (local.get $x) (i32.const 10))))))
  (i32.store8 (local.get $p) (i32.add (i32.rem_u (local.get $x) (i32.const 10)) (i32.const 48)))
  (call $inc (local.get $p)))
