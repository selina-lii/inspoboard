//! A small reader of Wiktionary wikitext: the language sections, the definitions with their labels, the "see also"
//! links, the variation appendix, and the readings (pinyin, romaji, romanization) that point to another page.
//! It reads only what the name check needs; the rest of the markup is dropped.

/// A definition line (`# ...`), as plain text, with its labels (`{{lb|en|vulgar|slang}}` → vulgar, slang).
#[derive(Debug, Clone, PartialEq)]
pub struct Definition {
    pub text: String,
    pub labels: Vec<String>,
    /// A page that this definition points to: a reading ("Pinyin of 骂") or a "see" link. The meaning is there.
    pub target: Option<String>,
}

/// The language sections of a page: (language, text of the section).
pub fn sections(text: &str) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim_end();
        if let Some(name) = trimmed.strip_prefix("==").and_then(|rest| rest.strip_suffix("=="))
            && !name.starts_with('=')
            && !name.ends_with('=')
        {
            out.push((name.trim().to_string(), String::new()));
            continue;
        }
        if let Some((_, body)) = out.last_mut() {
            body.push_str(line);
            body.push('\n');
        }
    }
    out
}

/// The definitions of a section: the lines that start with `# ` (not quotes `#*` or examples `#:`).
pub fn definitions(section: &str) -> Vec<Definition> {
    section
        .lines()
        .filter_map(|line| line.strip_prefix('#'))
        .filter(|rest| !rest.starts_with([':', '*', '#']))
        .map(|rest| clean(rest.trim()))
        .map(|mut definition| {
            // A line of markup only (a template that this reader does not know): no text.
            if !definition.text.chars().any(char::is_alphanumeric) {
                definition.text.clear();
            }
            definition
        })
        .filter(|definition| !definition.text.is_empty() || definition.target.is_some())
        .collect()
}

/// True if the head line of the section puts the word in a category of swear words.
pub fn swear_category(section: &str) -> bool {
    let lower = section.to_lowercase();
    ["swear words", "vulgarities", "ethnic slurs", "profanity"].iter().any(|word| lower.contains(word))
}

/// The pages of `{{also|...}}` at the top of a page.
pub fn also_links(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    for template in templates(text) {
        if template.name == "also" {
            out.extend(template.args.iter().filter(|arg| !arg.contains('=')).cloned());
        }
    }
    out
}

/// The variations in an appendix "Variations of ...": the sections of diacritics and other scripts.
pub fn appendix_variants(text: &str) -> Vec<(String, bool)> {
    let mut out = Vec::new();
    for (name, body) in sections(text) {
        let other_script = name.to_lowercase().contains("script");
        if !(other_script || name.to_lowercase().contains("diacritic")) {
            continue;
        }
        for link in wiki_links(&body) {
            // Not the forms with punctuation (prefixes, suffixes, abbreviations).
            if link.chars().any(|c| matches!(c, '-' | '.' | '\'' | '·' | ' ' | ':' | '&' | '+' | 'ʼ')) {
                continue;
            }
            out.push((link, other_script));
        }
    }
    out
}

fn wiki_links(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = text;
    while let Some(start) = rest.find("[[") {
        let Some(end) = rest[start..].find("]]") else { break };
        let inner = &rest[start + 2..start + end];
        let target = inner.split('|').next().unwrap_or("").split('#').next().unwrap_or("").trim();
        if !target.is_empty() && !target.contains(':') {
            out.push(target.to_string());
        }
        rest = &rest[start + end + 2..];
    }
    out
}

#[derive(Debug)]
struct Template {
    name: String,
    args: Vec<String>,
}

/// The top-level templates of a text (nested ones stay in the arguments).
fn templates(text: &str) -> Vec<Template> {
    let mut out = Vec::new();
    let bytes = text.as_bytes();
    let mut at = 0;
    while at + 1 < bytes.len() {
        if bytes[at] == b'{' && bytes[at + 1] == b'{' {
            if let Some(end) = matching_end(text, at) {
                out.push(parse_template(&text[at + 2..end]));
                at = end + 2;
                continue;
            }
            break;
        }
        at += 1;
    }
    out
}

/// The index of the `}}` that closes the `{{` at `start`.
fn matching_end(text: &str, start: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    let mut depth = 0usize;
    let mut at = start;
    while at + 1 < bytes.len() {
        if bytes[at] == b'{' && bytes[at + 1] == b'{' {
            depth += 1;
            at += 2;
        } else if bytes[at] == b'}' && bytes[at + 1] == b'}' {
            depth -= 1;
            if depth == 0 {
                return Some(at);
            }
            at += 2;
        } else {
            at += 1;
        }
    }
    None
}

