(func $kernel (param $n i32) (param i32 i32) (result i32)
  (local $hash i32) (local $i i32)
  (local.set $hash (i32.const 0x811c9dc5))
  (block $done (loop $bytes
    (br_if $done (i32.ge_u (local.get $i) (local.get $n)))
    (local.set $hash (i32.mul (i32.xor (local.get $hash) (i32.load8_u (local.get $i))) (i32.const 16777619)))
    (local.set $i (call $inc (local.get $i)))
    (br $bytes)))
  (local.get $hash))
