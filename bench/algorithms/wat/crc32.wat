(func $kernel (param $n i32) (param i32 i32) (result i32)
  (local $crc i32) (local $i i32) (local $bits i32)
  (local.set $crc (i32.const -1))
  (block $done (loop $bytes
    (br_if $done (i32.ge_u (local.get $i) (local.get $n)))
    (local.set $crc (i32.xor (local.get $crc) (i32.load8_u (local.get $i))))
    (local.set $bits (i32.const 8))
    (loop $step
      (local.set $crc (i32.xor (i32.shr_u (local.get $crc) (i32.const 1))
        (select (i32.const 0xedb88320) (i32.const 0) (i32.and (local.get $crc) (i32.const 1)))))
      (br_if $step (local.tee $bits (call $dec (local.get $bits)))))
    (local.set $i (call $inc (local.get $i)))
    (br $bytes)))
  (i32.xor (local.get $crc) (i32.const -1)))
