// The compiler-supplied `Schema` module for `derive schema` (docs/done/derive-schema-plan.md).
//
// This is ordinary Laminar source, parsed and checked like any dependency. It is injected as a
// virtual `Schema` module, and only into programs that actually use `derive schema`, so a
// program that never mentions schemas keeps its existing module graph. The generated `T.schema()`
// member is likewise ordinary source: it constructs a descriptor and typed closures with the
// helpers below and is checked and lowered through the shared pipeline.
//
// The storage members of `Schema` are ordinary private-ish module members for now. Forging a
// `Schema(T)` still cannot forge a `T`, because only the owner can supply a `T`-producing
// closure. Stage 3 metadata and stage 4 backend parity extend this interface.

/** The virtual module's path and identity. The basename must be the exported type's name. */
export const schemaModulePath = '/laminar/Schema.lm';
export const schemaModuleId = 'laminar:schema';

import {
    integerBounds,
    schemaConventions,
    schemaErrorCodes,
    schemaExpectedText,
    schemaInputTags,
    schemaIntegerRules,
    schemaKindExpected,
    schemaLimits,
    schemaScalarExpected,
    schemaTransportVersion,
} from '../schema/plan.ts';

export { schemaTransportVersion };

const jsonCodecMethods = `    // ---- JSON codec (docs/plans/standard-library-from-go-chat.md, Phase 5) ----
    //
    // \`Json.Value\` maps to \`Schema.Input\` by the descriptor, then the same typed decoder
    // validates and constructs the value. JSON syntax/limit failures stay separate from schema
    // validation failures. Union objects match \`tag\`/\`items\` in any order; payloads stay
    // positional; options use the tagged \`None\`/\`Some\` forms, including nested options.

    type JsonError = [
        JsonFailure(Json.Error),
        ValidationFailure(List(ValidationError)),
    ]

    fn decodeJson(schema: Schema(a), text: String): Result(a, JsonError) {
        match Json.parse(text) {
            Result.Err(error) -> Result.Err(JsonError.JsonFailure(error))
            Result.Ok(json) -> {
                let descriptor = describe(schema)
                let mapped = jsonMapInput(descriptor, [], [], json)
                let (input, mappingErrors) = mapped
                match decode(schema, input) {
                    Result.Ok(value) -> if isEmpty(mappingErrors) {
                        Result.Ok(value)
                    } else {
                        Result.Err(JsonError.ValidationFailure(mappingErrors))
                    }
                    Result.Err(errors) -> Result.Err(JsonError.ValidationFailure(concat(errors, mappingErrors)))
                }
            }
        }
    }

    fn encodeJson(schema: Schema(a), value: a): Result(String, JsonError) {
        match encode(schema, value) {
            Result.Err(errors) -> Result.Err(JsonError.ValidationFailure(errors))
            Result.Ok(input) -> {
                let descriptor = describe(schema)
                let mapped = jsonToJson(descriptor, [], [], input)
                let (json, mappingErrors) = mapped
                if isEmpty(mappingErrors) {
                    match Json.stringify(json) {
                        Result.Ok(text) -> Result.Ok(text)
                        Result.Err(error) -> Result.Err(JsonError.JsonFailure(error))
                    }
                } else {
                    Result.Err(JsonError.ValidationFailure(mappingErrors))
                }
            }
        }
    }

    // ---- Json to Input mapping ----

    fn jsonEnvFind(name: String, env: List((String, Descriptor))): Option(Descriptor) {
        match env {
            [] -> Option.None
            [entry, ...rest] -> {
                let (key, descriptor) = entry
                if key == name { Option.Some(descriptor) } else { jsonEnvFind(name, rest) }
            }
        }
    }

    fn jsonSlotExpected(descriptor: Descriptor): String {
        match descriptor {
            Descriptor.BoolKind(name) -> name
            Descriptor.StringKind(name) -> name
            Descriptor.IntegerKind(name) -> name
            Descriptor.FloatKind(name) -> name
            Descriptor.RecordKind(_) -> "${schemaKindExpected.record}"
            Descriptor.EnumKind(_) -> "${schemaKindExpected.enum}"
            Descriptor.OptionKind(_) -> "${schemaKindExpected.option}"
            Descriptor.ListKind(_) -> "${schemaKindExpected.list}"
            Descriptor.UnionKind(_) -> "${schemaKindExpected.union}"
            Descriptor.NominalKind(name, _, _) -> name
            Descriptor.RefKind(name) -> name
        }
    }

    fn jsonLookupCount(key: String, members: List(Json.Member)): Int {
        match members {
            [] -> 0
            [member, ...rest] -> {
                let here = if member.key == key { 1 } else { 0 }
                here + jsonLookupCount(key, rest)
            }
        }
    }

    fn jsonLookupValue(key: String, members: List(Json.Member)): Option(Json.Value) {
        match members {
            [] -> Option.None
            [member, ...rest] -> {
                if member.key == key { Option.Some(member.value) } else { jsonLookupValue(key, rest) }
            }
        }
    }

    fn jsonKeyAllowed(key: String, allowed: List(String)): Bool {
        match allowed {
            [] -> false
            [one, ...rest] -> if one == key { true } else { jsonKeyAllowed(key, rest) }
        }
    }

    fn jsonUnknownKeys(members: List(Json.Member), allowed: List(String), acc: List(String)): List(String) {
        match members {
            [] -> acc
            [member, ...rest] -> {
                if jsonKeyAllowed(member.key, allowed) {
                    jsonUnknownKeys(rest, allowed, acc)
                } else {
                    jsonUnknownKeys(rest, allowed, append(acc, member.key))
                }
            }
        }
    }

    fn jsonUnknownFor(members: List(Json.Member), allowed: List(String), path: List(String)): List(ValidationError) {
        let keys = jsonUnknownKeys(members, allowed, [])
        let sorted = sortKeys(keys, [])
        unknownErrorsFor(sorted, path)
    }

    fn jsonJoinCaseKeys(cases: List(Case)): String {
        match cases {
            [] -> ""
            [first, ...rest] -> match rest {
                [] -> first.key
                _ -> "\${first.key}|\${jsonJoinCaseKeys(rest)}"
            }
        }
    }

    fn jsonJoinUnionKeys(cases: List(UnionCase)): String {
        match cases {
            [] -> ""
            [first, ...rest] -> match rest {
                [] -> first.key
                _ -> "\${first.key}|\${jsonJoinUnionKeys(rest)}"
            }
        }
    }

    fn jsonCaseAllowed(cases: List(Case), name: String): Bool {
        match cases {
            [] -> false
            [one, ...rest] -> if one.key == name { true } else { jsonCaseAllowed(rest, name) }
        }
    }

    fn jsonMapInput(descriptor: Descriptor, env: List((String, Descriptor)), path: List(String), value: Json.Value): (Input, List(ValidationError)) {
        match descriptor {
            Descriptor.BoolKind(_) -> match value {
                Json.Value.Bool(flag) -> (Input.IBool(flag), [])
                _ -> (Input.INone, [])
            }
            Descriptor.StringKind(_) -> match value {
                Json.Value.String(text) -> (Input.IString(text), [])
                _ -> (Input.INone, [])
            }
            Descriptor.IntegerKind(_) -> match value {
                Json.Value.Number(token) -> (Input.IInteger(token), [])
                _ -> (Input.INone, [])
            }
            Descriptor.FloatKind(_) -> match value {
                Json.Value.Number(token) -> match jsonDecimalToFloat(token) {
                    Option.Some(number) -> (Input.IFloat(number), [])
                    Option.None -> (Input.IFloat(0.0), [error(path, "${schemaErrorCodes.nonFinite}", "${schemaExpectedText.nonFinite}")])
                }
                _ -> (Input.INone, [])
            }
            Descriptor.RecordKind(fields) -> match value {
                Json.Value.Object(members) -> jsonMapRecord(fields, env, path, members)
                _ -> (Input.INone, [])
            }
            Descriptor.EnumKind(_) -> match value {
                Json.Value.String(name) -> (Input.IEnum(name), [])
                _ -> (Input.INone, [])
            }
            Descriptor.OptionKind(inner) -> jsonMapOption(inner, env, path, value)
            Descriptor.NominalKind(name, _, inner) -> jsonMapInput(inner, [(name, inner), ...env], path, value)
            Descriptor.ListKind(item) -> match value {
                Json.Value.Array(items) -> jsonMapList(item, env, path, items, 0, [], [])
                _ -> (Input.INone, [])
            }
            Descriptor.UnionKind(cases) -> match value {
                Json.Value.Object(members) -> jsonMapUnion(cases, env, path, members)
                _ -> (Input.INone, [])
            }
            Descriptor.RefKind(name) -> match jsonEnvFind(name, env) {
                Option.None -> (Input.INone, [])
                Option.Some(inner) -> jsonMapInput(inner, env, path, value)
            }
        }
    }

    fn jsonMapRecord(fields: List(Field), env: List((String, Descriptor)), path: List(String), members: List(Json.Member)): (Input, List(ValidationError)) {
        jsonMapRecordFields(fields, fields, env, path, members, [], [])
    }

    fn jsonMapRecordFields(allFields: List(Field), fields: List(Field), env: List((String, Descriptor)), path: List(String), members: List(Json.Member), entries: List(InputField), errors: List(ValidationError)): (Input, List(ValidationError)) {
        match fields {
            [] -> {
                let withUnknown = jsonAppendUnknownMembers(members, allFields, entries)
                (Input.IRecord(withUnknown), errors)
            }
            [field, ...rest] -> {
                let count = jsonLookupCount(field.key, members)
                if count == 0 {
                    jsonMapRecordFields(allFields, rest, env, path, members, entries, errors)
                } else if count > 1 {
                    let first = append(entries, InputField.{key: field.key, value: Input.INone})
                    let second = append(first, InputField.{key: field.key, value: Input.INone})
                    jsonMapRecordFields(allFields, rest, env, path, members, second, errors)
                } else {
                    match jsonLookupValue(field.key, members) {
                        Option.None -> jsonMapRecordFields(allFields, rest, env, path, members, entries, errors)
                        Option.Some(value) -> {
                            let mapped = jsonMapInput(field.schema, env, child(path, field.key), value)
                            let (mappedInput, mappedErrors) = mapped
                            let nextEntries = append(entries, InputField.{key: field.key, value: mappedInput})
                            jsonMapRecordFields(allFields, rest, env, path, members, nextEntries, concat(errors, mappedErrors))
                        }
                    }
                }
            }
        }
    }

    fn jsonAppendUnknownMembers(members: List(Json.Member), fields: List(Field), entries: List(InputField)): List(InputField) {
        match members {
            [] -> entries
            [member, ...rest] -> {
                if knownKey(member.key, fields) {
                    jsonAppendUnknownMembers(rest, fields, entries)
                } else {
                    jsonAppendUnknownMembers(rest, fields, append(entries, InputField.{key: member.key, value: Input.INone}))
                }
            }
        }
    }

    fn jsonMapList(item: Descriptor, env: List((String, Descriptor)), path: List(String), items: List(Json.Value), index: Int, inputs: List(Input), errors: List(ValidationError)): (Input, List(ValidationError)) {
        match items {
            [] -> (Input.IList(reverse(inputs)), reverse(errors))
            [value, ...rest] -> {
                let mapped = jsonMapInput(item, env, indexPath(path, index), value)
                let (mappedInput, mappedErrors) = mapped
                jsonMapList(item, env, path, rest, index + 1, [mappedInput, ...inputs], reverseInto(mappedErrors, errors))
            }
        }
    }

    fn jsonMapOption(inner: Descriptor, env: List((String, Descriptor)), path: List(String), value: Json.Value): (Input, List(ValidationError)) {
        match value {
            Json.Value.Object(members) -> jsonMapOptionObject(inner, env, path, members)
            _ -> (Input.IBool(false), [])
        }
    }

    fn jsonMapOptionObject(inner: Descriptor, env: List((String, Descriptor)), path: List(String), members: List(Json.Member)): (Input, List(ValidationError)) {
        let tagCount = jsonLookupCount("tag", members)
        if tagCount == 0 {
            (Input.IBool(false), [])
        } else if tagCount > 1 {
            (Input.INone, [error(child(path, "tag"), "${schemaErrorCodes.duplicate}", "one value")])
        } else {
            match jsonLookupValue("tag", members) {
                Option.None -> (Input.IBool(false), [])
                Option.Some(tagValue) -> match tagValue {
                    Json.Value.String(tag) -> {
                        if tag == "None" {
                            (Input.INone, jsonUnknownFor(members, ["tag"], path))
                        } else if tag == "Some" {
                            let unknown = jsonUnknownFor(members, ["tag", "value"], path)
                            let valueCount = jsonLookupCount("value", members)
                            if valueCount == 0 {
                                (Input.INone, concat(unknown, [error(path, "${schemaErrorCodes.missing}", jsonSlotExpected(inner))]))
                            } else if valueCount > 1 {
                                (Input.INone, concat(unknown, [error(child(path, "value"), "${schemaErrorCodes.duplicate}", jsonSlotExpected(inner))]))
                            } else {
                                match jsonLookupValue("value", members) {
                                    Option.None -> (Input.INone, concat(unknown, [error(path, "${schemaErrorCodes.missing}", jsonSlotExpected(inner))]))
                                    Option.Some(innerValue) -> {
                                        let mapped = jsonMapInput(inner, env, path, innerValue)
                                        let (mappedInput, mappedErrors) = mapped
                                        (Input.ISome(mappedInput), concat(unknown, mappedErrors))
                                    }
                                }
                            }
                        } else {
                            (Input.IBool(false), [])
                        }
                    }
                    _ -> (Input.IBool(false), [])
                }
            }
        }
    }

    fn jsonMapUnion(cases: List(UnionCase), env: List((String, Descriptor)), path: List(String), members: List(Json.Member)): (Input, List(ValidationError)) {
        let tagCount = jsonLookupCount("tag", members)
        if tagCount == 0 {
            (Input.ICase("", []), [])
        } else if tagCount > 1 {
            let duplicate = [error(child(path, "tag"), "${schemaErrorCodes.duplicate}", "one value")]
            match jsonLookupValue("tag", members) {
                Option.Some(Json.Value.String(tag)) -> jsonMapUnionTagged(cases, env, path, members, tag, duplicate)
                _ -> (Input.ICase("", []), duplicate)
            }
        } else {
            match jsonLookupValue("tag", members) {
                Option.Some(Json.Value.String(tag)) -> jsonMapUnionTagged(cases, env, path, members, tag, [])
                _ -> (Input.ICase("", []), [])
            }
        }
    }

    fn jsonMapUnionTagged(cases: List(UnionCase), env: List((String, Descriptor)), path: List(String), members: List(Json.Member), tag: String, baseErrors: List(ValidationError)): (Input, List(ValidationError)) {
        match unionCaseOf(tag, cases) {
            Option.None -> (Input.ICase("", []), baseErrors)
            Option.Some(chosen) -> {
                let arity = itemCount(chosen.payload)
                let unknown = jsonUnknownFor(members, ["tag", "items"], path)
                let extras = concat(baseErrors, unknown)
                let itemsCount = jsonLookupCount("items", members)
                if itemsCount > 1 {
                    let duplicate = concat(extras, [error(child(path, "items"), "${schemaErrorCodes.duplicate}", "one value")])
                    match jsonLookupValue("items", members) {
                        Option.Some(Json.Value.Array(items)) -> {
                            if itemCount(items) == arity {
                                jsonMapUnionPayloads(chosen, env, path, tag, items, duplicate)
                            } else {
                                (jsonArityPlaceholder(tag, arity), duplicate)
                            }
                        }
                        _ -> (jsonInhabitantCase(chosen, env), concat(duplicate, [error(child(path, "items"), "${schemaErrorCodes.shape}", "${schemaKindExpected.list}")]))
                    }
                } else if itemsCount == 0 {
                    (Input.ICase(tag, []), extras)
                } else {
                    match jsonLookupValue("items", members) {
                        Option.Some(Json.Value.Array(items)) -> {
                            if itemCount(items) == arity {
                                jsonMapUnionPayloads(chosen, env, path, tag, items, extras)
                            } else {
                                (jsonArityPlaceholder(tag, arity), extras)
                            }
                        }
                        _ -> (jsonInhabitantCase(chosen, env), concat(extras, [error(child(path, "items"), "${schemaErrorCodes.shape}", "${schemaKindExpected.list}")]))
                    }
                }
            }
        }
    }

    fn jsonArityPlaceholder(tag: String, arity: Int): Input {
        if arity == 0 { Input.ICase(tag, [Input.INone]) } else { Input.ICase(tag, []) }
    }

    fn jsonMapUnionPayloads(chosen: UnionCase, env: List((String, Descriptor)), path: List(String), tag: String, values: List(Json.Value), errors: List(ValidationError)): (Input, List(ValidationError)) {
        let mapped = jsonMapPayloads(chosen.payload, values, env, path, 0, [], [])
        let (inputs, payloadErrors) = mapped
        (Input.ICase(tag, inputs), concat(errors, payloadErrors))
    }

    fn jsonMapPayloads(descriptors: List(Descriptor), values: List(Json.Value), env: List((String, Descriptor)), path: List(String), index: Int, inputs: List(Input), errors: List(ValidationError)): (List(Input), List(ValidationError)) {
        match descriptors {
            [] -> (reverse(inputs), reverse(errors))
            [descriptor, ...restDescriptors] -> match values {
                [] -> (reverse(inputs), reverse(errors))
                [value, ...restValues] -> {
                    let mapped = jsonMapInput(descriptor, env, indexPath(path, index), value)
                    let (mappedInput, mappedErrors) = mapped
                    jsonMapPayloads(restDescriptors, restValues, env, path, index + 1, [mappedInput, ...inputs], reverseInto(mappedErrors, errors))
                }
            }
        }
    }

    // A valid Input for a descriptor, used only to let the decoder report another error without
    // this node adding a second one.
    fn jsonInhabitantCase(chosen: UnionCase, env: List((String, Descriptor))): Input {
        match jsonInhabitantPayloads(chosen.payload, env, [], []) {
            Option.Some(inputs) -> Input.ICase(chosen.key, reverse(inputs))
            Option.None -> Input.ICase(chosen.key, [])
        }
    }

    fn jsonInList(name: String, names: List(String)): Bool {
        match names {
            [] -> false
            [one, ...rest] -> if one == name { true } else { jsonInList(name, rest) }
        }
    }

    fn jsonInhabitant(descriptor: Descriptor, env: List((String, Descriptor)), guard: List(String)): Option(Input) {
        match descriptor {
            Descriptor.BoolKind(_) -> Option.Some(Input.IBool(false))
            Descriptor.StringKind(_) -> Option.Some(Input.IString(""))
            Descriptor.IntegerKind(_) -> Option.Some(Input.IInteger("0"))
            Descriptor.FloatKind(_) -> Option.Some(Input.IFloat(0.0))
            Descriptor.EnumKind(cases) -> match cases {
                [] -> Option.None
                [first, ..._] -> Option.Some(Input.IEnum(first.key))
            }
            Descriptor.OptionKind(_) -> Option.Some(Input.INone)
            Descriptor.ListKind(_) -> Option.Some(Input.IList([]))
            Descriptor.RecordKind(fields) -> match jsonInhabitantFields(fields, env, guard, []) {
                Option.Some(entries) -> Option.Some(Input.IRecord(reverse(entries)))
                Option.None -> Option.None
            }
            Descriptor.UnionKind(cases) -> jsonInhabitantUnion(cases, env, guard)
            Descriptor.NominalKind(name, _, inner) -> {
                if jsonInList(name, guard) {
                    Option.None
                } else {
                    jsonInhabitant(inner, [(name, inner), ...env], [name, ...guard])
                }
            }
            Descriptor.RefKind(name) -> {
                if jsonInList(name, guard) {
                    Option.None
                } else {
                    match jsonEnvFind(name, env) {
                        Option.None -> Option.None
                        Option.Some(inner) -> jsonInhabitant(inner, env, [name, ...guard])
                    }
                }
            }
        }
    }

    fn jsonInhabitantFields(fields: List(Field), env: List((String, Descriptor)), guard: List(String), acc: List(InputField)): Option(List(InputField)) {
        match fields {
            [] -> Option.Some(acc)
            [field, ...rest] -> match field.default {
                Option.Some(input) -> jsonInhabitantFields(rest, env, guard, [InputField.{key: field.key, value: input}, ...acc])
                Option.None -> match jsonInhabitant(field.schema, env, guard) {
                    Option.None -> Option.None
                    Option.Some(input) -> jsonInhabitantFields(rest, env, guard, [InputField.{key: field.key, value: input}, ...acc])
                }
            }
        }
    }

    fn jsonInhabitantUnion(cases: List(UnionCase), env: List((String, Descriptor)), guard: List(String)): Option(Input) {
        match cases {
            [] -> Option.None
            [chosen, ...rest] -> match chosen.payload {
                [] -> Option.Some(Input.ICase(chosen.key, []))
                _ -> match jsonInhabitantPayloads(chosen.payload, env, guard, []) {
                    Option.Some(inputs) -> Option.Some(Input.ICase(chosen.key, reverse(inputs)))
                    Option.None -> jsonInhabitantUnion(rest, env, guard)
                }
            }
        }
    }

    fn jsonInhabitantPayloads(descriptors: List(Descriptor), env: List((String, Descriptor)), guard: List(String), acc: List(Input)): Option(List(Input)) {
        match descriptors {
            [] -> Option.Some(acc)
            [descriptor, ...rest] -> match jsonInhabitant(descriptor, env, guard) {
                Option.None -> Option.None
                Option.Some(input) -> jsonInhabitantPayloads(rest, env, guard, [input, ...acc])
            }
        }
    }

    // ---- Input to Json mapping ----

    fn jsonFloatToken(value: Float): String {
        try {
            if value == 0.0 {
                if negativeFloat(value) { "-0" } else { "0" }
            } else {
                "\${value}"
            }
        } catch {
            _ -> "0"
        }
    }

    fn jsonToJson(descriptor: Descriptor, env: List((String, Descriptor)), path: List(String), input: Input): (Json.Value, List(ValidationError)) {
        match descriptor {
            Descriptor.BoolKind(name) -> match input {
                Input.IBool(flag) -> (Json.Value.Bool(flag), [])
                _ -> (Json.Value.Null, [error(path, "${schemaErrorCodes.type}", name)])
            }
            Descriptor.StringKind(name) -> match input {
                Input.IString(text) -> (Json.Value.String(text), [])
                _ -> (Json.Value.Null, [error(path, "${schemaErrorCodes.type}", name)])
            }
            Descriptor.IntegerKind(name) -> match input {
                Input.IInteger(text) -> {
                    if admittedInteger(text, name != "Int") {
                        (Json.Value.Number(text), [])
                    } else {
                        (Json.Value.Number("0"), [error(path, "${schemaErrorCodes.canonicalInteger}", "${schemaExpectedText.canonicalInteger}")])
                    }
                }
                _ -> (Json.Value.Null, [error(path, "${schemaErrorCodes.type}", name)])
            }
            Descriptor.FloatKind(name) -> match input {
                Input.IFloat(value) -> {
                    if value - value == 0.0 {
                        (Json.Value.Number(jsonFloatToken(value)), [])
                    } else {
                        (Json.Value.Number("0"), [error(path, "${schemaErrorCodes.nonFinite}", "${schemaExpectedText.nonFinite}")])
                    }
                }
                _ -> (Json.Value.Null, [error(path, "${schemaErrorCodes.type}", name)])
            }
            Descriptor.RecordKind(fields) -> match input {
                Input.IRecord(entries) -> jsonToJsonRecord(fields, fields, env, path, entries, [], [])
                _ -> (Json.Value.Null, [error(path, "${schemaErrorCodes.shape}", "${schemaKindExpected.record}")])
            }
            Descriptor.EnumKind(cases) -> match input {
                Input.IEnum(name) -> {
                    if jsonCaseAllowed(cases, name) {
                        (Json.Value.String(name), [])
                    } else {
                        (Json.Value.Null, [error(path, "${schemaErrorCodes.enumCase}", jsonJoinCaseKeys(cases))])
                    }
                }
                _ -> (Json.Value.Null, [error(path, "${schemaErrorCodes.shape}", "${schemaKindExpected.enum}")])
            }
            Descriptor.OptionKind(inner) -> match input {
                Input.INone -> (Json.Value.Object([Json.Member.{key: "tag", value: Json.Value.String("None")}]), [])
                Input.ISome(innerInput) -> {
                    let mapped = jsonToJson(inner, env, path, innerInput)
                    let (innerJson, errors) = mapped
                    (Json.Value.Object([
                        Json.Member.{key: "tag", value: Json.Value.String("Some")},
                        Json.Member.{key: "value", value: innerJson},
                    ]), errors)
                }
                _ -> (Json.Value.Null, [error(path, "${schemaErrorCodes.optionTag}", "${schemaExpectedText.optionTag}")])
            }
            Descriptor.NominalKind(name, _, inner) -> jsonToJson(inner, [(name, inner), ...env], path, input)
            Descriptor.ListKind(item) -> match input {
                Input.IList(items) -> jsonToJsonList(item, env, path, items, 0, [], [])
                _ -> (Json.Value.Null, [error(path, "${schemaErrorCodes.shape}", "${schemaKindExpected.list}")])
            }
            Descriptor.UnionKind(cases) -> jsonToJsonUnion(cases, env, path, input)
            Descriptor.RefKind(name) -> match jsonEnvFind(name, env) {
                Option.None -> (Json.Value.Null, [error(path, "${schemaErrorCodes.shape}", "resolved descriptor")])
                Option.Some(inner) -> jsonToJson(inner, env, path, input)
            }
        }
    }

    fn jsonToJsonRecord(allFields: List(Field), fields: List(Field), env: List((String, Descriptor)), path: List(String), entries: List(InputField), members: List(Json.Member), errors: List(ValidationError)): (Json.Value, List(ValidationError)) {
        match fields {
            [] -> {
                let unknown = unknownErrors(allFields, path, entries)
                (Json.Value.Object(reverse(members)), concat(errors, unknown))
            }
            [field, ...rest] -> {
                let fieldPath = child(path, field.key)
                match lookup(field.key, entries) {
                    Lookup.Missing -> jsonToJsonRecord(
                        allFields,
                        rest,
                        env,
                        path,
                        entries,
                        members,
                        concat(errors, [error(fieldPath, "${schemaErrorCodes.missing}", jsonSlotExpected(field.schema))]),
                    )
                    Lookup.Duplicated -> jsonToJsonRecord(
                        allFields,
                        rest,
                        env,
                        path,
                        entries,
                        members,
                        concat(errors, [error(fieldPath, "${schemaErrorCodes.duplicate}", jsonSlotExpected(field.schema))]),
                    )
                    Lookup.Found(value) -> {
                        let mapped = jsonToJson(field.schema, env, fieldPath, value)
                        let (json, mappedErrors) = mapped
                        jsonToJsonRecord(
                            allFields,
                            rest,
                            env,
                            path,
                            entries,
                            [Json.Member.{key: field.key, value: json}, ...members],
                            concat(errors, mappedErrors),
                        )
                    }
                }
            }
        }
    }

    fn jsonToJsonList(item: Descriptor, env: List((String, Descriptor)), path: List(String), items: List(Input), index: Int, outputs: List(Json.Value), errors: List(ValidationError)): (Json.Value, List(ValidationError)) {
        match items {
            [] -> (Json.Value.Array(reverse(outputs)), reverse(errors))
            [value, ...rest] -> {
                let mapped = jsonToJson(item, env, indexPath(path, index), value)
                let (json, mappedErrors) = mapped
                jsonToJsonList(item, env, path, rest, index + 1, [json, ...outputs], reverseInto(mappedErrors, errors))
            }
        }
    }

    fn jsonToJsonUnion(cases: List(UnionCase), env: List((String, Descriptor)), path: List(String), input: Input): (Json.Value, List(ValidationError)) {
        match input {
            Input.ICase(tag, items) -> match unionCaseOf(tag, cases) {
                Option.None -> (Json.Value.Null, [error(path, "${schemaErrorCodes.unionTag}", jsonJoinUnionKeys(cases))])
                Option.Some(chosen) -> {
                    let arity = itemCount(chosen.payload)
                    if hasArity(items, arity) {
                        let mapped = jsonToJsonPayloads(chosen.payload, items, env, path, 0, [], [])
                        let (payloads, payloadErrors) = mapped
                        let tagMember = Json.Member.{key: "tag", value: Json.Value.String(tag)}
                        if arity == 0 {
                            (Json.Value.Object([tagMember]), payloadErrors)
                        } else {
                            let itemsMember = Json.Member.{key: "items", value: Json.Value.Array(payloads)}
                            (Json.Value.Object([itemsMember, tagMember]), payloadErrors)
                        }
                    } else {
                        (Json.Value.Null, [arityError(path, arity)])
                    }
                }
            }
            _ -> (Json.Value.Null, [error(path, "${schemaErrorCodes.shape}", "${schemaKindExpected.union}")])
        }
    }

    fn jsonToJsonPayloads(descriptors: List(Descriptor), items: List(Input), env: List((String, Descriptor)), path: List(String), index: Int, outputs: List(Json.Value), errors: List(ValidationError)): (List(Json.Value), List(ValidationError)) {
        match descriptors {
            [] -> (reverse(outputs), reverse(errors))
            [descriptor, ...restDescriptors] -> match items {
                [] -> (reverse(outputs), reverse(errors))
                [item, ...restItems] -> {
                    let mapped = jsonToJson(descriptor, env, indexPath(path, index), item)
                    let (json, mappedErrors) = mapped
                    jsonToJsonPayloads(restDescriptors, restItems, env, path, index + 1, [json, ...outputs], reverseInto(mappedErrors, errors))
                }
            }
        }
    }

    // ---- Exact decimal to binary64 conversion for JSON Float tokens ----
    //
    // A JSON number token is converted through exact base-2^30 integer arithmetic: the decimal
    // significand times a power of five (or its reciprocal) is scaled to a 53-bit significand
    // and rounded once, ties to even. Up to 1100 significant digits are kept; any dropped digit
    // sets a sticky bit, which is enough to decide every binary64 rounding boundary exactly.

    fn jsonDecimalToFloat(token: String): Option(Float) {
        try {
            jsonDecimalConvert(token)
        } catch {
            _ -> Option.None
        }
    }

    fn jsonDecimalConvert(token: String): Option(Float) {
        let chars = String.charList(token)
        match chars {
            ['-', ...rest] -> jsonDecimalParts(rest, true)
            _ -> jsonDecimalParts(chars, false)
        }
    }

    fn jsonDecimalTakeDigits(chars: List(Char), acc: List(Char)): (List(Char), List(Char)) {
        match chars {
            [] -> (reverse(acc), [])
            [char, ...rest] -> {
                if isDigit(char) {
                    jsonDecimalTakeDigits(rest, [char, ...acc])
                } else {
                    (reverse(acc), chars)
                }
            }
        }
    }

    fn jsonDecimalParts(chars: List(Char), negative: Bool): Option(Float) {
        let integers = jsonDecimalTakeDigits(chars, [])
        let (intDigits, afterInt) = integers
        match afterInt {
            ['.', ...fracStart] -> {
                let fractions = jsonDecimalTakeDigits(fracStart, [])
                let (fracDigits, afterFrac) = fractions
                let allDigits = concat(intDigits, fracDigits)
                let fracCount = charCount(fracDigits)
                jsonDecimalExponent(allDigits, fracCount, afterFrac, negative)
            }
            _ -> jsonDecimalExponent(intDigits, 0, afterInt, negative)
        }
    }

    fn jsonDecimalExponent(digits: List(Char), fracCount: Int, rest: List(Char), negative: Bool): Option(Float) {
        match rest {
            [] -> jsonDecimalValue(digits, fracCount, 0, negative)
            ['e', ...expChars] -> jsonDecimalExponentTail(digits, fracCount, expChars, negative)
            ['E', ...expChars] -> jsonDecimalExponentTail(digits, fracCount, expChars, negative)
            _ -> Option.None
        }
    }

    fn jsonDecimalExponentTail(digits: List(Char), fracCount: Int, expChars: List(Char), negative: Bool): Option(Float) {
        match jsonDecimalParseExponent(expChars) {
            Option.None -> Option.None
            Option.Some(value) -> jsonDecimalValue(digits, fracCount, value, negative)
        }
    }

    fn jsonDecimalClampExponent(value: Int): Int {
        if value > 100000 { 100000 } else if value < -100000 { 0 - 100000 } else { value }
    }

    fn jsonDecimalParseExponent(chars: List(Char)): Option(Int) {
        match chars {
            ['+', ...rest] -> jsonDecimalExponentDigits(rest, 0)
            ['-', ...rest] -> match jsonDecimalExponentDigits(rest, 0) {
                Option.None -> Option.None
                Option.Some(value) -> Option.Some(0 - value)
            }
            _ -> jsonDecimalExponentDigits(chars, 0)
        }
    }

    fn jsonDecimalExponentDigits(chars: List(Char), acc: Int): Option(Int) {
        match chars {
            [] -> Option.Some(acc)
            [char, ...rest] -> {
                if isDigit(char) {
                    jsonDecimalExponentDigits(rest, jsonDecimalClampExponent(acc * 10 + digitValue(char)))
                } else {
                    Option.None
                }
            }
        }
    }

    fn jsonDecimalStripLeading(chars: List(Char)): List(Char) {
        match chars {
            [] -> []
            ['0', ...rest] -> jsonDecimalStripLeading(rest)
            _ -> chars
        }
    }

    fn jsonDecimalStripTrailingCount(chars: List(Char), count: Int): (List(Char), Int) {
        match chars {
            [] -> ([], count)
            ['0', ...rest] -> jsonDecimalStripTrailingCount(rest, count + 1)
            _ -> (chars, count)
        }
    }

    fn jsonDecimalSignificant(digits: List(Char)): (List(Char), Int) {
        let trimmed = jsonDecimalStripLeading(digits)
        if isEmpty(trimmed) {
            ([], 0)
        } else {
            let reversed = reverse(trimmed)
            let stripped = jsonDecimalStripTrailingCount(reversed, 0)
            let (rest, count) = stripped
            (reverse(rest), count)
        }
    }

    fn jsonDecimalZero(negative: Bool): Float {
        if negative { 0.0 * (0.0 - 1.0) } else { 0.0 }
    }

    fn jsonDecimalValue(digits: List(Char), fracCount: Int, expPart: Int, negative: Bool): Option(Float) {
        let significant = jsonDecimalSignificant(digits)
        let (keptBase, trailingZeros) = significant
        if isEmpty(keptBase) {
            Option.Some(jsonDecimalZero(negative))
        } else {
            let total = charCount(keptBase)
            let split = jsonDecimalSplit(keptBase, 1100)
            let (kept, droppedChars) = split
            let droppedCount = total - charCount(kept)
            let sticky = jsonDecimalNonZero(droppedChars)
            let keptCount = total - droppedCount
            let e10 = expPart - fracCount + trailingZeros + droppedCount
            let sci = e10 + keptCount
            if sci >= 310 {
                Option.None
            } else if sci <= -324 {
                Option.Some(jsonDecimalZero(negative))
            } else {
                jsonDecimalExact(kept, e10, sticky, negative)
            }
        }
    }

    fn jsonDecimalNonZero(chars: List(Char)): Bool {
        match chars {
            [] -> false
            ['0', ...rest] -> jsonDecimalNonZero(rest)
            _ -> true
        }
    }

    fn jsonDecimalSplit(chars: List(Char), keep: Int): (List(Char), List(Char)) {
        if keep == 0 {
            (chars, [])
        } else {
            match chars {
                [] -> ([], [])
                [char, ...rest] -> {
                    let split = jsonDecimalSplit(rest, keep - 1)
                    let (first, second) = split
                    ([char, ...first], second)
                }
            }
        }
    }

    fn jsonDecimalExact(digits: List(Char), e10: Int, sticky: Bool, negative: Bool): Option(Float) {
        let mantissa = bigFromDigits(digits, [])
        let p = if e10 >= 0 { bigMulPow5(mantissa, e10) } else { mantissa }
        let q = if e10 >= 0 { [1] } else { bigMulPow5([1], 0 - e10) }
        let e2 = e10
        let bP = bigBitLength(p)
        let bQ = bigBitLength(q)
        let eEst = bP - bQ + e2
        let delta = e2 - eEst
        let cmp = if delta >= 0 {
            bigCompare(bigShiftLeft(p, delta), q)
        } else {
            bigCompare(p, bigShiftLeft(q, 0 - delta))
        }
        let floorLog = if cmp >= 0 { eEst } else { eEst - 1 }
        let candidate = floorLog - 52
        let e = if candidate < -1074 { -1074 } else { candidate }
        let scale = e2 - e
        let n = if scale >= 0 { bigShiftLeft(p, scale) } else { p }
        let d = if scale >= 0 { q } else { bigShiftLeft(q, 0 - scale) }
        let division = bigDivMod(n, d)
        let (quotient, remainder) = division
        let twiceRem = bigCompare(bigShiftLeft(remainder, 1), d)
        let roundUp = if twiceRem > 0 {
            true
        } else if twiceRem == 0 {
            if sticky { true } else { quotient % 2 == 1 }
        } else {
            false
        }
        let rounded = if roundUp { quotient + 1 } else { quotient }
        jsonDecimalBits(e, rounded, negative)
    }

    fn jsonDecimalBits(e: Int, rounded: Int, negative: Bool): Option(Float) {
        if e == -1074 && rounded < 4503599627370496 {
            Option.Some(jsonDecimalFloatBits(negative, 0, rounded))
        } else {
            let expField = e + 1075
            if rounded >= 9007199254740992 {
                let nextExp = expField + 1
                if nextExp >= 2047 {
                    Option.None
                } else {
                    Option.Some(jsonDecimalFloatBits(negative, nextExp, 0))
                }
            } else if expField >= 2047 {
                Option.None
            } else {
                Option.Some(jsonDecimalFloatBits(negative, expField, rounded - 4503599627370496))
            }
        }
    }

    fn jsonDecimalFloatBits(negative: Bool, exponent: Int, mantissa: Int): Float {
        let mant = U64.fromInteger(mantissa)
        let exp = bitShiftLeft(U64.fromInteger(exponent), 52)
        let combined = bitOr(mant, exp)
        if negative {
            floatFromBits(bitOr(combined, bitShiftLeft(U64.fromInteger(1), 63)))
        } else {
            floatFromBits(combined)
        }
    }

    // ---- Exact non-negative big integers in little-endian base 2^30 ----

    fn bigBase(): Int { 1073741824 }

    fn bigHalfBase(): Int { 536870912 }

    fn bigLen(a: List(Int), count: Int): Int {
        match a {
            [] -> count
            [_, ...rest] -> bigLen(rest, count + 1)
        }
    }

    fn bigTop(a: List(Int)): Int {
        match a {
            [] -> 0
            [one] -> one
            [_, ...rest] -> bigTop(rest)
        }
    }

    fn bigBitCount(value: Int): Int {
        if value <= 0 { 0 } else { 1 + bigBitCount(value / 2) }
    }

    fn bigBitLength(a: List(Int)): Int {
        let n = bigLen(a, 0)
        if n == 0 { 0 } else { (n - 1) * 30 + bigBitCount(bigTop(a)) }
    }

    fn bigPow2Int(n: Int): Int {
        if n <= 0 { 1 } else { 2 * bigPow2Int(n - 1) }
    }

    fn bigMulSmallLoop(a: List(Int), m: Int, carry: Int, acc: List(Int)): List(Int) {
        match a {
            [] -> if carry == 0 { reverse(acc) } else { reverse([carry, ...acc]) }
            [x, ...rest] -> {
                let v = x * m + carry
                bigMulSmallLoop(rest, m, v / bigBase(), [v % bigBase(), ...acc])
            }
        }
    }

    fn bigMulSmall(a: List(Int), m: Int): List(Int) {
        bigMulSmallLoop(a, m, 0, [])
    }

    fn bigAddSmall(a: List(Int), c: Int): List(Int) {
        if c == 0 { a } else {
            match a {
                [] -> [c]
                [x, ...rest] -> {
                    let v = x + c
                    if v < bigBase() { [v, ...rest] } else { [v - bigBase(), ...bigAddSmall(rest, 1)] }
                }
            }
        }
    }

    fn bigFromDigits(chars: List(Char), acc: List(Int)): List(Int) {
        match chars {
            [] -> acc
            [char, ...rest] -> bigFromDigits(rest, bigAddSmall(bigMulSmall(acc, 10), digitValue(char)))
        }
    }

    fn bigMulPow5(a: List(Int), k: Int): List(Int) {
        if k <= 0 { a } else if k >= 12 { bigMulPow5(bigMulSmall(a, 244140625), k - 12) } else { bigMulPow5(bigMulSmall(a, 5), k - 1) }
    }

    fn bigCmpSame(a: List(Int), b: List(Int)): Int {
        match a {
            [] -> 0
            [x, ...ra] -> match b {
                [] -> 1
                [y, ...rb] -> {
                    let lower = bigCmpSame(ra, rb)
                    if lower != 0 { lower } else if x < y { 0 - 1 } else if x > y { 1 } else { 0 }
                }
            }
        }
    }

    fn bigCompare(a: List(Int), b: List(Int)): Int {
        let la = bigLen(a, 0)
        let lb = bigLen(b, 0)
        if la < lb { 0 - 1 } else if la > lb { 1 } else { bigCmpSame(a, b) }
    }

    fn bigStripLeadingReversed(rev: List(Int)): List(Int) {
        match rev {
            [] -> []
            [x, ...rest] -> if x == 0 { bigStripLeadingReversed(rest) } else { rev }
        }
    }

    fn bigTrimHigh(a: List(Int)): List(Int) {
        reverse(bigStripLeadingReversed(reverse(a)))
    }

    fn bigSubLoop(a: List(Int), b: List(Int), borrow: Int, acc: List(Int)): List(Int) {
        match a {
            [] -> reverse(acc)
            [x, ...ra] -> match b {
                [] -> {
                    let v = x - borrow
                    if v < 0 { bigSubLoop(ra, [], 1, [v + bigBase(), ...acc]) } else { bigSubLoop(ra, [], 0, [v, ...acc]) }
                }
                [y, ...rb] -> {
                    let v = x - y - borrow
                    if v < 0 { bigSubLoop(ra, rb, 1, [v + bigBase(), ...acc]) } else { bigSubLoop(ra, rb, 0, [v, ...acc]) }
                }
            }
        }
    }

    fn bigSub(a: List(Int), b: List(Int)): List(Int) {
        bigTrimHigh(bigSubLoop(a, b, 0, []))
    }

    fn bigLowestBit(rest: List(Int)): Int {
        match rest {
            [] -> 0
            [x, ..._] -> x % 2
        }
    }

    fn bigShrLoop(a: List(Int), acc: List(Int)): List(Int) {
        match a {
            [] -> reverse(acc)
            [low, ...rest] -> {
                let next = bigLowestBit(rest)
                let v = low / 2 + next * bigHalfBase()
                bigShrLoop(rest, [v, ...acc])
            }
        }
    }

    fn bigShiftRight1(a: List(Int)): List(Int) {
        bigTrimHigh(bigShrLoop(a, []))
    }

    fn bigPrependZeros(n: Int, a: List(Int)): List(Int) {
        if n <= 0 { a } else { bigPrependZeros(n - 1, [0, ...a]) }
    }

    fn bigShiftBits(a: List(Int), r: Int, carry: Int, acc: List(Int)): List(Int) {
        match a {
            [] -> if carry == 0 { reverse(acc) } else { reverse([carry, ...acc]) }
            [x, ...rest] -> {
                let v = x * bigPow2Int(r) + carry
                bigShiftBits(rest, r, v / bigBase(), [v % bigBase(), ...acc])
            }
        }
    }

    fn bigShiftLeft(a: List(Int), bits: Int): List(Int) {
        if bits <= 0 { a } else {
            let chunks = bits / 30
            let rem = bits % 30
            if rem == 0 { bigPrependZeros(chunks, a) } else {
                bigPrependZeros(chunks, bigShiftBits(a, rem, 0, []))
            }
        }
    }

    fn bigDivMod(n: List(Int), d: List(Int)): (Int, List(Int)) {
        let qbits = bigBitLength(n) - bigBitLength(d)
        if qbits < 0 { (0, n) } else { bigDivLoop(n, bigShiftLeft(d, qbits), qbits, 0) }
    }

    fn bigDivLoop(rem: List(Int), shifted: List(Int), i: Int, q: Int): (Int, List(Int)) {
        if i < 0 {
            (q, rem)
        } else {
            if bigCompare(rem, shifted) >= 0 {
                bigDivLoop(bigSub(rem, shifted), bigShiftRight1(shifted), i - 1, q + bigPow2Int(i))
            } else {
                bigDivLoop(rem, bigShiftRight1(shifted), i - 1, q)
            }
        }
    }
`;

