// Readable names for `Db.Value`. The generator gives readable aliases only to a union that is a whole
// parameter or result, and `Db.Value` only appears inside lists, so these spell its content hash.
// Changing `Value` in Db.lm changes the hash: update it here from laminar_generated/bindings.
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
