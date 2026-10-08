import Foundation

struct DiscoveryRequest {
    let system: String, content: String, grammar: String
    static func prepare(_ message: [String: Any], task: [String: Any]) throws -> DiscoveryRequest {
        guard let config = task["discovery"] as? [String: Any], config["version"] as? Int == 1,
            let system = config["system"] as? String,
            let instruction = config["instruction"] as? String
        else {
            throw RecallFailure(
                message:
                    "Update Glint for Mac and repair a model to enable language discovery. Weights need no new download."
            )
        }
        guard let quote = message["quote"] as? String,
            !quote.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
            quote.utf16.count <= 1200,
            let context = message["context"] as? [String: String],
            Set(context.keys) == ["before", "after"],
            let before = context["before"], let after = context["after"], before.utf16.count <= 300,
            after.utf16.count <= 300
        else { throw RecallFailure(message: "Invalid language-discovery source.") }
        let escape: (String) -> String = { $0.replacingOccurrences(of: "<|", with: "< | ") }
        let content = """
            \(instruction)
            SAVED HIGHLIGHT: \(escape(quote))
            BEFORE (context only): \(escape(before))
            AFTER (context only): \(escape(after))
            Return JSON with exactly one key, chunks, containing zero to six distinct English chunks copied exactly from SAVED HIGHLIGHT. Do not copy chunks from the instructions or context. Do not provide meanings, examples, categories or regional/frequency claims. If nothing is useful, return {"chunks":[]}.
            """
        var grammar = #"""
            root ::= "{" ws "\"chunks\"" ws ":" ws "[" ws (chunk (ws "," ws chunk)? (ws "," ws chunk)? (ws "," ws chunk)? (ws "," ws chunk)? (ws "," ws chunk)?)? ws "]" ws "}" ws
            char ::= [^"\\\x00-\x1F] | "\\" (["\\/bfnrt] | "u" [0-9a-fA-F] [0-9a-fA-F] [0-9a-fA-F] [0-9a-fA-F])
            ws ::= [ \t\n\r]*
            """#
        if let choices = try ExpressionRequest.sourceExpressions(quote) {
            let literals = try choices.map { value -> String in
                let json = try JSONSerialization.data(
                    withJSONObject: value, options: [.fragmentsAllowed, .withoutEscapingSlashes])
                let literal = try JSONSerialization.data(
                    withJSONObject: String(decoding: json, as: UTF8.self),
                    options: [.fragmentsAllowed, .withoutEscapingSlashes])
                return String(decoding: literal, as: UTF8.self)
            }
            grammar += "\nchunk ::= " + literals.joined(separator: " | ")
        } else {
            grammar += "\n" + #"chunk ::= "\"" char+ "\"""#
        }
        return DiscoveryRequest(system: system, content: content, grammar: grammar)
    }
    static func result(_ text: String, quote: String) throws -> [String: Any] {
        guard let data = text.data(using: .utf8),
            let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
            Set(value.keys) == ["chunks"], let chunks = value["chunks"] as? [String],
            chunks.count <= 6, Set(chunks).count == chunks.count
        else {
            throw RecallFailure(
                message: "The model returned an invalid discovery list. Nothing was added.")
        }
        let source = quote as NSString
        let word = try NSRegularExpression(pattern: #"\p{Latin}+(?:[’'-]\p{Latin}+)*"#)
        let readable = try NSRegularExpression(pattern: #"\p{Latin}{2}"#)
        let invalid = try NSRegularExpression(pattern: #"[^\p{Latin}\p{M}\p{N} \t’'.,!?()\-]"#)
        let edge = try NSRegularExpression(pattern: #"[\p{L}\p{N}’'-]"#)
        let stopwords = Set(
            "a an the to of in on at for and or but if is are was were be been being it this that these those i you he she we they my your his her our their"
                .split(separator: " ").map(String.init))
        for expression in chunks {
            let part = expression as NSString
            let range = NSRange(location: 0, length: part.length)
            guard part.length >= 2, part.length <= 120,
                expression == expression.trimmingCharacters(in: .whitespacesAndNewlines),
                invalid.firstMatch(in: expression, range: range) == nil,
                readable.firstMatch(in: expression, range: range) != nil,
                !stopwords.contains(expression.lowercased()),
                (1...8).contains(word.numberOfMatches(in: expression, range: range))
            else {
                throw RecallFailure(
                    message:
                        "The model returned a fragment or invalid English chunk. Try discovery again."
                )
            }
            var offset = 0
            var found = false
            while offset < source.length {
                let occurrence = source.range(
                    of: expression, options: .literal,
                    range: NSRange(location: offset, length: source.length - offset))
                if occurrence.location == NSNotFound { break }
                let end = NSMaxRange(occurrence)
                let test: (String) -> Bool = {
                    edge.firstMatch(
                        in: $0, range: NSRange(location: 0, length: ($0 as NSString).length)) != nil
                }
                if !(test(part.substring(to: 1)) && occurrence.location > 0
                    && test(
                        source.substring(
                            with: NSRange(location: occurrence.location - 1, length: 1))))
                    && !(test(part.substring(from: part.length - 1)) && end < source.length
                        && test(source.substring(with: NSRange(location: end, length: 1))))
                {
                    found = true
                    break
                }
                offset = occurrence.location + 1
            }
            guard found else {
                throw RecallFailure(
                    message:
                        "A discovery was not copied as whole words from the saved highlight. Nothing was added."
                )
            }
        }
        return ["chunks": chunks]
    }
}
