//! The name check plugin (lab): what a word or name means, or sounds like, in the languages of the world.
//! See docs/PLUGIN-PROTOCOL-2.md appendix A, and README.md.
//!
//! - Free sources only: Wiktionary (en.wiktionary.org: all languages) and Urban Dictionary (English slang).
//! - Only the typed word goes online, through the host (the plugin runs in a sandbox without network).
//! - The steps: the exact word; its forms with accents and tones and in other scripts (the "see also" links and the
//!   variations appendix of Wiktionary); the readings (pinyin, romaji) and what they mean; words spelled almost the
//!   same; the slang. Each step sends partial results.

mod speakers;
mod wikitext;

use std::collections::{BTreeMap, HashSet};

use inspoboard_plugin::{Context, FetchRequest, Value, json};
use wikitext::Definition;

const WIKTIONARY: &str = "https://en.wiktionary.org/w/api.php";
const URBAN: &str = "https://api.urbandictionary.com/v0/define";
/// The most pages in one Wiktionary request (the API limit).
const BATCH: usize = 50;
const MAX_WORD: usize = 200;
const MAX_RESULTS: usize = 60;
/// Wikimedia asks each client to name itself (the API user agent policy). No personal data.
const CLIENT: &str = "Inspoboard-name-check/0.1 (https://github.com/selina-lii/inspoboard)";

fn main() {
    inspoboard_plugin::run(handle);
}

fn handle(context: &Context, method: &str, params: &Value) -> Result<Value, String> {
    match method {
        "info" => Ok(info()),
        "tool" => check(context, params),
        _ => Err(format!("Unknown method \"{method}\".")),
    }
}

fn info() -> Value {
    json!({
        "title": "Name check",
        "description": "What a word or name means, or sounds like, in the languages of the world.",
        "tools": [{
            "id": "check",
            "title": "Check a name",
            "inputs": [
                { "key": "word", "kind": "text", "label": "Word or name", "placeholder": "Type a word in Latin letters", "maxLength": MAX_WORD, "required": true },
                { "key": "depth", "kind": "choice", "label": "Search", "default": "smart", "choices": [
                    { "value": "exact", "label": "Exact, with accents, tones, and readings" },
                    { "value": "smart", "label": "Also near spellings and slang" },
                ] },
            ],
            "output": "results",
            "places": ["panel", "site"],
        }],
    })
}

/// How a page matches the typed word.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    /// The same letters (any capitals).
    Exact,
    /// The same letters with accents or tones.
    Variant,
    /// The word written in another script (Cyrillic ма, Hangul 마, …).
    OtherScript,
    /// One letter different.
    Near,
}

impl Kind {
    fn strength(self) -> f64 {
        match self {
            Kind::Exact => 1.0,
            Kind::Variant => 0.7,
            Kind::OtherScript => 0.6,
            Kind::Near => 0.35,
        }
    }

    fn label(self) -> &'static str {
        match self {
            Kind::Exact => "exact",
            Kind::Variant => "accent or tone",
            Kind::OtherScript => "other script",
            Kind::Near => "near spelling",
        }
    }
}

/// One language section of one page.
#[derive(Debug, Clone)]
struct Hit {
    title: String,
    language: String,
    kind: Kind,
    definitions: Vec<Definition>,
    swear: bool,
}

/// A page of Wiktionary: its title and its wikitext.
type Pages = BTreeMap<String, String>;

