import Foundation

struct RecallFailure: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

// Evaluation only: use the production request builders without changing the host.
@main struct LearningEvaluationPlan {
    static func main() throws {
        let data = FileHandle.standardInput.readDataToEndOfFile()
        let input = try JSONSerialization.jsonObject(with: data) as! [String: Any]
        let message = input["message"] as! [String: Any]
        let task = input["task"] as! [String: Any]
        let discovery = message["taskVersion"] as? Int == 3
        let request = discovery ? nil : try ExpressionRequest.prepare(message, task: task)
        let found = discovery ? try DiscoveryRequest.prepare(message, task: task) : nil
        let prompt =
            "<|im_start|>system\n\(found?.system ?? request!.system)<|im_end|>\n<|im_start|>user\n\(found?.content ?? request!.content)<|im_end|>\n<|im_start|>assistant\n"
            + ((input["template"] as? String) == "qwen3" ? "<think>\n\n</think>\n\n" : "")
        let result: [String: Any] = [
            "prompt": prompt, "grammar": found?.grammar ?? request!.grammar,
            "tokens": discovery ? "256" : request!.tokens,
            "temperature": request?.temperature ?? "0",
        ]
        try FileHandle.standardOutput.write(
            contentsOf: JSONSerialization.data(withJSONObject: result))
    }
}
