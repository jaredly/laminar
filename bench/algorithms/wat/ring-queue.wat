(func $kernel (param $n i32) (param $out i32) (param $buf i32) (result i32)
  (local $head i32) (local $count i32) (local $cap i32) (local $next i32)
  (local $i i32) (local $j i32) (local $x i32)
  (local.set $cap (i32.const 2))
  (block $done (loop $ops
    (br_if $done (i32.ge_u (local.get $i) (local.get $n)))
    (local.set $x (call $get (i32.const 0) (local.get $i)))
    (if (i32.lt_s (local.get $x) (i32.const 0))
      (then
        (local.set $x (i32.const -1))
        (if (local.get $count) (then
          (local.set $x (call $get (local.get $buf) (local.get $head)))
          (local.set $head (i32.rem_u (call $inc (local.get $head)) (local.get $cap)))
          (local.set $count (call $dec (local.get $count))))))
      (else
        (if (i32.eq (local.get $count) (local.get $cap)) (then
          (local.set $next (call $at (local.get $buf) (local.get $cap)))
          (local.set $j (i32.const 0))
          (loop $copy
            (call $put (local.get $next) (local.get $j)
              (call $get (local.get $buf) (i32.rem_u (i32.add (local.get $head) (local.get $j)) (local.get $cap))))
            (br_if $copy (i32.lt_u (local.tee $j (call $inc (local.get $j))) (local.get $cap))))
          (local.set $buf (local.get $next))
          (local.set $cap (i32.mul (local.get $cap) (i32.const 2)))
          (local.set $head (i32.const 0))))
        (call $put (local.get $buf) (i32.rem_u (i32.add (local.get $head) (local.get $count)) (local.get $cap)) (local.get $x))
        (local.set $count (call $inc (local.get $count)))
        (local.set $x (i32.const -2))))
    (call $put (local.get $out) (local.get $i) (local.get $x))
    (local.set $i (call $inc (local.get $i)))
    (br $ops)))
  (local.get $n))