fn check(context: &Context, params: &Value) -> Result<Value, String> {
    let word = inspoboard_plugin::input_text(params, "word")?.trim().to_string();
    if word.is_empty() {
        return Err("Type a word.".to_string());
    }
    if word.chars().count() > MAX_WORD {
        return Err(format!("At most {MAX_WORD} characters."));
    }
    let smart = params.get("inputs").and_then(|inputs| inputs.get("depth")).and_then(Value::as_str) != Some("exact");
    let key = fold(&word);
    let mut hits: Vec<Hit> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut slang: Vec<Value> = Vec::new();

    // 1. The exact word (as typed, lower case, and with a capital).
    let mut first = vec![word.clone(), word.to_lowercase(), capitalized(&word.to_lowercase())];
    dedupe(&mut first);
    context.progress(json!({ "label": "Looking up the word…" }));
    let pages = fetch_pages(context, &first)?;
    let mut variants: Vec<(String, Kind)> = Vec::new();
    let mut appendices = Vec::new();
    for (title, text) in &pages {
        seen.insert(title.clone());
        hits.extend(hits_of(title, text, Kind::Exact));
        for link in wikitext::also_links(text) {
            if link.starts_with("Appendix:") {
                appendices.push(link);
            } else {
                variants.push((link.clone(), kind_of(&link, &key)));
            }
        }
    }
    if appendices.is_empty() {
        appendices.push(format!("Appendix:Variations of \"{}\"", word.to_lowercase()));
    }
    stop_if_cancelled(context)?;

    // 2. The forms with accents and tones, and in other scripts.
    context.progress(json!({ "label": "Looking up accents, tones, and other scripts…", "partial": output(&word, &hits, &slang) }));
    for (title, text) in fetch_pages(context, &appendices)? {
        seen.insert(title);
        for (link, other_script) in wikitext::appendix_variants(&text) {
            variants.push((link.clone(), if other_script { Kind::OtherScript } else { kind_of(&link, &key) }));
        }
    }
    let mut variant_titles: Vec<String> = variants.iter().map(|(title, _)| title.clone()).filter(|title| !seen.contains(title)).collect();
    dedupe(&mut variant_titles);
    variant_titles.truncate(BATCH * 2);
    for (title, text) in fetch_pages(context, &variant_titles)? {
        seen.insert(title.clone());
        let kind = variants.iter().find(|(name, _)| *name == title).map_or(Kind::Variant, |(_, kind)| *kind);
        hits.extend(hits_of(&title, &text, kind));
    }
    stop_if_cancelled(context)?;

    // 3. The readings: what the pinyin or romaji points to (two steps: 骂 → its Chinese entry, or 马 → 馬).
    context.progress(json!({ "label": "Reading the meanings of the readings…", "partial": output(&word, &hits, &slang) }));
    let mut resolved: Pages = Pages::new();
    for _ in 0..2 {
        let mut targets: Vec<String> = hits
            .iter()
            .flat_map(|hit| hit.definitions.iter().filter_map(|definition| definition.target.clone()).take(8))
            .chain(resolved.values().flat_map(|text| wikitext::sections(text).into_iter().flat_map(|(_, body)| wikitext::definitions(&body).into_iter().filter_map(|definition| definition.target))))
            .filter(|target| !resolved.contains_key(target))
            .collect();
        dedupe(&mut targets);
        targets.truncate(BATCH * 2);
        if targets.is_empty() {
            break;
        }
        resolved.extend(fetch_pages(context, &targets)?);
        stop_if_cancelled(context)?;
    }
    for hit in &mut hits {
        resolve(hit, &resolved);
    }

    if smart {
        // 4. Words spelled almost the same (one letter different).
        context.progress(json!({ "label": "Looking for near spellings…", "partial": output(&word, &hits, &slang) }));
        let mut near: Vec<String> = search(context, &word)?.into_iter().filter(|title| !seen.contains(title) && distance(&fold(title), &key) == 1 && title.chars().count() >= 3).collect();
        dedupe(&mut near);
        near.truncate(25);
        for (title, text) in fetch_pages(context, &near)? {
            hits.extend(hits_of(&title, &text, Kind::Near));
        }
        stop_if_cancelled(context)?;

        // 5. English slang (Urban Dictionary).
        context.progress(json!({ "label": "Looking up slang…", "partial": output(&word, &hits, &slang) }));
        slang = urban(context, &word).unwrap_or_default();
    }
    Ok(output(&word, &hits, &slang))
}

fn stop_if_cancelled(context: &Context) -> Result<(), String> {
    if context.cancelled() { Err("Canceled.".to_string()) } else { Ok(()) }
}

/// The hits of one page: one for each living language section with definitions.
fn hits_of(title: &str, text: &str, kind: Kind) -> Vec<Hit> {
    wikitext::sections(text)
        .into_iter()
        .filter(|(language, _)| !skipped_language(language))
        .filter_map(|(language, body)| {
            let definitions = wikitext::definitions(&body);
            (!definitions.is_empty()).then(|| Hit { title: title.to_string(), swear: wikitext::swear_category(&body), language, kind, definitions })
        })
        .collect()
}

/// Dead and old languages, and the symbols section: not what people hear today.
fn skipped_language(language: &str) -> bool {
    language == "Translingual" || ["Old ", "Middle ", "Proto-", "Ancient ", "Classical "].iter().any(|prefix| language.starts_with(prefix)) || language.starts_with("Medieval")
}

