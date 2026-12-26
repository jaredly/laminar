// Parsing and printing the program's `Json` values. What a document means is the program's business.
package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"slices"

	"gochat/laminar_generated/bindings"
)

// document is `Json`. It is the same type whether it is being sent or received.
type document = bindings.LmSocketSendArg0

// maxDepth is far below the boundary's own limit of 1000, and far above any message here.
const maxDepth = 16

func parseJSON(data []byte) (document, error) {
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.UseNumber()
	var parsed any
	if err := decoder.Decode(&parsed); err != nil {
		return document{}, err
	}
	if _, err := decoder.Token(); err != io.EOF {
		return document{}, errors.New("more than one document")
	}
	return fromGo(parsed, 0)
}

func fromGo(value any, depth int) (document, error) {
	if depth > maxDepth {
		return document{}, errors.New("nested too deeply")
	}
	switch value := value.(type) {
	case nil:
		return bindings.LmSocketSendArg0_Null(), nil
	case bool:
		return bindings.LmSocketSendArg0_Bool(value), nil
	case json.Number:
		return bindings.LmSocketSendArg0_Number(value.String()), nil
	case string:
		return bindings.LmSocketSendArg0_Text(value), nil
	case []any:
		items := make([]document, len(value))
		for i, item := range value {
			var err error
			if items[i], err = fromGo(item, depth+1); err != nil {
				return document{}, err
			}
		}
		return bindings.LmSocketSendArg0_Array(items), nil
	case map[string]any:
		keys := make([]string, 0, len(value))
		for key := range value {
			keys = append(keys, key)
		}
		// A fixed order, "tag" before "items", whatever the client wrote: `Wire.input` relies on it.
		slices.Sort(keys)
		slices.Reverse(keys)
		members := make([]jsonMember, len(keys))
		for i, key := range keys {
			item, err := fromGo(value[key], depth+1)
			if err != nil {
				return document{}, err
			}
			members[i] = jsonMember{F_6b6579: key, F_76616c7565: &item}
		}
		return bindings.LmSocketSendArg0_Object(members), nil
	}
	return document{}, errors.New("unsupported value")
}

func toGo(value document) any {
	if flag, ok := bindings.LmSocketSendArg0__Get_Bool(value); ok {
		return flag
	}
	if digits, ok := bindings.LmSocketSendArg0__Get_Number(value); ok {
		return json.Number(digits)
	}
	if text, ok := bindings.LmSocketSendArg0__Get_Text(value); ok {
		return text
	}
	if items, ok := bindings.LmSocketSendArg0__Get_Array(value); ok {
		result := make([]any, len(items))
		for i, item := range items {
			result[i] = toGo(item)
		}
		return result
	}
	if members, ok := bindings.LmSocketSendArg0__Get_Object(value); ok {
		result := map[string]any{}
		for _, member := range members {
			result[member.F_6b6579] = toGo(*member.F_76616c7565)
		}
		return result
	}
	return nil
}

func printJSON(value document) string {
	text, err := json.Marshal(toGo(value))
	if err != nil {
		// Only a Number that is not one, which a program would have to make up.
		panic(err)
	}
	return string(text)
}
