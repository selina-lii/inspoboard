//! The texts for the models.
//! - Search (EmbeddingGemma): a passage and a question get different prefixes, as the model was trained.
//! - Answers: one user message with the rules, the numbered passages, and the question.

/// A passage that the app sends: its number in the answer, its title, its text, and if it is from the document that
/// is open now in the app.
pub struct Passage {
    pub n: u64,
    pub title: String,
    pub text: String,
    pub open: bool,
}

/// The text that the search model reads. `query`: a question; else a passage with its title.
pub fn embed_text(text: &str, title: Option<&str>, query: bool) -> String {
    if query {
        format!(r"task: search result | query: {text}")
    } else {
        let title = title.map(str::trim).filter(|title| !title.is_empty()).unwrap_or("none");
        format!(r"title: {title} | text: {text}")
    }
}

/// The message for the answer model. `language`: "auto" (the language of the question), or a language name.
pub fn answer_message(question: &str, passages: &[Passage], language: &str) -> String {
    let language = if language == "auto" { "the language of the question".to_string() } else { language.to_string() };
    let mut message = String::from(
        "You are a helpful assistant in the user's note app. You can read passages from the user's own notes, saved web pages, and PDFs.\n\
         Rules:\n\
         - Passages marked (open now) come from the document that the user has open now. \"This PDF\", \"this page\", or \"the open document\" means that document.\n\
         - For facts about the user's texts, use only the numbered passages below. Do not make up facts about them.\n\
         - After each statement that comes from a passage, give its number in square brackets, like [2] or [1][3].\n\
         - If the user only chats or tests you, reply naturally in one or two sentences. If a document is open now, say which one you can see.\n\
         - If the passages do not have the answer, say what they do contain that is nearest, or say briefly that your notes do not cover it. Never reply with only \"No answer\".\n\
         - Be short and clear. Use a list when it helps.\n",
    );
    // Raw strings: model text, not UI text (the i18n check skips them).
    message.push_str(&format!(r"- Answer in {language}."));
    message.push_str("\n\n");
    message.push_str(r"Passages:");
    message.push('\n');
    for passage in passages {
        let title = passage.title.trim();
        let open = if passage.open { r" (open now)" } else { "" };
        message.push_str(&format!("\n[{}] {}{open}\n{}\n", passage.n, if title.is_empty() { "(untitled)" } else { title }, passage.text.trim()));
    }
    message.push('\n');
    message.push_str(&format!(r"Question: {}", question.trim()));
    message
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn search_texts_have_the_trained_prefixes() {
        assert_eq!(embed_text("what is attention", None, true), "task: search result | query: what is attention");
        assert_eq!(embed_text("Body.", Some(" "), false), "title: none | text: Body.");
        assert_eq!(embed_text("Body.", Some("Paper"), false), "title: Paper | text: Body.");
    }

    #[test]
    fn the_answer_message_numbers_the_passages() {
        let passages = [Passage { n: 1, title: "A".into(), text: "One.".into(), open: true }, Passage { n: 2, title: String::new(), text: "Two.".into(), open: false }];
        let message = answer_message("Why?", &passages, "auto");
        assert!(message.contains("[1] A (open now)\nOne."));
        assert!(message.contains("[2] (untitled)\nTwo."));
        assert!(message.contains("the language of the question"));
        assert!(message.ends_with("Question: Why?"));
    }
}
