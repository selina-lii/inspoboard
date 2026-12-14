# Name check (lab)

What a word or a name means, or sounds like, in the languages of the world. A protocol 2 plugin
(docs/PLUGIN-PROTOCOL-2.md appendix A): it runs in the sandbox and goes online through the network gate.

- Input: a word or name (at most 200 characters). "Search": exact (with accents, tones, other scripts, and readings),
  or also near spellings and slang.
- Sources (free, no key): Wiktionary (en.wiktionary.org: all languages, the "see also" links and the variations
  appendix for accents, tones, and other scripts; pinyin and romaji readings and the meaning of the characters they
  point to; a fuzzy search for words one letter different) and Urban Dictionary (English slang, at least 10 votes).
  A small list of bad-omen sounds (for example "si": 死 in Mandarin).
- Order: rude and unlucky meanings first ("Can offend": labels such as vulgar, offensive, derogatory, slur; "Bad
  luck"), then by score = strength × (0.4 + 0.6 × reach) × alarm. Strength: exact 1.0, accent or tone 0.7, other
  script 0.6, near spelling 0.35; reach: a rough table of speakers, on a log scale (`src/speakers.rs`).
- Only the typed word leaves the computer. The panel's globe chip shows each request.
- Limits: a meaning that Wiktionary and Urban Dictionary do not have is not checked. The answers are in English.

Build: `npm run plugins -- name-check netgate` (it needs the Network gate plugin). Tests: `cargo test`.