/// Splits `name|a|b` at the top-level bars (not the bars of nested templates or links).
fn parse_template(inner: &str) -> Template {
    let mut parts = Vec::new();
    let mut depth = 0i32;
    let mut current = String::new();
    let chars: Vec<char> = inner.chars().collect();
    let mut index = 0;
    while index < chars.len() {
        let c = chars[index];
        let next = chars.get(index + 1).copied();
        if (c == '{' && next == Some('{')) || (c == '[' && next == Some('[')) {
            depth += 1;
            current.push(c);
            current.push(c);
            index += 2;
            continue;
        }
        if (c == '}' && next == Some('}')) || (c == ']' && next == Some(']')) {
            depth -= 1;
            current.push(c);
            current.push(c);
            index += 2;
            continue;
        }
        if c == '|' && depth == 0 {
            parts.push(std::mem::take(&mut current));
        } else {
            current.push(c);
        }
        index += 1;
    }
    parts.push(current);
    let name = parts.remove(0).trim().to_string();
    Template { name, args: parts.into_iter().map(|part| part.trim().to_string()).collect() }
}

/// The positional arguments (not `key=value`).
fn positional(args: &[String]) -> Vec<&str> {
    args.iter().filter(|arg| !arg.contains('=') || arg.starts_with("[[") || arg.starts_with("{{")).map(String::as_str).collect()
}

/// Labels that only say how strong or where, not what.
const LABEL_FILLER: [&str; 12] = ["_", "and", "or", "chiefly", "mainly", "mildly", "very", "now", "often", "sometimes", "especially", "usually"];

/// A language code: lower-case letters, maybe with `-` (en, cmn, zh-min-nan, ja).
fn is_code(arg: &str) -> bool {
    !arg.is_empty() && arg.len() <= 12 && arg.chars().all(|c| c.is_ascii_lowercase() || c == '-') && arg.chars().next().is_some_and(|c| c.is_ascii_lowercase())
}

/// A definition line as plain text, with its labels and the page that it points to.
pub fn clean(line: &str) -> Definition {
    let mut labels = Vec::new();
    let mut target = None;
    let mut text = String::new();
    let mut rest = line;
    while let Some(start) = rest.find("{{") {
        text.push_str(&rest[..start]);
        let absolute = line.len() - rest.len() + start;
        let Some(end) = matching_end(line, absolute) else {
            rest = "";
            break;
        };
        let template = parse_template(&line[absolute + 2..end]);
        text.push_str(&render(&template, &mut labels, &mut target));
        rest = &line[end + 2..];
    }
    text.push_str(rest);
    Definition { text: plain(&text), labels, target }
}

/// The text of one template in a definition.
fn render(template: &Template, labels: &mut Vec<String>, target: &mut Option<String>) -> String {
    let name = template.name.as_str();
    let args = positional(&template.args);
    match name {
        "lb" | "lbl" | "tlb" | "label" | "term-label" => {
            for label in args.iter().skip(1) {
                let label = label.trim().to_lowercase();
                if !label.is_empty() && !LABEL_FILLER.contains(&label.as_str()) {
                    labels.push(label);
                }
            }
            String::new()
        }
        "l" | "m" | "l-self" | "ll" | "mention" | "link" => args.get(1).map(|word| plain_word(word)).unwrap_or_default(),
        "gloss" | "gl" | "q" | "qualifier" | "i" | "qual" | "q-lite" => format!("({})", args.join(", ")),
        "cap" | "non-gloss" | "n-g" | "ng" | "non-gloss definition" | "w" => args.last().map(|word| plain_word(word)).unwrap_or_default(),
        "zh-see" | "ja-see" | "ko-see" | "zh-alt-form" => {
            let word = args.first().map(|word| plain_word(word)).unwrap_or_default();
            if !word.is_empty() {
                *target = Some(word.clone());
            }
            format!("See {word}")
        }
        "given name" => {
            let gender = args.get(1).copied().filter(|gender| !gender.is_empty()).map(|gender| format!("{gender} ")).unwrap_or_default();
            format!("A {gender}given name")
        }
        "surname" => "A surname".to_string(),
        "place" => format!("A place{}", args.get(1).map(|kind| format!(" ({})", kind.replace('/', " "))).unwrap_or_default()),
        "alt form" | "alt sp" | "alt spelling" | "altform" => format!("Alternative form of {}", args.get(1).map(|word| plain_word(word)).unwrap_or_default()),
        "syn of" | "sylabbr of" | "abbr of" | "init of" | "clip of" | "short for" | "ellipsis of" | "contraction of" => {
            let full = match name {
                "syn of" => "Synonym of",
                "sylabbr of" => "Syllabic abbreviation of",
                "abbr of" => "Abbreviation of",
                "init of" => "Initialism of",
                "clip of" => "Clipping of",
                "short for" => "Short for",
                "ellipsis of" => "Ellipsis of",
                _ => "Contraction of",
            };
            format!("{full} {}", args.get(1).map(|word| plain_word(word)).unwrap_or_default())
        }
        _ if name.ends_with(" of") => {
            // "plural of|en|word", "cmn-pinyin of|骂", "ja-romanization of|ばか", "romanization of|jv|ꦧꦏ".
            let has_code = args.len() > 1 && is_code(args[0]);
            let word = args.get(usize::from(has_code)).map(|word| plain_word(word)).unwrap_or_default();
            let reading = ["pinyin", "romanization", "romaji", "rōmaji", "jyutping", "revised romanization"].iter().any(|kind| name.contains(kind));
            if reading && !word.is_empty() {
                *target = Some(word.clone());
            }
            let label = name.trim_start_matches(|c: char| c != '-' && name.contains('-')).trim_start_matches('-');
            let mut words: Vec<char> = label.chars().collect();
            if let Some(first) = words.first_mut() {
                *first = first.to_ascii_uppercase();
            }
            format!("{} {word}", words.into_iter().collect::<String>())
        }
        _ => String::new(),
    }
}