/// The language of the page that a reading points to: pinyin of Mandarin → the Chinese entry.
fn target_language(language: &str) -> &str {
    match language {
        "Mandarin" | "Cantonese" | "Hokkien" | "Min Nan" | "Hakka" | "Wu" | "Teochew" => "Chinese",
        other => other,
    }
}

/// Adds the meanings of the readings of a hit (for example "骂: to scold") as definitions.
fn resolve(hit: &mut Hit, pages: &Pages) {
    let language = target_language(&hit.language).to_string();
    let mut added = Vec::new();
    for definition in hit.definitions.iter().filter(|definition| definition.target.is_some()).take(8) {
        let target = definition.target.as_deref().unwrap_or("");
        let Some(meanings) = meanings_of(target, &language, pages, 0) else { continue };
        // Rare, obsolete, and archaic meanings say little about how the word sounds today.
        let current: Vec<&Definition> = meanings
            .iter()
            .filter(|meaning| !meaning.text.is_empty() && meaning.target.is_none())
            .filter(|meaning| !meaning.labels.iter().any(|label| matches!(label.as_str(), "obsolete" | "rare" | "archaic" | "historical")))
            .take(3)
            .collect();
        if current.is_empty() {
            continue;
        }
        let text = current.iter().map(|meaning| meaning.text.as_str()).collect::<Vec<_>>().join("; ");
        let labels: Vec<String> = current.iter().flat_map(|meaning| meaning.labels.clone()).collect();
        added.push(Definition { text: format!("{target}: {text}"), labels, target: None });
    }
    if !added.is_empty() {
        hit.definitions.retain(|definition| definition.target.is_none());
        hit.definitions.splice(0..0, added.into_iter().take(6));
    }
}

/// The definitions of a page in a language; a "see" definition goes one page further.
fn meanings_of(title: &str, language: &str, pages: &Pages, depth: usize) -> Option<Vec<Definition>> {
    let text = pages.get(title)?;
    let (_, body) = wikitext::sections(text).into_iter().find(|(name, _)| name == language)?;
    let definitions = wikitext::definitions(&body);
    if depth == 0
        && let Some(next) = definitions.iter().find_map(|definition| definition.target.clone())
        && definitions.iter().all(|definition| definition.target.is_some())
    {
        return meanings_of(&next, language, pages, 1);
    }
    Some(definitions)
}

/// Labels of meanings that can offend.
const ALARM_LABELS: [&str; 16] = ["vulgar", "offensive", "derogatory", "slur", "ethnic slur", "obscene", "pejorative", "taboo", "sexual", "profanity", "swear word", "vulgar slang", "insult", "offensive slang", "disparaging", "sexual slang"];

fn alarm_of(hit: &Hit) -> bool {
    hit.swear || hit.definitions.iter().take(6).any(|definition| definition.labels.iter().any(|label| ALARM_LABELS.contains(&label.as_str())))
}

/// Words that sound like a bad omen (no dictionary says so plainly).
const OMENS: [(&str, &str, &str); 6] = [
    ("si", "Mandarin", "Sounds like 死 sǐ (death). 四 sì (four) is an unlucky number for the same reason."),
    ("sei", "Cantonese", "Sounds like 死 sei2 (death). 四 sei3 (four) is an unlucky number."),
    ("shi", "Japanese", "し sounds like 死 (death). 四 (four) is read shi: an unlucky number."),
    ("sa", "Korean", "사 is both 四 (four) and 死 (death): an unlucky number."),
    ("ku", "Japanese", "く: 九 (nine) is read like 苦 (suffering): an unlucky number."),
    ("sang", "Mandarin", "Sounds like 丧 sàng (funeral, mourning)."),
];

fn score(strength: f64, language: &str, alarm: bool) -> f64 {
    (strength * (0.4 + 0.6 * speakers::reach(language)) * if alarm { 1.5 } else { 1.0 }).min(1.0)
}