/**
 * The library source for a program's integer representation. With default integers a
 * JavaScript number holds Int exactly only to 2^53, so the schema's admitted Int domain is
 * that shared safe range; `// laminar: ints exact` gives the full 64-bit domain. Either way
 * the same program admits the same values on every backend.
 */
export function schemaLibrarySource(ints: 'default' | 'exact' = 'default'): string {
    const intBounds = integerBounds('Int', ints);
    const maxInt = intBounds.max;
    const maxNegativeMagnitude = intBounds.min.slice(1);
    const decodeInt =
        ints === 'exact'
            ? `    fn decodeInt(found: Lookup(Input), path: List(String)): Result(Int, List(ValidationError)) {
        match integerText(found, path, false, "${schemaScalarExpected.Int}") {
            Result.Ok(text) -> {
                if intTextFits(text) {
                    match String.charList(text) {
                        ['-', ...digits] -> {
                            if digitsAtMost(digits, "${integerBounds('Int', 'exact').max}") {
                                Result.Ok(0 - accumulateInt(0, digits))
                            } else {
                                // The magnitude is 2^63, whose negation is Int's minimum.
                                Result.Ok(0 - ${integerBounds('Int', 'exact').max} - 1)
                            }
                        }
                        digits -> Result.Ok(accumulateInt(0, digits))
                    }
                } else {
                    outOfRange(path)
                }
            }
            Result.Err(errors) -> Result.Err(errors)
        }
    }`
            : `    fn decodeInt(found: Lookup(Input), path: List(String)): Result(Int, List(ValidationError)) {
        match integerText(found, path, false, "${schemaScalarExpected.Int}") {
            Result.Ok(text) -> {
                if intTextFits(text) {
                    match String.charList(text) {
                        ['-', ...digits] -> Result.Ok(0 - accumulateInt(0, digits))
                        digits -> Result.Ok(accumulateInt(0, digits))
                    }
                } else {
                    outOfRange(path)
                }
            }
            Result.Err(errors) -> Result.Err(errors)
        }
    }`;
    return `// The schema capability: descriptor algebra, portable Input algebra, structured validation
// errors and the typed decode/encode bridge.

import Json

type Schema(a) = {
    descriptor: Schema.Descriptor,
    runDecode: (Schema.Input) ={![]}> Result(a, List(Schema.ValidationError)),
    runEncode: (a) ={![]}> Result(Schema.Input, List(Schema.ValidationError)),
}

impl Schema {
    // One validation failure. \`path\` is the field/case path from the root, \`code\` is a stable
    // identifier, and \`expected\` describes the admitted shape for presentation layers.
    type ValidationError = {path: List(String), code: String, expected: String}

    // Portable data. Nominal wrappers add no node: their backing shape is described directly
    // and the Schema(T) value supplies the nominal identity. A record is an ordered list of
    // InputField entries, so duplicate keys survive for rejection; INone/ISome keep nested
    // options distinct.
    type InputField = {key: String, value: Input}
    type Input = [
        IBool(Bool),
        IString(String),
        IInteger(String),
        IFloat(Float),
        IRecord(List(InputField)),
        IEnum(String),
        INone,
        ISome(Input),
        IList(List(Input)),
        ICase(String, List(Input)),
    ]

    // The read-only descriptor algebra. Keys are source field/case names, never backend tags.
    // A description is the declaration's documentation comment, if it has one; it is never a
    // key and never affects validation.
    type Descriptor = [
        BoolKind(String),
        StringKind(String),
        IntegerKind(String),
        FloatKind(String),
        RecordKind(List(Field)),
        EnumKind(List(Case)),
        OptionKind(Descriptor),
        NominalKind(String, Option(String), Descriptor),
        ListKind(Descriptor),
        UnionKind(List(UnionCase)),
        // A back-reference to the nearest enclosing NominalKind of that name, so a recursive
        // type's descriptor is finite. It is never the root of a descriptor.
        RefKind(String),
    ]
    // A field carries its declaration's documentation comment, if it has one, and the
    // declared default value as portable Input, if it has one; the generated decoder is the
    // authority for using either.
    type Field = {key: String, description: Option(String), default: Option(Input), schema: Descriptor}
    type Case = {key: String, description: Option(String)}
    // A union case with positional, unnamed payload descriptors. Cases of a union are ordered
    // alphabetically by key (code-point order); a nullary case has an empty payload.
    type UnionCase = {key: String, description: Option(String), payload: List(Descriptor)}

    // How many entries carry a key: 0, 1, or more. More than one is a duplicate.
    type Lookup(t) = [Found(t), Missing, Duplicated]

    fn make(
        descriptor: Descriptor,
        decode: (Input) ={![]}> Result(a, List(ValidationError)),
        encode: (a) ={![]}> Result(Input, List(ValidationError)),
    ): Schema(a) {
        Schema.{descriptor: descriptor, runDecode: decode, runEncode: encode}
    }

    fn describe(schema: Schema(a)): Descriptor {
        let Schema.{descriptor} = schema
        descriptor
    }

    fn decode(schema: Schema(a), input: Input): Result(a, List(ValidationError)) {
        let Schema.{runDecode} = schema
        runDecode(input)
    }

    fn encode(schema: Schema(a), value: a): Result(Input, List(ValidationError)) {
        let Schema.{runEncode} = schema
        runEncode(value)
    }

    // Descriptor constructors, so generated code never spells the descriptor union inline.
    fn boolKind(name: String): Descriptor { Descriptor.BoolKind(name) }
    fn stringKind(name: String): Descriptor { Descriptor.StringKind(name) }
    fn integerKind(name: String): Descriptor { Descriptor.IntegerKind(name) }
    fn floatKind(name: String): Descriptor { Descriptor.FloatKind(name) }
    fn recordKind(fields: List(Field)): Descriptor { Descriptor.RecordKind(fields) }
    fn enumKind(cases: List(Case)): Descriptor { Descriptor.EnumKind(cases) }
    fn optionKind(inner: Descriptor): Descriptor { Descriptor.OptionKind(inner) }
    fn nominalKind(name: String, description: Option(String), inner: Descriptor): Descriptor {
        Descriptor.NominalKind(name, description, inner)
    }
    fn listKind(inner: Descriptor): Descriptor { Descriptor.ListKind(inner) }
    fn unionKind(cases: List(UnionCase)): Descriptor { Descriptor.UnionKind(cases) }
    fn refKind(name: String): Descriptor { Descriptor.RefKind(name) }
    fn field(
        key: String,
        description: Option(String),
        default: Option(Input),
        schema: Descriptor,
    ): Field {
        Field.{key: key, description: description, default: default, schema: schema}
    }
    fn enumCase(key: String, description: Option(String)): Case {
        Case.{key: key, description: description}
    }
    fn unionCase(key: String, description: Option(String), payload: List(Descriptor)): UnionCase {
        UnionCase.{key: key, description: description, payload: payload}
    }
    fn inputField(key: String, value: Input): InputField {
        InputField.{key: key, value: value}
    }

    // Validation helpers shared by generated codecs and descriptor-directed consumers.
    fn error(path: List(String), code: String, expected: String): ValidationError {
        ValidationError.{path: path, code: code, expected: expected}
    }

    fn append(items: List(t), item: t): List(t) {
        match items {
            [] -> [item]
            [first, ...rest] -> [first, ...append(rest, item)]
        }
    }

    fn child(path: List(String), key: String): List(String) { append(path, key) }

    // Prefix the paths of failures reported below a field, so a nested schema's errors are
    // rooted where the outer decoder found the value.
    fn prependPaths(prefix: List(String), path: List(String)): List(String) {
        match prefix {
            [] -> path
            [one, ...rest] -> [one, ...prependPaths(rest, path)]
        }
    }

    fn prependError(prefix: List(String), failure: ValidationError): ValidationError {
        error(prependPaths(prefix, failure.path), failure.code, failure.expected)
    }

    fn prepend(prefix: List(String), failures: List(ValidationError)): List(ValidationError) {
        match failures {
            [] -> []
            [one, ...rest] -> [prependError(prefix, one), ...prepend(prefix, rest)]
        }
    }

    // Linear reversal, for accumulating results in reverse and flipping them once.
    fn reverseInto(items: List(t), acc: List(t)): List(t) {
        match items {
            [] -> acc
            [first, ...rest] -> reverseInto(rest, [first, ...acc])
        }
    }

    fn reverse(items: List(t)): List(t) { reverseInto(items, []) }

    fn concat(a: List(t), b: List(t)): List(t) {
        match a {
            [] -> b
            [x, ...rest] -> [x, ...concat(rest, b)]
        }
    }

    fn isEmpty(items: List(t)): Bool {
        match items {
            [] -> true
            [_, ..._] -> false
        }
    }

    // The one entry for \`key\`, or why there is not exactly one.
    fn lookup(key: String, entries: List(InputField)): Lookup(Input) {
        match entries {
            [] -> Lookup.Missing
            [field, ...rest] -> {
                if field.key == key {
                    match lookup(key, rest) {
                        Lookup.Missing -> Lookup.Found(field.value)
                        Lookup.Found(_) -> Lookup.Duplicated
                        Lookup.Duplicated -> Lookup.Duplicated
                    }
                } else { lookup(key, rest) }
            }
        }
    }

    fn knownKey(key: String, fields: List(Field)): Bool {
        match fields {
            [] -> false
            [field, ...rest] -> if field.key == key { true } else { knownKey(key, rest) }
        }
    }

    fn findField(key: String, fields: List(Field)): Option(Field) {
        match fields {
            [] -> Option.None
            [field, ...rest] -> {
                if field.key == key { Option.Some(field) } else { findField(key, rest) }
            }
        }
    }

    fn collectUnknownKeys(
        fields: List(Field),
        entries: List(InputField),
        keys: List(String),
    ): List(String) {
        match entries {
            [] -> keys
            [field, ...rest] -> {
                if knownKey(field.key, fields) { collectUnknownKeys(fields, rest, keys) } else {
                    collectUnknownKeys(fields, rest, append(keys, field.key))
                }
            }
        }
    }

    fn charsLess(a: List(Char), b: List(Char)): Bool {
        match a {
            [] -> true
            [c, ...rest] -> match b {
                [] -> false
                [d, ...restB] -> {
                    if Char.code(c) < Char.code(d) { true } else {
                        if Char.code(c) > Char.code(d) { false } else { charsLess(rest, restB) }
                    }
                }
            }
        }
    }

    fn keyLess(a: String, b: String): Bool {
        charsLess(String.charList(a), String.charList(b))
    }

    fn insertKey(sorted: List(String), key: String): List(String) {
        match sorted {
            [] -> [key]
            [s, ...rest] -> {
                if keyLess(key, s) { [key, s, ...rest] } else { [s, ...insertKey(rest, key)] }
            }
        }
    }

    fn sortKeys(keys: List(String), sorted: List(String)): List(String) {
        match keys {
            [] -> sorted
            [first, ...rest] -> sortKeys(rest, insertKey(sorted, first))
        }
    }

    fn unknownErrorsFor(keys: List(String), path: List(String)): List(ValidationError) {
        match keys {
            [] -> []
            [key, ...rest] -> {
                [
                    error(child(path, key), "${schemaErrorCodes.unknown}", "${schemaExpectedText.unknownField}"),
                    ...unknownErrorsFor(rest, path),
                ]
            }
        }
    }

    // Unknown keys, sorted by key (stage 3 sorts these by key).
    fn unknownErrors(
        fields: List(Field),
        path: List(String),
        entries: List(InputField),
    ): List(ValidationError) {
        let keys = collectUnknownKeys(fields, entries, [])
        let sorted = sortKeys(keys, [])
        unknownErrorsFor(sorted, path)
    }

    // Presentation is a library concern; this is the plain debug rendering.
    fn pathText(path: List(String)): String {
        match path {
            [] -> ""
            [one, ...rest] -> match rest {
                [] -> one
                _ -> "\${one}.\${pathText(rest)}"
            }
        }
    }

    fn errorText(failure: ValidationError): String {
        "\${failure.code}:\${pathText(failure.path)}"
    }

    fn errorsText(failures: List(ValidationError)): String {
        match failures {
            [] -> ""
            [one, ...rest] -> match rest {
                [] -> errorText(one)
                _ -> "\${errorText(one)}|\${errorsText(rest)}"
            }
        }
    }

    // ---- List and payload-union decoding helpers for generated codecs ----

    fn itemCountFrom(items: List(t), count: Int): Int {
        match items {
            [] -> count
            [_, ...rest] -> itemCountFrom(rest, count + 1)
        }
    }

    fn itemCount(items: List(t)): Int { itemCountFrom(items, 0) }

    // True when a union case carries exactly \`expected\` payload values.
    fn hasArity(items: List(t), expected: Int): Bool { itemCount(items) == expected }

    // The failure for a case whose payload has the wrong number of values.
    fn arityError(path: List(String), expected: Int): ValidationError {
        error(path, "${schemaErrorCodes.caseArity}", "\${showInt(expected)}${schemaConventions.union.arityExpectedSuffix}")
    }

    // The path of the element at a zero-based index below \`path\`.
    fn indexPath(path: List(String), index: Int): List(String) {
        child(path, showInt(index))
    }

    fn decodeItems(
        items: List(Input),
        decodeOne: (Input, List(String)) ={![]}> Result(t, List(ValidationError)),
        path: List(String),
        index: Int,
        values: List(t),
        failures: List(ValidationError),
    ): Result(List(t), List(ValidationError)) {
        match items {
            [] -> {
                match failures {
                    [] -> Result.Ok(reverse(values))
                    _ -> Result.Err(reverse(failures))
                }
            }
            [item, ...rest] -> {
                match decodeOne(item, indexPath(path, index)) {
                    Result.Ok(value) -> decodeItems(
                        rest,
                        decodeOne,
                        path,
                        index + 1,
                        [value, ...values],
                        failures,
                    )
                    Result.Err(errors) -> decodeItems(
                        rest,
                        decodeOne,
                        path,
                        index + 1,
                        values,
                        reverseInto(errors, failures),
                    )
                }
            }
        }
    }

    // Decode every element with \`decodeOne\`, which receives the element's own path
    // (\`path\` plus its zero-based index). All element errors are reported, in order. Linear.
    fn decodeList(
        items: List(Input),
        decodeOne: (Input, List(String)) ={![]}> Result(t, List(ValidationError)),
        path: List(String),
    ): Result(List(t), List(ValidationError)) {
        decodeItems(items, decodeOne, path, 0, [], [])
    }

    fn encodeItems(
        items: List(t),
        encodeOne: (t, List(String)) ={![]}> Result(Input, List(ValidationError)),
        path: List(String),
        index: Int,
        values: List(Input),
        failures: List(ValidationError),
    ): Result(Input, List(ValidationError)) {
        match items {
            [] -> {
                match failures {
                    [] -> Result.Ok(Input.IList(reverse(values)))
                    _ -> Result.Err(reverse(failures))
                }
            }
            [item, ...rest] -> {
                match encodeOne(item, indexPath(path, index)) {
                    Result.Ok(value) -> encodeItems(
                        rest,
                        encodeOne,
                        path,
                        index + 1,
                        [value, ...values],
                        failures,
                    )
                    Result.Err(errors) -> encodeItems(
                        rest,
                        encodeOne,
                        path,
                        index + 1,
                        values,
                        reverseInto(errors, failures),
                    )
                }
            }
        }
    }

    // Encode every element with \`encodeOne\` (which receives the element's own path) into an
    // \`IList\`; all element errors are reported, in order. Linear.
    fn encodeList(
        items: List(t),
        encodeOne: (t, List(String)) ={![]}> Result(Input, List(ValidationError)),
        path: List(String),
    ): Result(Input, List(ValidationError)) {
        encodeItems(items, encodeOne, path, 0, [], [])
    }

    fn errorsOf(result: Result(a, List(ValidationError))): List(ValidationError) {
        match result {
            Result.Ok(_) -> []
            Result.Err(errors) -> errors
        }
    }

    // Flatten a list of independent error groups in order.
    fn concatAll(groups: List(List(t))): List(t) {
        match groups {
            [] -> []
            [first, ...rest] -> concat(first, concatAll(rest))
        }
    }

    // ---- Descriptor-directed codec combinators for generated codecs ----
    //
    // The generated member supplies typed constructors and per-field/per-case closures; the
    // descriptor supplies keys, defaults and payload arities, and the planner constants supply
    // error codes and expected text. Shape checks, lookups, missing/duplicate policy, lists,
    // options, enums, unions and error aggregation live here instead of being repeated in
    // generated source.

    fn fieldsOf(descriptor: Descriptor): List(Field) {
        match descriptor {
            Descriptor.NominalKind(_, _, inner) -> fieldsOf(inner)
            Descriptor.RecordKind(fields) -> fields
            _ -> []
        }
    }

    fn unionCasesOf(descriptor: Descriptor): List(UnionCase) {
        match descriptor {
            Descriptor.NominalKind(_, _, inner) -> unionCasesOf(inner)
            Descriptor.UnionKind(cases) -> cases
            _ -> []
        }
    }

    fn isOptionDescriptor(descriptor: Descriptor): Bool {
        match descriptor {
            Descriptor.OptionKind(_) -> true
            _ -> false
        }
    }

    // The input for one record field, or why it is missing or duplicated. An omitted field
    // takes its declared default, becomes None when its schema is directly an option, or
    // reports \`missing\`. \`expected\` is the field's planned slot text (a nominal field names
    // its type rather than its inlined kind).
    fn fieldInput(
        key: String,
        entries: List(InputField),
        path: List(String),
        descriptor: Descriptor,
        expected: String,
    ): Result(Input, List(ValidationError)) {
        match findField(key, fieldsOf(descriptor)) {
            Option.None -> Result.Err([error(path, "${schemaErrorCodes.missing}", expected)])
            Option.Some(field) -> match lookup(key, entries) {
                Lookup.Found(value) -> Result.Ok(value)
                Lookup.Missing -> match field.default {
                    Option.Some(input) -> Result.Ok(input)
                    Option.None -> if isOptionDescriptor(field.schema) {
                        Result.Ok(Input.INone)
                    } else {
                        Result.Err([error(path, "${schemaErrorCodes.missing}", expected)])
                    }
                }
                Lookup.Duplicated -> Result.Err([error(path, "${schemaErrorCodes.duplicate}", expected)])
            }
        }
    }

    // Decode one field: lookup/default/missing/duplicate handling, then the typed closure.
    fn decodeField(
        key: String,
        entries: List(InputField),
        path: List(String),
        descriptor: Descriptor,
        expected: String,
        decodeOne: (Input) ={![]}> Result(t, List(ValidationError)),
    ): Result(t, List(ValidationError)) {
        match fieldInput(key, entries, path, descriptor, expected) {
            Result.Ok(input) -> decodeOne(input)
            Result.Err(errors) -> Result.Err(errors)
        }
    }

    // Decode record entries with \`decodeFields\`, then append sorted unknown-key errors.
    fn decodeRecordValue(
        input: Input,
        path: List(String),
        descriptor: Descriptor,
        decodeFields: (List(InputField), Descriptor, List(String)) ={![]}> Result(t, List(ValidationError)),
    ): Result(t, List(ValidationError)) {
        match input {
            Input.IRecord(entries) -> {
                let fields = fieldsOf(descriptor)
                let decoded = decodeFields(entries, descriptor, path)
                let unknown = unknownErrors(fields, path, entries)
                match decoded {
                    Result.Ok(value) -> match unknown {
                        [] -> Result.Ok(value)
                        _ -> Result.Err(unknown)
                    }
                    Result.Err(errors) -> Result.Err(concat(errors, unknown))
                }
            }
            _ -> Result.Err([error(path, "${schemaErrorCodes.shape}", "${schemaKindExpected.record}")])
        }
    }

    fn decodeOptionValue(
        input: Input,
        path: List(String),
        decodeInner: (Input, List(String)) ={![]}> Result(t, List(ValidationError)),
    ): Result(Option(t), List(ValidationError)) {
        match input {
            Input.INone -> Result.Ok(Option.None)
            Input.ISome(inner) -> match decodeInner(inner, path) {
                Result.Ok(value) -> Result.Ok(Option.Some(value))
                Result.Err(errors) -> Result.Err(errors)
            }
            _ -> Result.Err([error(path, "${schemaErrorCodes.optionTag}", "${schemaExpectedText.optionTag}")])
        }
    }

    fn decodeListValue(
        input: Input,
        path: List(String),
        decodeOne: (Input, List(String)) ={![]}> Result(t, List(ValidationError)),
    ): Result(List(t), List(ValidationError)) {
        match input {
            Input.IList(items) -> decodeList(items, decodeOne, path)
            _ -> Result.Err([error(path, "${schemaErrorCodes.shape}", "${schemaKindExpected.list}")])
        }
    }

    fn decodeEnumValue(
        input: Input,
        path: List(String),
        expectedCases: String,
        select: (String) ={![]}> Option(t),
    ): Result(t, List(ValidationError)) {
        match input {
            Input.IEnum(name) -> match select(name) {
                Option.Some(value) -> Result.Ok(value)
                Option.None -> Result.Err([error(path, "${schemaErrorCodes.enumCase}", expectedCases)])
            }
            _ -> Result.Err([error(path, "${schemaErrorCodes.shape}", "${schemaKindExpected.enum}")])
        }
    }

    fn unionCaseOf(tag: String, cases: List(UnionCase)): Option(UnionCase) {
        match cases {
            [] -> Option.None
            [one, ...rest] -> if one.key == tag { Option.Some(one) } else { unionCaseOf(tag, rest) }
        }
    }

    // Validate the union tag and case arity from the descriptor, then run the typed dispatch.
    fn decodeUnionValue(
        input: Input,
        path: List(String),
        descriptor: Descriptor,
        expectedCases: String,
        decodeCase: (String, List(Input), List(String)) ={![]}> Result(t, List(ValidationError)),
    ): Result(t, List(ValidationError)) {
        match input {
            Input.ICase(tag, items) -> match unionCaseOf(tag, unionCasesOf(descriptor)) {
                Option.None -> Result.Err([error(path, "${schemaErrorCodes.unionTag}", expectedCases)])
                Option.Some(chosen) -> {
                    let arity = itemCount(chosen.payload)
                    if hasArity(items, arity) { decodeCase(tag, items, path) } else {
                        Result.Err([arityError(path, arity)])
                    }
                }
            }
            _ -> Result.Err([error(path, "${schemaErrorCodes.shape}", "${schemaKindExpected.union}")])
        }
    }

    // Compose a nested schema's capability, prefixing its failure paths with the slot path.
    fn decodeNominal(
        schema: Schema(t),
        input: Input,
        path: List(String),
    ): Result(t, List(ValidationError)) {
        match decode(schema, input) {
            Result.Ok(value) -> Result.Ok(value)
            Result.Err(errors) -> Result.Err(prepend(path, errors))
        }
    }

    fn encodeNominal(
        schema: Schema(t),
        value: t,
        path: List(String),
    ): Result(Input, List(ValidationError)) {
        match encode(schema, value) {
            Result.Ok(input) -> Result.Ok(input)
            Result.Err(errors) -> Result.Err(prepend(path, errors))
        }
    }

    fn encodeOptionValue(
        value: Option(t),
        path: List(String),
        encodeInner: (t, List(String)) ={![]}> Result(Input, List(ValidationError)),
    ): Result(Input, List(ValidationError)) {
        match value {
            Option.None -> Result.Ok(Input.INone)
            Option.Some(inner) -> match encodeInner(inner, path) {
                Result.Ok(input) -> Result.Ok(Input.ISome(input))
                Result.Err(errors) -> Result.Err(errors)
            }
        }
    }

    fn encodeRecordInto(
        fields: List((String, Result(Input, List(ValidationError)))),
        outputs: List(InputField),
        failures: List(ValidationError),
    ): Result(Input, List(ValidationError)) {
        match fields {
            [] -> match failures {
                [] -> Result.Ok(Input.IRecord(reverse(outputs)))
                _ -> Result.Err(reverse(failures))
            }
            [(key, result), ...rest] -> match result {
                Result.Ok(input) -> encodeRecordInto(
                    rest,
                    [InputField.{key: key, value: input}, ...outputs],
                    failures,
                )
                Result.Err(errors) -> encodeRecordInto(rest, outputs, reverseInto(errors, failures))
            }
        }
    }

    fn encodeRecordFields(
        fields: List((String, Result(Input, List(ValidationError)))),
    ): Result(Input, List(ValidationError)) {
        encodeRecordInto(fields, [], [])
    }

    fn encodeUnionParts(
        name: String,
        parts: List(Result(Input, List(ValidationError))),
        outputs: List(Input),
        failures: List(ValidationError),
    ): Result(Input, List(ValidationError)) {
        match parts {
            [] -> match failures {
                [] -> Result.Ok(Input.ICase(name, reverse(outputs)))
                _ -> Result.Err(reverse(failures))
            }
            [part, ...rest] -> match part {
                Result.Ok(input) -> encodeUnionParts(name, rest, [input, ...outputs], failures)
                Result.Err(errors) -> encodeUnionParts(name, rest, outputs, reverseInto(errors, failures))
            }
        }
    }

    fn encodeUnionCase(
        name: String,
        parts: List(Result(Input, List(ValidationError))),
    ): Result(Input, List(ValidationError)) {
        encodeUnionParts(name, parts, [], [])
    }

    // ---- Canonical binary transport (schemaTransportVersion ${schemaTransportVersion}) ----
    //
    // \`decodeBytes\` is the one byte parser both native host tokenization and browser POJO
    // encoding end at. Every multi-byte integer is little-endian. Tags are: 1 Bool, 2 String,
    // 3 Integer, 4 Float (IEEE-754 binary64), 5 Record, 6 Enum, 7 None, 8 Some, 9 List, 10 Case.
    // Strings and integer/enum text are a u32 byte length followed by UTF-8; records are a u32
    // entry count followed by ordered (key, value) pairs; a list is a u32 element count followed
    // by the values; a case is its name as text, a u32 payload count, then the payload values.
    // Tags 9 and 10 were added in transport version 2. The parser is total for bounded input: malformed,
    // truncated, over-limit or over-deep data is a structured \`transport-*\` error, never a trap.

    type Parse = [ParseOk(Input, Int), ParseErr(List(ValidationError))]

    fn transportLimit(): Int { ${schemaLimits.maxTransportBytes} }

    fn transportDepthLimit(): Int { ${schemaLimits.maxTransportDepth} }

    fn transportEntryLimit(): Int { ${schemaLimits.maxTransportEntries} }

    fn listLimit(): Int { ${schemaLimits.maxListLength} }

    fn transportError(code: String, expected: String): List(ValidationError) {
        [error([], code, expected)]
    }

    fn byteAt(at: Int, mut ~bytes: mut ~Vector(U8)): Result(U8, List(ValidationError)) {
        try {
            if at >= 0 && at < Vector.size(~bytes) {
                Result.Ok(dup(~bytes[at]))
            } else {
                Result.Err(transportError("${schemaErrorCodes.transportTruncated}", "${schemaExpectedText.transport.moreBytes}"))
            }
        } catch {
            _ -> Result.Err(transportError("${schemaErrorCodes.transportTruncated}", "${schemaExpectedText.transport.moreBytes}"))
        }
    }

    fn readU32(at: Int, mut ~bytes: mut ~Vector(U8)): Result(U32, List(ValidationError)) {
        try {
            if at >= 0 && at + 4 <= Vector.size(~bytes) {
                let b0 = U32.fromInteger(dup(~bytes[at]))
                let b1 = U32.fromInteger(dup(~bytes[at + 1]))
                let b2 = U32.fromInteger(dup(~bytes[at + 2]))
                let b3 = U32.fromInteger(dup(~bytes[at + 3]))
                Result.Ok(bitOr(
                    bitOr(b0, bitShiftLeft(b1, 8)),
                    bitOr(bitShiftLeft(b2, 16), bitShiftLeft(b3, 24)),
                ))
            } else {
                Result.Err(transportError("${schemaErrorCodes.transportTruncated}", "${schemaExpectedText.transport.u32Length}"))
            }
        } catch {
            _ -> Result.Err(transportError("${schemaErrorCodes.transportTruncated}", "${schemaExpectedText.transport.u32Length}"))
        }
    }

    fn readU64At(at: Int, index: Int, acc: U64, mut ~bytes: mut ~Vector(U8)): U64 {
        if index == 8 { acc } else {
            let byte = U64.fromInteger(dup(~bytes[at + index]))
            readU64At(at, index + 1, bitOr(acc, bitShiftLeft(byte, index * 8)), ~bytes)
        }
    }

    fn readU64(at: Int, mut ~bytes: mut ~Vector(U8)): Result(U64, List(ValidationError)) {
        try {
            if at >= 0 && at + 8 <= Vector.size(~bytes) {
                Result.Ok(readU64At(at, 0, U64.fromInteger(0), ~bytes))
            } else {
                Result.Err(transportError("${schemaErrorCodes.transportTruncated}", "${schemaExpectedText.transport.floatBytes}"))
            }
        } catch {
            _ -> Result.Err(transportError("${schemaErrorCodes.transportTruncated}", "${schemaExpectedText.transport.floatBytes}"))
        }
    }

    fn utf8Continue(at: Int, end: Int, mut ~bytes: mut ~Vector(U8)): Result(Int, List(ValidationError)) {
        if at >= end {
            Result.Err(transportError("${schemaErrorCodes.transportMalformed}", "${schemaExpectedText.transport.validUtf8}"))
        } else {
            match byteAt(at, ~bytes) {
                Result.Ok(byte) -> {
                    let value = Int.fromInteger(byte)
                    if value >= 128 && value <= 191 { Result.Ok(value) } else {
                        Result.Err(transportError("${schemaErrorCodes.transportMalformed}", "${schemaExpectedText.transport.validUtf8}"))
                    }
                }
                Result.Err(errors) -> Result.Err(errors)
            }
        }
    }

    fn utf8CodePoint(
        at: Int,
        end: Int,
        mut ~bytes: mut ~Vector(U8),
    ): Result((Int, Int), List(ValidationError)) {
        match byteAt(at, ~bytes) {
            Result.Err(errors) -> Result.Err(errors)
            Result.Ok(byte) -> {
                let b0 = Int.fromInteger(byte)
                if b0 < 128 {
                    Result.Ok((b0, at + 1))
                } else if b0 >= 194 && b0 <= 223 {
                    match utf8Continue(at + 1, end, ~bytes) {
                        Result.Err(errors) -> Result.Err(errors)
                        Result.Ok(b1) -> Result.Ok(((b0 - 192) * 64 + (b1 - 128), at + 2))
                    }
                } else if b0 >= 224 && b0 <= 239 {
                    match utf8Continue(at + 1, end, ~bytes) {
                        Result.Err(errors) -> Result.Err(errors)
                        Result.Ok(b1) -> {
                            if (b0 == 224 && b1 < 160) || (b0 == 237 && b1 > 159) {
                                Result.Err(transportError("${schemaErrorCodes.transportMalformed}", "${schemaExpectedText.transport.validUtf8}"))
                            } else {
                                match utf8Continue(at + 2, end, ~bytes) {
                                    Result.Err(errors) -> Result.Err(errors)
                                    Result.Ok(b2) -> Result.Ok((
                                        (b0 - 224) * 4096 + (b1 - 128) * 64 + (b2 - 128),
                                        at + 3,
                                    ))
                                }
                            }
                        }
                    }
                } else if b0 >= 240 && b0 <= 244 {
                    match utf8Continue(at + 1, end, ~bytes) {
                        Result.Err(errors) -> Result.Err(errors)
                        Result.Ok(b1) -> {
                            if (b0 == 240 && b1 < 144) || (b0 == 244 && b1 > 143) {
                                Result.Err(transportError("${schemaErrorCodes.transportMalformed}", "${schemaExpectedText.transport.validUtf8}"))
                            } else {
                                match utf8Continue(at + 2, end, ~bytes) {
                                    Result.Err(errors) -> Result.Err(errors)
                                    Result.Ok(b2) -> match utf8Continue(at + 3, end, ~bytes) {
                                        Result.Err(errors) -> Result.Err(errors)
                                        Result.Ok(b3) -> {
                                            let high = (b0 - 240) * 262144 + (b1 - 128) * 4096
                                            let code = high + (b2 - 128) * 64 + (b3 - 128)
                                            Result.Ok((code, at + 4))
                                        }
                                    }
                                }
                            }
                        }
                    }
                } else {
                    Result.Err(transportError("${schemaErrorCodes.transportMalformed}", "${schemaExpectedText.transport.validUtf8}"))
                }
            }
        }
    }

    fn decodeUtf8At(
        at: Int,
        end: Int,
        mut ~bytes: mut ~Vector(U8),
    ): Result(String, List(ValidationError)) {
        if at >= end { Result.Ok("") } else {
            match utf8CodePoint(at, end, ~bytes) {
                Result.Err(errors) -> Result.Err(errors)
                Result.Ok(pair) -> {
                    let (code, next) = pair
                    match decodeUtf8At(next, end, ~bytes) {
                        Result.Ok(rest) -> Result.Ok("\${Char.fromCode(code)}\${rest}")
                        Result.Err(errors) -> Result.Err(errors)
                    }
                }
            }
        }
    }

    // A u32 byte length then that many UTF-8 bytes, giving the text and the next position.
    fn parseText(at: Int, mut ~bytes: mut ~Vector(U8)): Result((String, Int), List(ValidationError)) {
        match readU32(at, ~bytes) {
            Result.Err(errors) -> Result.Err(errors)
            Result.Ok(length) -> {
                let start = at + 4
                let end = start + Int.fromInteger(length)
                try {
                    if end > Vector.size(~bytes) {
                        Result.Err(transportError("${schemaErrorCodes.transportTruncated}", "${schemaExpectedText.transport.completeString}"))
                    } else {
                        match decodeUtf8At(start, end, ~bytes) {
                            Result.Ok(text) -> Result.Ok((text, end))
                            Result.Err(errors) -> Result.Err(errors)
                        }
                    }
                } catch {
                    _ -> Result.Err(transportError("${schemaErrorCodes.transportMalformed}", "${schemaExpectedText.transport.validUtf8}"))
                }
            }
        }
    }

    fn pow2(exponent: Int): Float {
        if exponent == 0 { 1.0 } else if exponent > 0 {
            2.0 * pow2(exponent - 1)
        } else {
            0.5 * pow2(exponent + 1)
        }
    }

    // Rebuild the exact binary64 from its bits. The mantissa plus its implicit bit is at most
    // 2^53 - 1, so it is exact as an Int; multiplying by a power of two only adjusts the
    // exponent. Signed zero is produced as -1.0 * 0.0, not by subtracting zero from zero.
    fn floatFromBits(bits: U64): Float {
        let sign = bitShiftRight(bits, 63) == U64.fromInteger(1)
        let exponent = Int.fromInteger(bitAnd(bitShiftRight(bits, 52), U64.fromInteger(2047)))
        let mantissa = Int.fromInteger(bitAnd(bits, U64.fromInteger(4503599627370495)))
        let magnitude = if exponent == 0 {
            Float.fromInt(mantissa) * pow2(0 - 1074)
        } else {
            Float.fromInt(mantissa + 4503599627370496) * pow2(exponent - 1075)
        }
        if sign {
            if exponent == 0 && mantissa == 0 { 0.0 * (0.0 - 1.0) } else {
                0.0 - magnitude
            }
        } else {
            magnitude
        }
    }

    fn parseBool(at: Int, depth: Int, mut ~bytes: mut ~Vector(U8)): Parse {
        match byteAt(at, ~bytes) {
            Result.Err(errors) -> Parse.ParseErr(errors)
            Result.Ok(byte) -> {
                let value = Int.fromInteger(byte)
                if value == 0 { Parse.ParseOk(Input.IBool(false), at + 1) } else if value == 1 {
                    Parse.ParseOk(Input.IBool(true), at + 1)
                } else {
                    Parse.ParseErr(transportError("${schemaErrorCodes.transportMalformed}", "${schemaExpectedText.transport.boolByte}"))
                }
            }
        }
    }

    fn parseStringInput(at: Int, depth: Int, mut ~bytes: mut ~Vector(U8)): Parse {
        match parseText(at, ~bytes) {
            Result.Err(errors) -> Parse.ParseErr(errors)
            Result.Ok(pair) -> {
                let (text, next) = pair
                Parse.ParseOk(Input.IString(text), next)
            }
        }
    }

    fn parseIntegerInput(at: Int, depth: Int, mut ~bytes: mut ~Vector(U8)): Parse {
        match parseText(at, ~bytes) {
            Result.Err(errors) -> Parse.ParseErr(errors)
            Result.Ok(pair) -> {
                let (text, next) = pair
                Parse.ParseOk(Input.IInteger(text), next)
            }
        }
    }

    fn parseEnumInput(at: Int, depth: Int, mut ~bytes: mut ~Vector(U8)): Parse {
        match parseText(at, ~bytes) {
            Result.Err(errors) -> Parse.ParseErr(errors)
            Result.Ok(pair) -> {
                let (text, next) = pair
                Parse.ParseOk(Input.IEnum(text), next)
            }
        }
    }

    fn parseFloatInput(at: Int, depth: Int, mut ~bytes: mut ~Vector(U8)): Parse {
        match readU64(at, ~bytes) {
            Result.Err(errors) -> Parse.ParseErr(errors)
            Result.Ok(bits) -> {
                let exponent = Int.fromInteger(
                    bitAnd(bitShiftRight(bits, 52), U64.fromInteger(2047)),
                )
                if exponent == 2047 {
                    Parse.ParseErr(transportError("${schemaErrorCodes.transportMalformed}", "${schemaExpectedText.transport.finiteFloat}"))
                } else {
                    Parse.ParseOk(Input.IFloat(floatFromBits(bits)), at + 8)
                }
            }
        }
    }

    fn parseSome(at: Int, depth: Int, mut ~bytes: mut ~Vector(U8)): Parse {
        match parseValue(at, depth + 1, ~bytes) {
            Parse.ParseErr(errors) -> Parse.ParseErr(errors)
            Parse.ParseOk(value, next) -> Parse.ParseOk(Input.ISome(value), next)
        }
    }

    // Entries and items are accumulated in reverse and flipped once, so parsing stays linear.
    fn parseEntries(
        count: Int,
        at: Int,
        acc: List(InputField),
        depth: Int,
        mut ~bytes: mut ~Vector(U8),
    ): Parse {
        if count == 0 { Parse.ParseOk(Input.IRecord(reverse(acc)), at) } else {
            match parseText(at, ~bytes) {
                Result.Err(errors) -> Parse.ParseErr(errors)
                Result.Ok(pair) -> {
                    let (key, next) = pair
                    match parseValue(next, depth + 1, ~bytes) {
                        Parse.ParseErr(errors) -> Parse.ParseErr(errors)
                        Parse.ParseOk(value, after) -> parseEntries(
                            count - 1,
                            after,
                            [InputField.{key: key, value: value}, ...acc],
                            depth,
                            ~bytes,
                        )
                    }
                }
            }
        }
    }

    fn parseRecord(at: Int, depth: Int, mut ~bytes: mut ~Vector(U8)): Parse {
        match readU32(at, ~bytes) {
            Result.Err(errors) -> Parse.ParseErr(errors)
            Result.Ok(count) -> {
                let entries = Int.fromInteger(count)
                if entries > transportLimit() {
                    Parse.ParseErr(transportError("${schemaErrorCodes.transportTooLarge}", "${schemaExpectedText.transport.boundedRecord}"))
                } else {
                    parseEntries(entries, at + 4, [], depth, ~bytes)
                }
            }
        }
    }

    type Items = [ItemsOk(List(Input), Int), ItemsErr(List(ValidationError))]

    fn parseItems(count: Int, at: Int, acc: List(Input), depth: Int, mut ~bytes: mut ~Vector(U8)): Items {
        if count == 0 { Items.ItemsOk(reverse(acc), at) } else {
            match parseValue(at, depth + 1, ~bytes) {
                Parse.ParseErr(errors) -> Items.ItemsErr(errors)
                Parse.ParseOk(value, after) -> parseItems(count - 1, after, [value, ...acc], depth, ~bytes)
            }
        }
    }

    // A u32 count and then that many values; \`what\` names the container in the limit error.
    fn parseCounted(at: Int, depth: Int, what: String, mut ~bytes: mut ~Vector(U8)): Items {
        match readU32(at, ~bytes) {
            Result.Err(errors) -> Items.ItemsErr(errors)
            Result.Ok(count) -> {
                let items = Int.fromInteger(count)
                if items > transportLimit() {
                    Items.ItemsErr(transportError("${schemaErrorCodes.transportTooLarge}", what))
                } else {
                    parseItems(items, at + 4, [], depth, ~bytes)
                }
            }
        }
    }

    fn parseList(at: Int, depth: Int, mut ~bytes: mut ~Vector(U8)): Parse {
        match parseCounted(at, depth, "${schemaExpectedText.transport.boundedList}", ~bytes) {
            Items.ItemsErr(errors) -> Parse.ParseErr(errors)
            Items.ItemsOk(items, next) -> Parse.ParseOk(Input.IList(items), next)
        }
    }

    fn parseCase(at: Int, depth: Int, mut ~bytes: mut ~Vector(U8)): Parse {
        match parseText(at, ~bytes) {
            Result.Err(errors) -> Parse.ParseErr(errors)
            Result.Ok(pair) -> {
                let (name, next) = pair
                match parseCounted(next, depth, "${schemaExpectedText.transport.boundedPayload}", ~bytes) {
                    Items.ItemsErr(errors) -> Parse.ParseErr(errors)
                    Items.ItemsOk(items, after) -> Parse.ParseOk(Input.ICase(name, items), after)
                }
            }
        }
    }

    fn parseValue(at: Int, depth: Int, mut ~bytes: mut ~Vector(U8)): Parse {
        if depth > transportDepthLimit() {
            Parse.ParseErr(transportError("${schemaErrorCodes.transportDepth}", "${schemaExpectedText.transport.depth}"))
        } else {
            match byteAt(at, ~bytes) {
                Result.Err(errors) -> Parse.ParseErr(errors)
                Result.Ok(byte) -> {
                    let tag = Int.fromInteger(byte)
                    if tag == ${schemaInputTags.bool.tag} { parseBool(at + 1, depth, ~bytes) } else if tag == ${schemaInputTags.string.tag} {
                        parseStringInput(at + 1, depth, ~bytes)
                    } else if tag == ${schemaInputTags.integer.tag} {
                        parseIntegerInput(at + 1, depth, ~bytes)
                    } else if tag == ${schemaInputTags.float.tag} {
                        parseFloatInput(at + 1, depth, ~bytes)
                    } else if tag == ${schemaInputTags.record.tag} {
                        parseRecord(at + 1, depth, ~bytes)
                    } else if tag == ${schemaInputTags.enum.tag} {
                        parseEnumInput(at + 1, depth, ~bytes)
                    } else if tag == ${schemaInputTags.none.tag} {
                        Parse.ParseOk(Input.INone, at + 1)
                    } else if tag == ${schemaInputTags.some.tag} {
                        parseSome(at + 1, depth, ~bytes)
                    } else if tag == ${schemaInputTags.list.tag} {
                        parseList(at + 1, depth, ~bytes)
                    } else if tag == ${schemaInputTags.case.tag} {
                        parseCase(at + 1, depth, ~bytes)
                    } else {
                        Parse.ParseErr(transportError("${schemaErrorCodes.transportTag}", "${schemaExpectedText.transport.tag}"))
                    }
                }
            }
        }
    }

    // Parse one canonical Input value and decode it with the same typed decoder as \`decode\`.
    // The buffer is borrowed, never copied: parsing only reads it.
    fn decodeBytes(schema: Schema(a), mut ~bytes: mut ~Vector(U8)): Result(a, List(ValidationError)) {
        try {
            let size = Vector.size(~bytes)
            if size > transportLimit() {
                Result.Err(transportError("${schemaErrorCodes.transportTooLarge}", "${schemaExpectedText.transport.bytes}"))
            } else {
                match parseValue(0, 0, ~bytes) {
                    Parse.ParseErr(errors) -> Result.Err(errors)
                    Parse.ParseOk(input, at) -> {
                        if at == size { decode(schema, input) } else {
                            Result.Err(transportError("${schemaErrorCodes.transportTrailing}", "${schemaExpectedText.transport.noTrailing}"))
                        }
                    }
                }
            }
        } catch {
            _ -> Result.Err(transportError("${schemaErrorCodes.transportMalformed}", "${schemaExpectedText.transport.wellFormedBytes}"))
        }
    }

    // ---- Canonical binary writer (schemaTransportVersion ${schemaTransportVersion}) ----
    //
    // \`encodeBytes\` is the inverse of \`decodeBytes\`: it encodes a typed value to its canonical
    // Input and writes the same little-endian tag layout the parser and generated codecs read.
    // The depth, finiteness, count and byte limits are checked by a sizing pass before the output
    // vector is allocated. Integer and enum text is written as given (generated encoders produce
    // canonical base-10 integer text), and floats are finite binary64 written bit for bit.

    fn encodeBytes(schema: Schema(a), value: a): Result(Vector(U8), List(ValidationError)) {
        match encode(schema, value) {
            Result.Err(errors) -> Result.Err(errors)
            Result.Ok(input) -> encodeInputBytes(input)
        }
    }

    // Encode one portable Input value as the canonical bytes. This is also the writer behind the
    // tea-ui snapshot module.
    fn encodeInputBytes(input: Input): Result(Vector(U8), List(ValidationError)) {
        match measureInput(input, 0, 0) {
            Result.Err(errors) -> Result.Err(errors)
            Result.Ok(size) -> packInput(input, size)
        }
    }

    fn nonFiniteError(): List(ValidationError) {
        [error([], "${schemaErrorCodes.nonFinite}", "${schemaExpectedText.nonFinite}")]
    }

    fn tooLargeError(expected: String): List(ValidationError) {
        transportError("${schemaErrorCodes.transportTooLarge}", expected)
    }

    fn bytesTooLargeError(): List(ValidationError) {
        tooLargeError("${schemaExpectedText.transport.bytes}")
    }

    fn addBytes(total: Int, amount: Int): Result(Int, List(ValidationError)) {
        let next = total + amount
        if next > transportLimit() { Result.Err(bytesTooLargeError()) } else { Result.Ok(next) }
    }

    // ---- Size and limit pass: nothing is allocated here. ----

    fn measureInput(input: Input, depth: Int, total: Int): Result(Int, List(ValidationError)) {
        if depth > transportDepthLimit() {
            Result.Err(transportError("${schemaErrorCodes.transportDepth}", "${schemaExpectedText.transport.depth}"))
        } else {
            match input {
                Input.IBool(_) -> addBytes(total, 2)
                Input.IString(text) -> addBytes(total, 5 + String.byteCount(text))
                Input.IInteger(text) -> addBytes(total, 5 + String.byteCount(text))
                Input.IFloat(value) -> {
                    if value - value == 0.0 { addBytes(total, 9) } else {
                        Result.Err(nonFiniteError())
                    }
                }
                Input.IRecord(entries) -> {
                    let count = itemCount(entries)
                    if count > transportEntryLimit() {
                        Result.Err(tooLargeError("${schemaExpectedText.transport.boundedRecord}"))
                    } else {
                        match addBytes(total, 5) {
                            Result.Err(errors) -> Result.Err(errors)
                            Result.Ok(base) -> measureEntries(entries, depth, base)
                        }
                    }
                }
                Input.IEnum(text) -> addBytes(total, 5 + String.byteCount(text))
                Input.INone -> addBytes(total, 1)
                Input.ISome(inner) -> match addBytes(total, 1) {
                    Result.Err(errors) -> Result.Err(errors)
                    Result.Ok(base) -> measureInput(inner, depth + 1, base)
                }
                Input.IList(items) -> {
                    let count = itemCount(items)
                    if count > listLimit() || count > transportEntryLimit() {
                        Result.Err(tooLargeError("${schemaExpectedText.transport.boundedList}"))
                    } else {
                        match addBytes(total, 5) {
                            Result.Err(errors) -> Result.Err(errors)
                            Result.Ok(base) -> measureItems(items, depth, base)
                        }
                    }
                }
                Input.ICase(name, items) -> {
                    let count = itemCount(items)
                    if count > transportEntryLimit() {
                        Result.Err(tooLargeError("${schemaExpectedText.transport.boundedPayload}"))
                    } else {
                        match addBytes(total, 9 + String.byteCount(name)) {
                            Result.Err(errors) -> Result.Err(errors)
                            Result.Ok(base) -> measureItems(items, depth, base)
                        }
                    }
                }
            }
        }
    }

    fn measureEntries(
        entries: List(InputField),
        depth: Int,
        total: Int,
    ): Result(Int, List(ValidationError)) {
        match entries {
            [] -> Result.Ok(total)
            [field, ...rest] -> match addBytes(total, 4 + String.byteCount(field.key)) {
                Result.Err(errors) -> Result.Err(errors)
                Result.Ok(withKey) -> match measureInput(field.value, depth + 1, withKey) {
                    Result.Err(errors) -> Result.Err(errors)
                    Result.Ok(next) -> measureEntries(rest, depth, next)
                }
            }
        }
    }

    fn measureItems(
        items: List(Input),
        depth: Int,
        total: Int,
    ): Result(Int, List(ValidationError)) {
        match items {
            [] -> Result.Ok(total)
            [item, ...rest] -> match measureInput(item, depth + 1, total) {
                Result.Err(errors) -> Result.Err(errors)
                Result.Ok(next) -> measureItems(rest, depth, next)
            }
        }
    }

    // ---- Write pass: the measured size is already known and within the transport limit. ----

    fn packInput(input: Input, size: Int): Result(Vector(U8), List(ValidationError)) {
        if size > transportLimit() {
            Result.Err(bytesTooLargeError())
        } else {
            try {
                let mut out = Vector.array(size, U8.fromInteger(0))
                let end = writeInput(input, 0, ~out)
                if end == size { Result.Ok(out) } else {
                    Result.Err(transportError("${schemaErrorCodes.transportMalformed}", "${schemaExpectedText.transport.canonicalValue}"))
                }
            } catch {
                _ -> Result.Err(transportError("${schemaErrorCodes.transportMalformed}", "${schemaExpectedText.transport.canonicalValue}"))
            }
        }
    }

    fn putByte(byte: Int, at: Int, mut ~out: mut ~Vector(U8)): Int {
        out[at] := U8.fromInteger(byte)
        at + 1
    }

    fn writeInput(input: Input, at: Int, mut ~out: mut ~Vector(U8)): Int {
        match input {
            Input.IBool(flag) -> {
                let next = putByte(${schemaInputTags.bool.tag}, at, ~out)
                putByte(if flag { 1 } else { 0 }, next, ~out)
            }
            Input.IString(text) -> {
                let next = putByte(${schemaInputTags.string.tag}, at, ~out)
                putText(text, next, ~out)
            }
            Input.IInteger(text) -> {
                let next = putByte(${schemaInputTags.integer.tag}, at, ~out)
                putText(text, next, ~out)
            }
            Input.IFloat(value) -> {
                let next = putByte(${schemaInputTags.float.tag}, at, ~out)
                putFloat(value, next, ~out)
            }
            Input.IRecord(entries) -> {
                let next = putByte(${schemaInputTags.record.tag}, at, ~out)
                let counted = putU32(itemCount(entries), next, ~out)
                writeEntries(entries, counted, ~out)
            }
            Input.IEnum(text) -> {
                let next = putByte(${schemaInputTags.enum.tag}, at, ~out)
                putText(text, next, ~out)
            }
            Input.INone -> putByte(${schemaInputTags.none.tag}, at, ~out)
            Input.ISome(inner) -> {
                let next = putByte(${schemaInputTags.some.tag}, at, ~out)
                writeInput(inner, next, ~out)
            }
            Input.IList(items) -> {
                let next = putByte(${schemaInputTags.list.tag}, at, ~out)
                let counted = putU32(itemCount(items), next, ~out)
                writeItems(items, counted, ~out)
            }
            Input.ICase(name, items) -> {
                let next = putByte(${schemaInputTags.case.tag}, at, ~out)
                let named = putText(name, next, ~out)
                let counted = putU32(itemCount(items), named, ~out)
                writeItems(items, counted, ~out)
            }
        }
    }

    fn writeItems(items: List(Input), at: Int, mut ~out: mut ~Vector(U8)): Int {
        match items {
            [] -> at
            [item, ...rest] -> {
                let next = writeInput(item, at, ~out)
                writeItems(rest, next, ~out)
            }
        }
    }

    fn writeEntries(entries: List(InputField), at: Int, mut ~out: mut ~Vector(U8)): Int {
        match entries {
            [] -> at
            [field, ...rest] -> {
                let named = putText(field.key, at, ~out)
                let next = writeInput(field.value, named, ~out)
                writeEntries(rest, next, ~out)
            }
        }
    }

    // \`%\` binds more loosely than \`+\` and \`/\` tighter, so every remainder is parenthesized.
    fn putU32(n: Int, at: Int, mut ~out: mut ~Vector(U8)): Int {
        let a = putByte((n % 256), at, ~out)
        let b = putByte(((n / 256) % 256), a, ~out)
        let c = putByte(((n / 65536) % 256), b, ~out)
        putByte(((n / 16777216) % 256), c, ~out)
    }

    fn putText(text: String, at: Int, mut ~out: mut ~Vector(U8)): Int {
        let chars = String.charList(text)
        let next = putU32(String.byteCount(text), at, ~out)
        putChars(chars, next, ~out)
    }

    fn putChars(chars: List(Char), at: Int, mut ~out: mut ~Vector(U8)): Int {
        match chars {
            [] -> at
            [char, ...rest] -> {
                let next = putChar(Char.code(char), at, ~out)
                putChars(rest, next, ~out)
            }
        }
    }

    fn putChar(code: Int, at: Int, mut ~out: mut ~Vector(U8)): Int {
        if code < 128 { putByte(code, at, ~out) } else if code < 2048 {
            let a = putByte(192 + code / 64, at, ~out)
            putByte(128 + (code % 64), a, ~out)
        } else if code < 65536 {
            let a = putByte(224 + code / 4096, at, ~out)
            let b = putByte(128 + (code / 64 % 64), a, ~out)
            putByte(128 + (code % 64), b, ~out)
        } else {
            let a = putByte(240 + code / 262144, at, ~out)
            let b = putByte(128 + (code / 4096 % 64), a, ~out)
            let c = putByte(128 + (code / 64 % 64), b, ~out)
            putByte(128 + (code % 64), c, ~out)
        }
    }

    // Negative zero compares equal to zero, so its sign is read from the reciprocal: a Float
    // division by zero is IEEE-754 infinity (never a checked failure), so 1.0 / -0.0 is negative.
    fn negativeFloat(value: Float): Bool {
        value < 0.0 || 1.0 / value < 0.0
    }

    // A finite binary64 as eight little-endian bytes. There is no bit cast, so the value is taken
    // apart arithmetically: scaling by a power of two is exact, the exponent is found by
    // normalizing into [1, 2), and the significand (below 2^53) is read into an Int with
    // \`Float.floor\`. The size pass has already refused non-finite values.
    fn putFloat(value: Float, at: Int, mut ~out: mut ~Vector(U8)): Int {
        let negative = negativeFloat(value)
        let magnitude = if value < 0.0 { 0.0 - value } else { value }
        if magnitude == 0.0 { putFloatBits(0, 0, negative, at, ~out) } else {
            normalizeFloat(magnitude, 0, negative, at, ~out)
        }
    }

    fn normalizeFloat(
        m: Float,
        e: Int,
        negative: Bool,
        at: Int,
        mut ~out: mut ~Vector(U8),
    ): Int {
        if m >= 2.0 { normalizeFloat(m / 2.0, e + 1, negative, at, ~out) } else if m < 1.0 {
            normalizeFloat(m * 2.0, e - 1, negative, at, ~out)
        } else if e < 0 - 1022 {
            // Subnormal: exponent field 0, significand = value * 2^1074 (m * 2^(e + 1074)).
            putFloatBits(0, wholeFloat(scaleFloat(m, e + 1074)), negative, at, ~out)
        } else {
            putFloatBits(e + 1023, wholeFloat((m - 1.0) * 4503599627370496.0), negative, at, ~out)
        }
    }

    fn scaleFloat(m: Float, power: Int): Float {
        if power == 0 { m } else { scaleFloat(m * 2.0, power - 1) }
    }

    // The integer value of a non-negative whole Float below 2^53 (the conversion is exact there,
    // so the checked failure cannot happen).
    fn wholeFloat(m: Float): Int {
        try {
            Float.floor(m)
        } catch {
            _ -> 0
        }
    }

    fn putFloatBits(
        exponent: Int,
        significand: Int,
        negative: Bool,
        at: Int,
        mut ~out: mut ~Vector(U8),
    ): Int {
        let b0 = putByte((significand % 256), at, ~out)
        let b1 = putByte(((significand / 256) % 256), b0, ~out)
        let b2 = putByte(((significand / 65536) % 256), b1, ~out)
        let b3 = putByte(((significand / 16777216) % 256), b2, ~out)
        let b4 = putByte(((significand / 4294967296) % 256), b3, ~out)
        let b5 = putByte(((significand / 1099511627776) % 256), b4, ~out)
        let b6 = putByte(
            ((significand / 281474976710656) % 16) + (exponent % 16) * 16,
            b5,
            ~out,
        )
        putByte((exponent / 16) + (if negative { 128 } else { 0 }), b6, ~out)
    }

    fn decodeString(found: Lookup(Input), path: List(String)): Result(String, List(ValidationError)) {
        match found {
            Lookup.Found(Input.IString(text)) -> Result.Ok(text)
            Lookup.Found(_) -> Result.Err([error(path, "${schemaErrorCodes.type}", "${schemaScalarExpected.String}")])
            Lookup.Missing -> Result.Err([error(path, "${schemaErrorCodes.missing}", "${schemaScalarExpected.String}")])
            Lookup.Duplicated -> Result.Err([error(path, "${schemaErrorCodes.duplicate}", "${schemaScalarExpected.String}")])
        }
    }

    fn decodeBool(found: Lookup(Input), path: List(String)): Result(Bool, List(ValidationError)) {
        match found {
            Lookup.Found(Input.IBool(value)) -> Result.Ok(value)
            Lookup.Found(_) -> Result.Err([error(path, "${schemaErrorCodes.type}", "${schemaScalarExpected.Bool}")])
            Lookup.Missing -> Result.Err([error(path, "${schemaErrorCodes.missing}", "${schemaScalarExpected.Bool}")])
            Lookup.Duplicated -> Result.Err([error(path, "${schemaErrorCodes.duplicate}", "${schemaScalarExpected.Bool}")])
        }
    }

    fn decodeFloat(found: Lookup(Input), path: List(String)): Result(Float, List(ValidationError)) {
        match found {
            Lookup.Found(Input.IFloat(value)) -> {
                if value * 0 == 0 { Result.Ok(value) } else {
                    Result.Err([error(path, "${schemaErrorCodes.nonFinite}", "${schemaExpectedText.nonFinite}")])
                }
            }
            Lookup.Found(_) -> Result.Err([error(path, "${schemaErrorCodes.type}", "${schemaScalarExpected.Float}")])
            Lookup.Missing -> Result.Err([error(path, "${schemaErrorCodes.missing}", "${schemaScalarExpected.Float}")])
            Lookup.Duplicated -> Result.Err([error(path, "${schemaErrorCodes.duplicate}", "${schemaScalarExpected.Float}")])
        }
    }

    // Canonical base-10 text: optional \`-\`, no leading \`+\`, no leading zeros except \`0\`, and
    // no negative zero. The unsigned scalars are additionally range-checked against their
    // maximum when their text is decoded.
    fn isDigit(char: Char): Bool {
        let code = Char.code(char)
        code >= Char.code('0') && code <= Char.code('9')
    }

    fn digitValue(char: Char): Int { Char.code(char) - Char.code('0') }

    fn allDigits(chars: List(Char)): Bool {
        match chars {
            [] -> true
            [char, ...rest] -> if isDigit(char) { allDigits(rest) } else { false }
        }
    }

    fn canonicalDigits(chars: List(Char)): Bool {
        match chars {
            [] -> false
            ['0'] -> true
            ['0', ..._] -> false
            [first, ...rest] -> if first >= '1' && first <= '9' { allDigits(rest) } else { false }
        }
    }

    fn canonicalInteger(text: String): Bool {
        match String.charList(text) {
            [] -> false
            ['-', ...rest] -> match rest {
                ['0'] -> false
                _ -> canonicalDigits(rest)
            }
            digits -> canonicalDigits(digits)
        }
    }

    fn notNegative(text: String): Bool {
        match String.charList(text) {
            ['-', ..._] -> false
            _ -> true
        }
    }

    fn admittedInteger(text: String, unsigned: Bool): Bool {
        if unsigned { canonicalInteger(text) && notNegative(text) } else { canonicalInteger(text) }
    }

    // \`name\` is the scalar being decoded (Int, U8, U32 or U64): the expected text of a mistyped,
    // missing or duplicated value, matching the other scalars and the external JavaScript artifact.
    fn integerText(
        found: Lookup(Input),
        path: List(String),
        unsigned: Bool,
        name: String,
    ): Result(String, List(ValidationError)) {
        match found {
            Lookup.Found(Input.IInteger(text)) -> {
                if admittedInteger(text, unsigned) { Result.Ok(text) } else {
                    Result.Err([error(path, "${schemaErrorCodes.canonicalInteger}", "${schemaExpectedText.canonicalInteger}")])
                }
            }
            Lookup.Found(_) -> Result.Err([error(path, "${schemaErrorCodes.type}", name)])
            Lookup.Missing -> Result.Err([error(path, "${schemaErrorCodes.missing}", name)])
            Lookup.Duplicated -> Result.Err([error(path, "${schemaErrorCodes.duplicate}", name)])
        }
    }

    fn accumulateInt(acc: Int, chars: List(Char)): Int {
        match chars {
            [] -> acc
            [char, ...rest] -> accumulateInt(acc * 10 + digitValue(char), rest)
        }
    }

    fn accumulateU64(acc: U64, chars: List(Char)): U64 {
        match chars {
            [] -> acc
            [char, ...rest] -> accumulateU64(
                acc * U64.fromInteger(10) + U64.fromInteger(digitValue(char)),
                rest,
            )
        }
    }

    fn outOfRange(path: List(String)): Result(Int, List(ValidationError)) {
        Result.Err([error(path, "${schemaErrorCodes.integerRange}", "${schemaExpectedText.integerRange}")])
    }

${decodeInt}

    fn charCount(chars: List(Char)): Int {
        match chars {
            [] -> 0
            [_, ...rest] -> 1 + charCount(rest)
        }
    }

    fn charAtMost(a: List(Char), b: List(Char)): Bool {
        match a {
            [] -> true
            [c, ...rest] -> match b {
                [] -> false
                [d, ...restB] -> {
                    if Char.code(c) < Char.code(d) { true } else {
                        if Char.code(c) > Char.code(d) { false } else { charAtMost(rest, restB) }
                    }
                }
            }
        }
    }

    fn digitsAtMost(digits: List(Char), maxText: String): Bool {
        let bound = String.charList(maxText)
        if charCount(digits) > charCount(bound) { false } else {
            if charCount(digits) < charCount(bound) { true } else { charAtMost(digits, bound) }
        }
    }

    fn integerFits(text: String, maxText: String): Bool {
        digitsAtMost(String.charList(text), maxText)
    }

    // The admitted Int domain. In exact mode it is 64-bit; otherwise it is the largest range
    // a JavaScript number represents exactly, so every backend admits the same values.
    fn intTextFits(text: String): Bool {
        match String.charList(text) {
            ['-', ...digits] -> digitsAtMost(digits, "${maxNegativeMagnitude}")
            digits -> digitsAtMost(digits, "${maxInt}")
        }
    }

    fn decodeU8(found: Lookup(Input), path: List(String)): Result(U8, List(ValidationError)) {
        match integerText(found, path, true, "${schemaIntegerRules.U8.scalar}") {
            Result.Ok(text) -> {
                if integerFits(text, "${schemaIntegerRules.U8.bounds.max}") {
                    Result.Ok(U8.fromInteger(accumulateInt(0, String.charList(text))))
                } else {
                    Result.Err([error(path, "${schemaErrorCodes.integerRange}", "${schemaExpectedText.integerRange}")])
                }
            }
            Result.Err(errors) -> Result.Err(errors)
        }
    }

    fn decodeU32(found: Lookup(Input), path: List(String)): Result(U32, List(ValidationError)) {
        match integerText(found, path, true, "${schemaIntegerRules.U32.scalar}") {
            Result.Ok(text) -> {
                if integerFits(text, "${schemaIntegerRules.U32.bounds.max}") {
                    Result.Ok(U32.fromInteger(accumulateInt(0, String.charList(text))))
                } else {
                    Result.Err([error(path, "${schemaErrorCodes.integerRange}", "${schemaExpectedText.integerRange}")])
                }
            }
            Result.Err(errors) -> Result.Err(errors)
        }
    }

    fn decodeU64(found: Lookup(Input), path: List(String)): Result(U64, List(ValidationError)) {
        match integerText(found, path, true, "${schemaIntegerRules.U64.scalar}") {
            Result.Ok(text) -> {
                if integerFits(text, "${schemaIntegerRules.U64.bounds.max}") {
                    Result.Ok(accumulateU64(U64.fromInteger(0), String.charList(text)))
                } else {
                    Result.Err([error(path, "${schemaErrorCodes.integerRange}", "${schemaExpectedText.integerRange}")])
                }
            }
            Result.Err(errors) -> Result.Err(errors)
        }
    }

    // Canonical base-10 text of a value, for generated encoders.
    fn digitChar(digit: Int): Char { Char.fromCode(48 + digit) }

    fn showNonNegativeInt(n: Int): String {
        if n < 10 { "\${digitChar(n)}" } else { "\${showNonNegativeInt(n / 10)}\${digitChar(n % 10)}" }
    }

    // Prints a negative value without negating it, so Int's minimum needs no special case:
    // its leading digit comes from the remainder, which is always small enough to negate.
    fn showNegativeInt(n: Int): String {
        if n > -10 { "-\${digitChar(0 - n)}" } else {
            "\${showNegativeInt(n / 10)}\${digitChar(0 - (n % 10))}"
        }
    }

    fn showInt(value: Int): String {
        try {
            if value < 0 { showNegativeInt(value) } else { showNonNegativeInt(value) }
        } catch {
            _ -> "0"
        }
    }

    fn showNonNegativeU64(n: U64): String {
        let ten = U64.fromInteger(10)
        if n < ten { "\${digitChar(Int.fromInteger(n))}" } else { "\${showNonNegativeU64(n / ten)}\${digitChar(Int.fromInteger(n % ten))}" }
    }

    fn showU64(value: U64): String {
        try {
            showNonNegativeU64(value)
        } catch {
            _ -> "0"
        }
    }
${jsonCodecMethods}
}
`;
}
