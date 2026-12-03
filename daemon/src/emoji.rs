// SPDX-License-Identifier: GPL-3.0-or-later
const MAX_ALIAS: usize = 32;
const MAX_RESULTS: usize = 5;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EmojiMatch {
    pub shortcode: String,
    pub emoji: String,
    pub name: String,
}

pub fn query(input: &str, limit: usize) -> Vec<EmojiMatch> {
    let Some(alias) = parse_alias(input) else {
        return Vec::new();
    };
    let name_alias = alias.replace('_', " ");
    let limit = limit.clamp(1, MAX_RESULTS);

    let mut candidates: Vec<(u8, usize, &str, &emojis::Emoji)> = Vec::new();
    for emoji in emojis::iter() {
        let mut best: Option<(u8, usize, &str)> = None;
        for shortcode in emoji.shortcodes() {
            let rank = if shortcode == alias.as_str() {
                0
            } else if shortcode.starts_with(alias.as_str()) {
                1
            } else {
                continue;
            };
            let candidate = (rank, shortcode.len(), shortcode);
            if best.is_none_or(|current| candidate < current) {
                best = Some(candidate);
            }
        }
        if best.is_none()
            && emoji.name().starts_with(name_alias.as_str())
            && let Some(shortcode) = emoji.shortcode()
        {
            best = Some((2, shortcode.len(), shortcode));
        }
        if let Some((rank, length, shortcode)) = best {
            candidates.push((rank, length, shortcode, emoji));
        }
    }

    candidates.sort_by(|left, right| {
        left.0
            .cmp(&right.0)
            .then_with(|| left.1.cmp(&right.1))
            .then_with(|| left.2.cmp(right.2))
    });
    candidates.truncate(limit);

    candidates
        .into_iter()
        .map(|(_, _, shortcode, emoji)| EmojiMatch {
            shortcode: shortcode.to_owned(),
            emoji: emoji.as_str().to_owned(),
            name: emoji.name().to_owned(),
        })
        .collect()
}

fn parse_alias(input: &str) -> Option<String> {
    let input = input.trim();
    let alias = input.strip_prefix(':')?;
    let alias = alias.strip_suffix(':').unwrap_or(alias);
    if alias.is_empty()
        || alias.len() > MAX_ALIAS
        || !alias
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'+'))
    {
        return None;
    }
    Some(alias.to_ascii_lowercase())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_exact_shortcode_first() {
        let matches = query(":fire", 5);
        assert_eq!(matches[0].shortcode, "fire");
        assert_eq!(matches[0].emoji, "🔥");
        assert_eq!(matches[0].name, "fire");
    }

    #[test]
    fn accepts_case_and_a_trailing_colon() {
        assert_eq!(query(":Fire:", 5)[0].shortcode, "fire");
    }

    #[test]
    fn searches_shortcode_prefixes_and_names() {
        assert!(
            query(":roc", 5)
                .iter()
                .any(|matched| matched.shortcode == "rocket")
        );
        assert_eq!(query(":red_heart", 5)[0].shortcode, "heart");
    }

    #[test]
    fn supports_github_aliases_with_punctuation() {
        let matches = query(":thumbsup", 5);
        assert_eq!(matches.len(), 1);
        assert_eq!(matches[0].emoji, "👍");
        assert_eq!(query(":+1", 5)[0].emoji, "👍");
    }

    #[test]
    fn ignores_non_emoji_input() {
        assert!(query("fire", 5).is_empty());
        assert!(query("fire:", 5).is_empty());
        assert!(query(":", 5).is_empty());
        assert!(query(":8080", 5).is_empty());
        assert!(query(":fire ball", 5).is_empty());
        assert!(query(":notarealemoji", 5).is_empty());
        assert!(query(&format!(":{}", "a".repeat(33)), 5).is_empty());
    }

    #[test]
    fn uses_default_skin_tones_only() {
        assert_eq!(query(":wave", 5)[0].emoji, "👋");
    }

    #[test]
    fn caps_results_and_clamps_zero_limit() {
        assert!(query(":heart", 50).len() <= 5);
        assert_eq!(query(":heart", 0).len(), 1);
    }
}
