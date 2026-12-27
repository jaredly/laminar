// Readable names for types the generator only names by content hash: it gives readable aliases to a
// union that is a whole parameter or result, but not to `Db.Value`, which only appears inside lists.
// Changing that type changes its hash: update it here from laminar_generated/bindings.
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

// Db.NamedRows: the column names once, then one row of cells per result row.
type namedRows = bindings.Lm_26aa5e4d39d38201312696851bc273efff3dccbe25049f8209a86296e7c99c16

func newNamedRows(columns []string, rows [][]value) namedRows {
	return namedRows{
		F_636f6c756d6e73: columns,
		F_726f7773:       rows,
	}
}