/// The tool output: the summary and the results, rude and unlucky meanings first, then by score.
fn output(word: &str, hits: &[Hit], slang: &[Value]) -> Value {
    struct Row {
        score: f64,
        alarm: bool,
        omen: bool,
        language: String,
        value: Value,
    }
    let mut rows: Vec<Row> = Vec::new();
    let mut seen = HashSet::new();
    for hit in hits {
        if !seen.insert((hit.title.clone(), hit.language.clone())) {
            continue;
        }
        let shown: Vec<&Definition> = hit.definitions.iter().filter(|definition| !definition.text.is_empty()).take(4).collect();
        if shown.is_empty() {
            continue;
        }
        let alarm = alarm_of(hit);
        let value = score(hit.kind.strength(), &hit.language, alarm);
        let mut tags = vec![hit.language.clone(), hit.kind.label().to_string()];
        let mut labels: Vec<String> = hit.definitions.iter().flat_map(|definition| definition.labels.clone()).collect();
        dedupe(&mut labels);
        tags.extend(labels.into_iter().take(4));
        let body = shown.iter().enumerate().map(|(at, definition)| format!("{}. {}", at + 1, definition.text)).collect::<Vec<_>>().join("\n");
        rows.push(Row {
            score: value,
            alarm,
            omen: false,
            language: hit.language.clone(),
            value: json!({
                "title": hit.title,
                "subtitle": format!("{} · {}", hit.language, hit.kind.label()),
                "body": body,
                "score": value,
                "tags": tags,
                "badges": if alarm { json!([{ "text": "Can offend", "tone": "warning" }]) } else { json!([]) },
                "link": format!("https://en.wiktionary.org/wiki/{}#{}", encode(&hit.title), encode(&hit.language.replace(' ', "_"))),
            }),
        });
    }
    let key = fold(word);
    for (omen, language, meaning) in OMENS {
        if key == omen {
            let value = score(0.8, language, true);
            rows.push(Row { score: value, alarm: false, omen: true, language: language.to_string(), value: json!({ "title": word, "subtitle": format!("{language} · sound"), "body": meaning, "score": value, "tags": [language, "bad luck"], "badges": [{ "text": "Bad luck", "tone": "warning" }] }) });
        }
    }
    for entry in slang {
        let thumbs = entry.get("thumbs_up").and_then(Value::as_f64).unwrap_or(0.0);
        let definition = entry.get("definition").and_then(Value::as_str).unwrap_or("").replace(['[', ']'], "");
        let alarm = rude_text(&definition);
        let strength = 0.45 + 0.35 * ((thumbs + 1.0).log10() / 4.0).min(1.0);
        let value = score(strength, "English", alarm);
        let link = entry.get("permalink").and_then(Value::as_str).filter(|link| link.starts_with("https://")).map(str::to_string);
        rows.push(Row {
            score: value,
            alarm,
            omen: false,
            language: "English".to_string(),
            value: json!({
                "title": entry.get("word").and_then(Value::as_str).unwrap_or(word),
                "subtitle": format!("English slang · Urban Dictionary · {thumbs} votes"),
                "body": definition.chars().take(400).collect::<String>(),
                "score": value,
                "tags": ["English", "slang"],
                "badges": if alarm { json!([{ "text": "Can offend", "tone": "warning" }]) } else { json!([]) },
                "link": link,
            }),
        });
    }
    rows.sort_by(|a, b| (b.alarm || b.omen).cmp(&(a.alarm || a.omen)).then(b.score.total_cmp(&a.score)));
    // Near spellings matter when they can offend; of the others, only a few.
    let mut plain_near = 0;
    rows.retain(|row| {
        let near = row.value["subtitle"].as_str().is_some_and(|subtitle| subtitle.ends_with(Kind::Near.label()));
        if !near || row.alarm {
            return true;
        }
        plain_near += 1;
        plain_near <= 6
    });
    let languages: HashSet<&str> = rows.iter().map(|row| row.language.as_str()).collect();
    let mut careful: Vec<String> = Vec::new();
    for row in rows.iter().filter(|row| row.alarm || row.omen) {
        let why = if row.omen { "bad luck".to_string() } else { row.value["title"].as_str().unwrap_or("").to_string() };
        let entry = format!("{} ({why})", row.language);
        if !careful.contains(&entry) && careful.len() < 6 {
            careful.push(entry);
        }
    }
    let mut summary = if rows.is_empty() {
        format!("Nothing found for \"{word}\" in Wiktionary or Urban Dictionary.")
    } else if careful.is_empty() {
        format!("No rude or unlucky meaning found. Found in {} languages.", languages.len())
    } else {
        format!("Careful in: {}. Found in {} languages.", careful.join(", "), languages.len())
    };
    summary.push_str(" Sources: Wiktionary and Urban Dictionary; a meaning that they do not have is not checked.");
    rows.truncate(MAX_RESULTS);
    json!({ "summary": summary, "results": rows.into_iter().map(|row| row.value).collect::<Vec<_>>() })
}

/// Words that make a slang definition rude.
fn rude_text(text: &str) -> bool {
    let lower = text.to_lowercase();
    ["sex", "penis", "vagina", "fuck", "dick", "pussy", "cock", "anal", "porn", "slur", "racist", "whore", "slut", "shit", "cum ", "masturbat", "boob", "tits", "genital", "orgasm", "erection", "faggot", "retard", "nigg"].iter().any(|word| lower.contains(word))
}