/// A word argument: links and markup out.
fn plain_word(word: &str) -> String {
    plain(word)
}

/// Markup out: links (`[[a|b]]` → b), bold and italic quotes, HTML tags and references, extra spaces.
fn plain(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    // References and comments first.
    let mut without_refs = String::new();
    while let Some(start) = rest.find("<ref") {
        without_refs.push_str(&rest[..start]);
        let after = &rest[start..];
        let end = after.find("</ref>").map(|end| end + 6).or_else(|| after.find("/>").map(|end| end + 2)).unwrap_or(after.len());
        rest = &after[end..];
    }
    without_refs.push_str(rest);
    let mut rest = without_refs.as_str();
    while let Some(start) = rest.find("[[") {
        out.push_str(&rest[..start]);
        let Some(end) = rest[start..].find("]]") else {
            rest = &rest[start + 2..];
            continue;
        };
        let inner = &rest[start + 2..start + end];
        if !(inner.starts_with("File:") || inner.starts_with("Image:") || inner.starts_with("Category:")) {
            out.push_str(inner.rsplit('|').next().unwrap_or(""));
        }
        rest = &rest[start + end + 2..];
    }
    out.push_str(rest);
    // HTML tags.
    let mut text = String::new();
    let mut in_tag = false;
    for c in out.replace("'''", "").replace("''", "").chars() {
        match c {
            '<' => in_tag = true,
            '>' if in_tag => in_tag = false,
            _ if !in_tag => text.push(c),
            _ => {}
        }
    }
    let joined = text.split_whitespace().collect::<Vec<_>>().join(" ");
    joined.trim_matches(|c: char| c == ';' || c == ',' || c.is_whitespace()).replace(" .", ".").replace("( ", "(").replace("()", "").trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_sections_and_definitions() {
        let page = "{{also|merdé|Merde}}\n==English==\n===Noun===\n# {{lb|en|mildly|vulgar|mainly|humorous}} {{cap|shit}}.\n#* {{quote-journal|en|text=x}}\n==French==\n===Noun===\n{{head|fr|noun|cat2=swear words}}\n# [[shit]] {{gloss|excrement}}\n#: example\n";
        let found = sections(page);
        assert_eq!(found.iter().map(|(name, _)| name.as_str()).collect::<Vec<_>>(), ["English", "French"]);
        let english = definitions(&found[0].1);
        assert_eq!(english.len(), 1);
        assert_eq!(english[0].text, "shit.");
        assert_eq!(english[0].labels, ["vulgar", "humorous"]);
        assert_eq!(definitions(&found[1].1)[0].text, "shit (excrement)");
        assert!(swear_category(&found[1].1));
        assert_eq!(also_links(page), ["merdé", "Merde"]);
    }

    #[test]
    fn readings_point_to_pages() {
        let pinyin = clean("{{cmn-pinyin of|骂}}");
        assert_eq!(pinyin.target.as_deref(), Some("骂"));
        let romaji = clean("{{ja-romanization of|ばか}}");
        assert_eq!(romaji.target.as_deref(), Some("ばか"));
        let javanese = clean("{{romanization of|jv|ꦧꦏ}}");
        assert_eq!(javanese.target.as_deref(), Some("ꦧꦏ"));
        let see = clean("{{zh-see|馬}}");
        assert_eq!(see.target.as_deref(), Some("馬"));
        let plural = clean("{{plural of|en|cat}}");
        assert_eq!(plural.text, "Plural of cat");
        assert_eq!(plural.target, None);
        assert_eq!(clean("{{given name|en|female}}").text, "A female given name");
        assert_eq!(clean("{{syn of|fi|maha}}").text, "Synonym of maha");
        assert!(definitions("# {{unknown|x}}.\n").is_empty());
    }

    #[test]
    fn reads_the_variations_appendix() {
        let appendix = "intro\n==Capitalization and punctuation==\n*[[Ma]]\n==Diacritics and ligatures==\n*[[mā]], [[Mā]]\n*[[mâ-]]\n==Other scripts==\n; Hangul\n* [[마]]\n";
        assert_eq!(appendix_variants(appendix), [("mā".to_string(), false), ("Mā".to_string(), false), ("마".to_string(), true)]);
    }

    #[test]
    fn plain_text() {
        assert_eq!(plain("[[horse]] {{x}}; '''big''' <ref>a</ref>[[File:x.jpg|thumb]] ok"), "horse {{x}}; big ok");
    }
}
