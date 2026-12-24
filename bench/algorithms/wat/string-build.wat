;; The text is written in scratch: each value in decimal, then a comma.
(func $kernel (param $n i32) (param $out i32) (param $scratch i32) (result i32)
  (local $i i32) (local $length i32) (local $value i32) (local $rest i32) (local $width i32)
  (local $left i32) (local $at i32) (local $j i32) (local $digest i64)
  (block $written (loop $values
    (br_if $written (i32.ge_u (local.get $i) (local.get $n)))
    (local.set $value (call $read (i32.const 0) (local.get $i)))
    ;; Count the digits, at least one.
    (local.set $width (i32.const 1))
    (local.set $rest (i32.div_u (local.get $value) (i32.const 10)))
    (block $counted (loop $count
      (br_if $counted (i32.eqz (local.get $rest)))
      (local.set $width (call $inc (local.get $width)))
      (local.set $rest (i32.div_u (local.get $rest) (i32.const 10)))
      (br $count)))
    ;; The comma goes after the digits, and the digits are written from the last place to the first.
    (i32.store8 (i32.add (local.get $scratch) (i32.add (local.get $length) (local.get $width)))
                (i32.const 44))
    (local.set $at (i32.add (local.get $scratch) (i32.add (local.get $length) (local.get $width))))
    (local.set $left (local.get $width))
    (loop $digit
      (local.set $at (call $dec (local.get $at)))
      (i32.store8 (local.get $at) (i32.add (i32.const 48) (i32.rem_u (local.get $value) (i32.const 10))))
      (local.set $value (i32.div_u (local.get $value) (i32.const 10)))
      (br_if $digit (local.tee $left (call $dec (local.get $left)))))
    (local.set $length (i32.add (i32.add (local.get $length) (local.get $width)) (i32.const 1)))
    (local.set $i (call $inc (local.get $i)))
    (br $values)))
  (block $folded (loop $fold
    (br_if $folded (i32.ge_u (local.get $j) (local.get $length)))
    (local.set $digest (call $mod (i64.add (i64.add (i64.mul (local.get $digest) (i64.const 131))
                                                    (i64.extend_i32_u (i32.load8_u (i32.add (local.get $scratch) (local.get $j)))))
                                           (i64.const 3))))
    (local.set $j (call $inc (local.get $j)))
    (br $fold)))
  (i32.wrap_i64 (local.get $digest)))