/// Fetches pages of Wiktionary (at most 50 in each request). The titles of the result are the final titles (after
/// redirects). Missing pages are left out.
fn fetch_pages(context: &Context, titles: &[String]) -> Result<Pages, String> {
    let mut pages = Pages::new();
    for chunk in titles.chunks(BATCH) {
        if chunk.is_empty() {
            continue;
        }
        let joined = chunk.join("|");
        let url = format!("{WIKTIONARY}?action=query&format=json&formatversion=2&prop=revisions&rvprop=content&rvslots=main&redirects=1&titles={}", encode(&joined));
        let value = wiki_get(context, url)?;
        for page in value.pointer("/query/pages").and_then(Value::as_array).into_iter().flatten() {
            let Some(title) = page.get("title").and_then(Value::as_str) else { continue };
            if let Some(text) = page.pointer("/revisions/0/slots/main/content").and_then(Value::as_str) {
                pages.insert(title.to_string(), text.to_string());
            }
        }
    }
    Ok(pages)
}

/// One request to Wiktionary. "Too many requests" (429) or a busy server: waits and tries again (3 times).
fn wiki_get(context: &Context, url: String) -> Result<Value, String> {
    let mut request = FetchRequest::get(url);
    request.headers.push(("Api-User-Agent".to_string(), CLIENT.to_string()));
    for attempt in 0..4u64 {
        let reply = context.fetch(&request)?;
        if reply.status == 200 {
            return reply.json();
        }
        if !matches!(reply.status, 429 | 502 | 503) || attempt == 3 {
            return Err(format!("Wiktionary answered {}.", reply.status));
        }
        std::thread::sleep(std::time::Duration::from_millis(1500 * (attempt + 1)));
        stop_if_cancelled(context)?;
    }
    Err("Wiktionary is busy. Try again in a minute.".to_string())
}

/// Titles that the search of Wiktionary finds for a fuzzy match of the word.
fn search(context: &Context, word: &str) -> Result<Vec<String>, String> {
    let url = format!("{WIKTIONARY}?action=query&format=json&formatversion=2&list=search&srnamespace=0&srlimit=50&srprop=&srsearch={}", encode(&format!("{word}~")));
    let value = wiki_get(context, url)?;
    Ok(value.pointer("/query/search").and_then(Value::as_array).into_iter().flatten().filter_map(|entry| entry.get("title").and_then(Value::as_str).map(str::to_string)).collect())
}

/// The slang entries of Urban Dictionary for exactly this word, with the most votes first (at most 2).
fn urban(context: &Context, word: &str) -> Result<Vec<Value>, String> {
    let reply = context.fetch(&FetchRequest::get(format!("{URBAN}?term={}", encode(word))))?;
    let value = reply.json()?;
    let lower = word.to_lowercase();
    let mut entries: Vec<Value> = value.get("list").and_then(Value::as_array).into_iter().flatten().filter(|entry| entry.get("word").and_then(Value::as_str).is_some_and(|other| other.trim().to_lowercase() == lower)).cloned().collect();
    entries.sort_by(|a, b| b.get("thumbs_up").and_then(Value::as_f64).unwrap_or(0.0).total_cmp(&a.get("thumbs_up").and_then(Value::as_f64).unwrap_or(0.0)));
    Ok(entries.into_iter().filter(|entry| entry.get("thumbs_up").and_then(Value::as_f64).unwrap_or(0.0) >= 10.0).take(2).collect())
}

/// How a linked form matches: the same letters without accents → a variant; else another script.
fn kind_of(title: &str, key: &str) -> Kind {
    let folded = fold(title);
    if folded == key {
        if title.to_lowercase() == key { Kind::Exact } else { Kind::Variant }
    } else if !title.chars().any(|c| c.is_ascii_alphabetic()) {
        Kind::OtherScript
    } else {
        Kind::Near
    }
}

/// Lower case, without accents and tones.
fn fold(text: &str) -> String {
    text.chars().flat_map(char::to_lowercase).map(strip_accent).collect()
}

