;; Linked entries are (next, count, length, 12 bytes of text). The candidate word is always
;; written into the next free entry, which is kept only when the word is new.
(func $same (param $a i32) (param $b i32) (result i32)
  (local $i i32) (local $length i32)
  (local.set $length (i32.load offset=8 (local.get $a)))
  (if (i32.ne (local.get $length) (i32.load offset=8 (local.get $b))) (then (return (i32.const 0))))
  (loop $bytes
    (if (i32.ne (i32.load8_u offset=12 (i32.add (local.get $a) (local.get $i)))
                (i32.load8_u offset=12 (i32.add (local.get $b) (local.get $i))))
      (then (return (i32.const 0))))
    (local.set $i (call $inc (local.get $i)))
    (br_if $bytes (i32.lt_u (local.get $i) (local.get $length))))
  (i32.const 1))
(func $kernel (param $n i32) (param $out i32) (param $tmp i32) (result i32)
  (local $i i32) (local $free i32) (local $link i32) (local $entry i32) (local $text i32)
  ;; $tmp holds the head link, so every link is an address.
  (i32.store (local.get $tmp) (i32.const 0))
  (local.set $free (i32.add (local.get $tmp) (i32.const 4)))
  (block $done (loop $words
    (br_if $done (i32.ge_u (local.get $i) (local.get $n)))
    (i64.store (local.get $free) (i64.const 0))
    (local.set $text (i32.add (local.get $free) (i32.const 12)))
    (i32.store (local.get $text) (i32.const 0x6d657469)) ;; "item"
    (i32.store8 offset=4 (local.get $text) (i32.const 45))
    (i32.store offset=8 (local.get $free)
      (i32.sub
        (call $decimal (i32.add (local.get $text) (i32.const 5))
          (i32.rem_u (call $get (i32.const 0) (local.get $i)) (i32.const 32)))
        (local.get $text)))
    (local.set $link (local.get $tmp))
    (block $found (loop $search
      (local.set $entry (i32.load (local.get $link)))
      (if (i32.eqz (local.get $entry)) (then
        (local.set $entry (local.get $free))
        (i32.store (local.get $link) (local.get $entry))
        (local.set $free (i32.add (local.get $free) (i32.const 24)))
        (br $found)))
      (br_if $found (call $same (local.get $entry) (local.get $free)))
      (local.set $link (local.get $entry))
      (br $search)))
    (i32.store offset=4 (local.get $entry) (call $inc (i32.load offset=4 (local.get $entry))))
    (call $put (local.get $out) (local.get $i) (i32.load offset=4 (local.get $entry)))
    (local.set $i (call $inc (local.get $i)))
    (br $words)))
  (local.get $n))
