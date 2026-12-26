// Readable names for types the generator only names by content hash: it gives readable aliases to a
// union that is a whole parameter or result, but not to `Db.Value`, which only appears inside lists,
// or to the record `Json.Member`. Changing either type changes its hash: update it here from
// laminar_generated/bindings.
package main

import "gochat/laminar_generated/bindings"

type value = bindings.LmU_e987fe017ba2b3310f423873af075c69bb81410ccb4852f6bc6ebbd9f802a88b

var (
	newNull    = bindings.LmU_e987fe017ba2b3310f423873af075c69bb81410ccb4852f6bc6ebbd9f802a88b_Null
	newInteger = bindings.LmU_e987fe017ba2b3310f423873af075c69bb81410ccb4852f6bc6ebbd9f802a88b_Integer
	newText    = bindings.LmU_e987fe017ba2b3310f423873af075c69bb81410ccb4852f6bc6ebbd9f802a88b_Text
	isNull     = bindings.LmU_e987fe017ba2b3310f423873af075c69bb81410ccb4852f6bc6ebbd9f802a88b__Is_Null
	getInteger = bindings.LmU_e987fe017ba2b3310f423873af075c69bb81410ccb4852f6bc6ebbd9f802a88b__Get_Integer
	getText    = bindings.LmU_e987fe017ba2b3310f423873af075c69bb81410ccb4852f6bc6ebbd9f802a88b__Get_Text
)

// F_6b6579 is `key`, F_76616c7565 is `value`.
type jsonMember = bindings.Lm_019df3da2ee0aa818cd876af6322aab05cee4ae974a037702d1a60340b7658e0
