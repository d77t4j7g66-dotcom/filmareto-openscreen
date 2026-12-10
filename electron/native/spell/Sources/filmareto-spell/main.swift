import AppKit
import Foundation

// Asks the macOS Greek dictionary which of the words it is given are not words.
// stdin: a JSON array of strings. stdout: a JSON object, one key for each word the dictionary
// rejects (the string exactly as it came in), holding up to four spellings it suggests instead.
// A word the dictionary knows is left out, so «{}» means every word was fine.
// Suggestions are the slow part (about 3 ms a word), so past a time budget a word is still listed
// as wrong, with no suggestions: the caller's own time limit must never lose the whole answer.
// Exit 0 when it answered, 2 when stdin was not a JSON array of strings.

let language = "el"
let maxGuesses = 4
let guessBudgetSeconds = 5.0
let started = Date()

guard let input = try? FileHandle.standardInput.readToEnd(),
      let parsed = try? JSONSerialization.jsonObject(with: input),
      let words = parsed as? [String]
else {
    FileHandle.standardError.write(Data("expected a JSON array of strings on stdin\n".utf8))
    exit(2)
}

let checker = NSSpellChecker.shared
checker.automaticallyIdentifiesLanguages = false

var misspelled: [String: [String]] = [:]
for word in words where misspelled[word] == nil {
    let range = checker.checkSpelling(
        of: word, startingAt: 0, language: language, wrap: false,
        inSpellDocumentWithTag: 0, wordCount: nil)
    guard range.location != NSNotFound else { continue }
    if Date().timeIntervalSince(started) > guessBudgetSeconds {
        misspelled[word] = []
        continue
    }
    let guesses = checker.guesses(
        forWordRange: range, in: word, language: language, inSpellDocumentWithTag: 0) ?? []
    misspelled[word] = Array(guesses.prefix(maxGuesses))
}

guard let output = try? JSONSerialization.data(withJSONObject: misspelled, options: [.sortedKeys]) else {
    exit(1)
}
FileHandle.standardOutput.write(output)
FileHandle.standardOutput.write(Data("\n".utf8))
