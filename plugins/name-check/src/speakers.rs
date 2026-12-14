//! Rough numbers of speakers (first and second language, millions), by the language names of Wiktionary. Any rough
//! ranking is good enough: the score uses a log scale. Sources: public estimates (Ethnologue, Wikipedia), rounded.

const SPEAKERS: &[(&str, f64)] = &[
    ("English", 1500.0), ("Chinese", 1350.0), ("Mandarin", 1140.0), ("Hindi", 610.0), ("Spanish", 560.0), ("Arabic", 380.0),
    ("French", 310.0), ("Bengali", 280.0), ("Portuguese", 265.0), ("Russian", 255.0), ("Urdu", 230.0), ("Indonesian", 200.0),
    ("German", 135.0), ("Japanese", 125.0), ("Nigerian Pidgin", 120.0), ("Egyptian Arabic", 100.0), ("Marathi", 99.0),
    ("Telugu", 96.0), ("Turkish", 90.0), ("Tamil", 87.0), ("Cantonese", 86.0), ("Vietnamese", 86.0), ("Wu", 83.0),
    ("Tagalog", 83.0), ("Korean", 82.0), ("Persian", 79.0), ("Hausa", 79.0), ("Malay", 77.0), ("Swahili", 72.0),
    ("Javanese", 68.0), ("Italian", 68.0), ("Punjabi", 67.0), ("Gujarati", 62.0), ("Thai", 61.0), ("Kannada", 59.0),
    ("Amharic", 58.0), ("Pashto", 50.0), ("Bhojpuri", 53.0), ("Hokkien", 49.0), ("Min Nan", 49.0), ("Hakka", 48.0),
    ("Yoruba", 46.0), ("Burmese", 43.0), ("Polish", 41.0), ("Odia", 40.0), ("Ukrainian", 39.0), ("Malayalam", 37.0),
    ("Oromo", 37.0), ("Uzbek", 33.0), ("Nepali", 32.0), ("Sundanese", 32.0), ("Igbo", 31.0), ("Dutch", 30.0),
    ("Cebuano", 28.0), ("Romanian", 28.0), ("Zulu", 28.0), ("Kurdish", 26.0), ("Malagasy", 25.0), ("Azerbaijani", 24.0),
    ("Somali", 22.0), ("Serbo-Croatian", 21.0), ("Lao", 20.0), ("Xhosa", 19.0), ("Afrikaans", 18.0), ("Khmer", 17.0),
    ("Sinhalese", 17.0), ("Greek", 13.0), ("Hungarian", 13.0), ("Swedish", 13.0), ("Kazakh", 13.0), ("Haitian Creole", 13.0),
    ("Chichewa", 12.0), ("Kinyarwanda", 12.0), ("Czech", 11.0), ("Uyghur", 11.0), ("Shona", 11.0), ("Catalan", 10.0),
    ("Ilocano", 10.0), ("Hiligaynon", 9.0), ("Hebrew", 9.0), ("Tigrinya", 9.0), ("Bulgarian", 8.0), ("Quechua", 8.0),
    ("Albanian", 7.5), ("Armenian", 6.7), ("Guarani", 6.5), ("Danish", 6.0), ("Finnish", 5.8), ("Norwegian Bokmål", 5.3),
    ("Norwegian", 5.3), ("Norwegian Nynorsk", 0.7), ("Slovak", 5.0), ("Mongolian", 5.2), ("Tok Pisin", 4.0), ("Georgian", 3.9),
    ("Waray-Waray", 3.6), ("Lithuanian", 3.0), ("Galician", 3.0), ("Slovene", 2.5), ("Irish", 1.9), ("Latvian", 1.8),
    ("Tibetan", 1.2), ("Estonian", 1.2), ("Welsh", 0.9), ("Basque", 0.9), ("Macedonian", 2.0), ("Belarusian", 5.0),
    ("Tatar", 5.0), ("Tajik", 9.0), ("Turkmen", 7.0), ("Kyrgyz", 5.0), ("Bashkir", 1.2), ("Chechen", 1.7), ("Icelandic", 0.4),
    ("Faroese", 0.07), ("Maltese", 0.5), ("Luxembourgish", 0.6), ("Scottish Gaelic", 0.06), ("Breton", 0.2), ("Maori", 0.2),
    ("Hawaiian", 0.03), ("Samoan", 0.5), ("Tongan", 0.2), ("Fijian", 0.6), ("Esperanto", 0.1), ("Latin", 0.01),
    ("Sanskrit", 0.03), ("Yiddish", 0.6), ("Papiamentu", 0.3), ("Sranan Tongo", 0.5), ("Swiss German", 5.0),
    ("Alemannic German", 7.0), ("Bavarian", 14.0), ("Low German", 2.5), ("Sicilian", 4.7), ("Neapolitan", 5.7),
    ("Venetian", 3.9), ("Occitan", 0.2), ("Romansch", 0.06), ("Sardinian", 1.0), ("Corsican", 0.15), ("Frisian", 0.5),
    ("West Frisian", 0.5), ("Wolof", 12.0), ("Fula", 37.0), ("Lingala", 40.0), ("Kikuyu", 8.0), ("Luganda", 11.0),
    ("Tswana", 14.0), ("Sotho", 14.0), ("Southern Sotho", 14.0), ("Northern Sotho", 14.0), ("Tsonga", 7.0), ("Bambara", 15.0),
    ("Twi", 17.0), ("Akan", 11.0), ("Ewe", 7.0), ("Kongo", 7.0), ("Kirundi", 12.0), ("Sindhi", 32.0), ("Assamese", 23.0),
    ("Maithili", 34.0), ("Saraiki", 26.0), ("Balochi", 8.0), ("Dhivehi", 0.3), ("Dzongkha", 0.6), ("Minangkabau", 7.0),
    ("Balinese", 3.3), ("Madurese", 7.0), ("Acehnese", 3.5), ("Bikol", 4.0), ("Central Bikol", 2.5), ("Pangasinan", 1.8),
    ("Kapampangan", 2.8), ("Chavacano", 0.7), ("Tausug", 1.1), ("Iban", 0.8), ("Hmong", 2.7), ("Zhuang", 16.0),
    ("Teochew", 10.0), ("Gan", 22.0), ("Xiang", 37.0), ("Jin", 47.0), ("Taiwanese Hokkien", 13.0), ("Ainu", 0.001),
    ("Okinawan", 0.1), ("Navajo", 0.17), ("Cherokee", 0.002), ("Inuktitut", 0.04), ("Greenlandic", 0.06),
    ("Nahuatl", 1.7), ("Classical Nahuatl", 0.0), ("Yucatec Maya", 0.8), ("Aymara", 1.7), ("Mapudungun", 0.26),
];

/// The speakers (millions) of a language. Unknown languages: a small number.
pub fn speakers(language: &str) -> f64 {
    SPEAKERS.iter().find(|(name, _)| *name == language).map_or(0.3, |(_, count)| *count)
}

/// The reach of a language, 0–1, on a log scale (1: the largest language).
pub fn reach(language: &str) -> f64 {
    let largest = SPEAKERS.iter().map(|(_, count)| *count).fold(0.0, f64::max);
    ((1.0 + speakers(language)).ln() / (1.0 + largest).ln()).clamp(0.0, 1.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranks_languages() {
        assert!(reach("English") > reach("Thai"));
        assert!(reach("Thai") > reach("Welsh"));
        assert!(reach("Unknownese") < reach("Welsh") * 1.0 + 0.2);
        assert_eq!(reach("English"), 1.0);
    }
}
