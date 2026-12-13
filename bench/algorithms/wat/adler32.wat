(func $kernel (param $n i32) (param i32 i32) (result i32)
  (call $adler (i32.const 0) (local.get $n)))