/// A Latin letter without its accent (the common ones; others stay as they are).
fn strip_accent(c: char) -> char {
    const GROUPS: [(&str, char); 14] = [
        ("àáâãäåāăąǎǟạảấầẩẫậắằẳẵặ", 'a'),
        ("çćĉċč", 'c'),
        ("ďđ", 'd'),
        ("èéêëēĕėęěẹẻẽếềểễệ", 'e'),
        ("ĝğġģ", 'g'),
        ("ìíîïĩīĭįǐịỉ", 'i'),
        ("ñńņňǹ", 'n'),
        ("òóôõöøōŏőǒọỏốồổỗộớờởỡợơ", 'o'),
        ("ŕŗř", 'r'),
        ("śŝşšș", 's'),
        ("ţťțŧ", 't'),
        ("ùúûüũūŭůűųǔǖǘǚǜụủứừửữựư", 'u'),
        ("ýÿŷỳỹỵ", 'y'),
        ("źżž", 'z'),
    ];
    GROUPS.iter().find(|(letters, _)| letters.contains(c)).map_or(c, |(_, base)| *base)
}

/// The number of one-letter changes between two words (Levenshtein).
fn distance(a: &str, b: &str) -> usize {
    let a: Vec<char> = a.chars().collect();
    let b: Vec<char> = b.chars().collect();
    let mut previous: Vec<usize> = (0..=b.len()).collect();
    for (i, ca) in a.iter().enumerate() {
        let mut current = vec![i + 1];
        for (j, cb) in b.iter().enumerate() {
            current.push((previous[j] + usize::from(ca != cb)).min(previous[j + 1] + 1).min(current[j] + 1));
        }
        previous = current;
    }
    previous[b.len()]
}

fn capitalized(word: &str) -> String {
    let mut chars = word.chars();
    chars.next().map(|first| first.to_uppercase().chain(chars).collect()).unwrap_or_default()
}

fn dedupe(list: &mut Vec<String>) {
    let mut seen = HashSet::new();
    list.retain(|item| !item.is_empty() && seen.insert(item.clone()));
}

/// Percent-encoding for a query value.
fn encode(text: &str) -> String {
    let mut out = String::new();
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folds_and_measures() {
        assert_eq!(fold("Mǎ"), "ma");
        assert_eq!(fold("Mỹ"), "my");
        assert_eq!(distance("mako", "maki"), 1);
        assert_eq!(distance("mako", "mako"), 0);
        assert_eq!(kind_of("mà", "ma"), Kind::Variant);
        assert_eq!(kind_of("Ma", "ma"), Kind::Exact);
        assert_eq!(kind_of("마", "ma"), Kind::OtherScript);
        assert_eq!(encode("a b|ü"), "a%20b%7C%C3%BC");
    }

    #[test]
    fn scores_and_orders() {
        let rude = Hit { title: "merde".into(), language: "French".into(), kind: Kind::Exact, definitions: vec![wikitext::clean("{{lb|fr|vulgar}} [[shit]]")], swear: false };
        let plain = Hit { title: "merde".into(), language: "English".into(), kind: Kind::Exact, definitions: vec![wikitext::clean("[[something]]")], swear: false };
        let out = output("merde", &[plain, rude], &[]);
        assert_eq!(out["results"][0]["subtitle"], "French · exact");
        assert_eq!(out["results"][0]["badges"][0]["text"], "Can offend");
        assert!(out["summary"].as_str().unwrap().starts_with("Careful in: French (merde)"));
        assert!(score(1.0, "English", false) > score(1.0, "Welsh", false));
        assert_eq!(score(1.0, "English", true), 1.0);
    }

    #[test]
    fn resolves_readings() {
        let mut hit = Hit { title: "mà".into(), language: "Mandarin".into(), kind: Kind::Variant, definitions: vec![wikitext::clean("{{cmn-pinyin of|骂}}"), wikitext::clean("{{cmn-pinyin of|榪}}")], swear: false };
        let mut pages = Pages::new();
        pages.insert("骂".into(), "==Chinese==\n===Definitions===\n# {{zh-see|罵}}\n".into());
        pages.insert("罵".into(), "==Chinese==\n===Definitions===\n# to [[scold]]; to [[curse]]\n# {{lb|zh|rare}} x\n".into());
        pages.insert("榪".into(), "==Chinese==\n===Definitions===\n# {{lb|zh|obsolete}} a [[headboard]]\n".into());
        resolve(&mut hit, &pages);
        assert_eq!(hit.definitions.len(), 1);
        assert_eq!(hit.definitions[0].text, "骂: to scold; to curse");
    }

    #[test]
    fn omens() {
        let out = output("Si", &[], &[]);
        assert_eq!(out["results"][0]["badges"][0]["text"], "Bad luck");
    }
}
