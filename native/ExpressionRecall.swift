import Foundation

struct ExpressionRequest {
    let system: String, content: String, tokens: String, temperature: String, grammar: String
    static func prepare(_ message: [String: Any], task: [String: Any]) throws -> ExpressionRequest {
        guard let config = task["expression"] as? [String: Any], config["version"] as? Int == 1,
            let system = config["system"] as? String, let instruction = config["instruction"] as? String
        else { throw RecallFailure(message: "Update local recall with Repair in Glint for Mac → Manage models.") }
        guard let quote = message["quote"] as? String, !quote.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
            quote.utf16.count <= 1200,
            let context = message["context"] as? [String: String], context.count == 2,
            let before = context["before"], let after = context["after"], before.utf16.count <= 400, after.utf16.count <= 400,
            quote.utf16.count + before.utf16.count + after.utf16.count <= 1800,
            let options = message["options"] as? [String: Any],
            let exercise = options["exercise"] as? String, ["meaning", "expression", "usage"].contains(exercise),
            let input = options["input"] as? String, ["english", "mixed"].contains(input),
            let detail = options["detail"] as? String, ["brief", "example"].contains(detail),
            let temperature = options["temperature"] as? Double, [0, 0.4, 0.7].contains(temperature),
            let instructions = options["instructions"] as? String, instructions.utf16.count <= 400
        else { throw RecallFailure(message: "Invalid expression-learning source or settings.") }
        let target: String?
        if let value = message["targetExpression"] {
            guard let supplied = value as? String, supplied == quote, supplied.utf16.count <= 120,
                supplied == supplied.trimmingCharacters(in: .whitespacesAndNewlines)
            else { throw RecallFailure(message: "Invalid selected expression. Select the complete expression again.") }
            target = supplied
        } else { target = nil }
        let escape: (String) -> String = { $0.replacingOccurrences(of: "<|", with: "< | ") }
        let exerciseText = exercise == "expression"
            ? "Write a short English question giving a meaning or situation so the learner recalls the expression. The question must not contain the expression."
            : exercise == "meaning" ? "Ask the learner what the selected expression means in this context."
            : "Ask the learner to write a sentence using the selected expression in a simple situation relevant to the supplied explanation. Name the expression in the question. Do not ask for advice about the topic."
        let content = """
        \(instruction)
        \(exerciseText)
        \(detail == "example" ? "Include one short, natural everyday sentence using the expression with the meaning supplied by the explanation. The example must demonstrate the expression, not just discuss its topic." : "Keep the meaning brief. Set example to an empty string.")
        Input: \(input == "mixed" ? "English with Bengali explanations; use both to understand the meaning." : "English.") Output: English.
        User style preference: \(escape(instructions))
        SAVED HIGHLIGHT: \(escape(quote))
        BEFORE: \(escape(before))
        AFTER: \(escape(after))
        \(target.map { "SELECTED EXPRESSION (copy in full): " + escape($0) } ?? "")
        Respond with JSON only. Use these four keys: expression, meaning, question, example. Each value must contain your answer, not a description of the field. Copy one English expression exactly from the highlight, without rewriting or translating it. Meaning must explain the expression in one short sentence in simple everyday words. Question must be a short practice question. Example must be one actual sentence or "" if not requested.
        If there is no clear expression or enough information to explain its meaning, return {"status":"unavailable"}.
        """
        return ExpressionRequest(system: system, content: content, tokens: detail == "example" ? "320" : "224", temperature: String(temperature),
            grammar: try responseGrammar(quote: quote, example: detail == "example", target: target))
    }
    // Enumerate whole-word English spans only while the source is small enough.
    // Long sources retain free selection plus the exact-source result check;
    // never silently restrict them to the first few candidate phrases.
    static func sourceExpressions(_ quote: String) throws -> [String]? {
        let words = try NSRegularExpression(pattern: #"\p{Latin}+(?:[’'-]\p{Latin}+)*"#)
        let source = quote as NSString
        let matches = words.matches(in: quote, range: NSRange(location: 0, length: source.length))
        var choices: [String] = [], seen = Set<String>()
        for start in matches.indices {
            for end in start..<min(matches.count, start + 8) {
                if end > start {
                    let gap = NSRange(location: NSMaxRange(matches[end - 1].range),
                        length: matches[end].range.location - NSMaxRange(matches[end - 1].range))
                    if !source.substring(with: gap).allSatisfy({ $0 == " " || $0 == "\t" }) { break }
                }
                let range = NSRange(location: matches[start].range.location,
                    length: NSMaxRange(matches[end].range) - matches[start].range.location)
                if range.length > 120 { break }
                let value = source.substring(with: range)
                if value.utf16.count >= 2, seen.insert(value).inserted {
                    choices.append(value)
                    if choices.count > 256 { return nil }
                }
            }
        }
        return choices.isEmpty ? nil : choices
    }
    static func responseGrammar(quote: String, example: Bool, target: String? = nil) throws -> String {
        var rules = Self.rules
        if let choices = try target.map({ [$0] }) ?? sourceExpressions(quote) {
            // Encode the JSON string, then encode it again as a GBNF literal.
            // Quotes/backslashes and Unicode must survive both layers.
            let literals = try choices.map { value -> String in
                let json = try JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed, .withoutEscapingSlashes])
                let terminal = try JSONSerialization.data(withJSONObject: String(decoding: json, as: UTF8.self), options: [.fragmentsAllowed, .withoutEscapingSlashes])
                return String(decoding: terminal, as: UTF8.self)
            }
            rules += "\nexpression ::= " + literals.joined(separator: " | ")
        } else { rules += "\nexpression ::= nonempty" }
        if example { rules += "\nexample ::= nonempty" }
        else { rules += "\n" + #"example ::= "\"\"""# }
        return rules
    }
    static let rules = #"""
    root ::= ("{" ws "\"expression\"" ws ":" ws expression ws "," ws "\"meaning\"" ws ":" ws nonempty ws "," ws "\"question\"" ws ":" ws nonempty ws "," ws "\"example\"" ws ":" ws example ws "}" | "{" ws "\"status\"" ws ":" ws "\"unavailable\"" ws "}") ws
    nonempty ::= "\"" char+ "\""
    char ::= [^"\\\x00-\x1F] | "\\" (["\\/bfnrt] | "u" [0-9a-fA-F] [0-9a-fA-F] [0-9a-fA-F] [0-9a-fA-F])
    ws ::= [ \t\n\r]*
    """#
    static func result(_ text: String, quote: String, exampleRequired: Bool, target: String? = nil) throws -> [String: Any] {
        guard let bytes = text.data(using: .utf8), let draft = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any]
        else { throw RecallFailure(message: "The model returned an incomplete learning draft. Try again or edit your review manually.") }
        if draft.count == 1, draft["status"] as? String == "unavailable" { return draft }
        let limits = ["expression": 120, "meaning": 500, "question": 500, "example": 500]
        guard Set(draft.keys) == Set(limits.keys), limits.keys.allSatisfy({ draft[$0] is String })
        else { throw RecallFailure(message: "The model returned the wrong learning-draft fields. Try another model or write your review manually.") }
        for key in ["expression", "meaning", "question", "example"] {
            let value = draft[key] as! String
            guard value.utf16.count <= limits[key]!
            else { throw RecallFailure(message: "The model's \(key) was too long. Choose Brief answer or request a shorter response in Response settings.") }
            if key != "example", value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                throw RecallFailure(message: "The model omitted the \(key). Try another model or write your review manually.")
            }
        }
        let expression = draft["expression"] as! String
        guard expression == expression.trimmingCharacters(in: .whitespacesAndNewlines),
            (quote as NSString).range(of: expression, options: .literal).location != NSNotFound
        else { throw RecallFailure(message: "The model rewrote the expression instead of copying it from the highlight. Try another model or highlight just the expression.") }
        if let target = target, expression != target {
            throw RecallFailure(message: "The model selected a fragment instead of the chosen complete expression. Nothing was accepted.")
        }
        if exampleRequired, (draft["example"] as! String).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            throw RecallFailure(message: "The model omitted the requested example. Choose Brief answer or try another model.")
        }
        return draft
    }
}
