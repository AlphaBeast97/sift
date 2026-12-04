// SPDX-License-Identifier: GPL-3.0-or-later
use std::fs::File;
use std::io::Read;

use crate::calc::CalcResult;

const MAX_DICE: u32 = 100;
const MAX_SIDES: u32 = 1000;

pub fn roll(input: &str) -> Option<CalcResult> {
    let (word, spec) = input.trim().split_once(' ')?;
    if !word.eq_ignore_ascii_case("roll") {
        return None;
    }
    let (count, sides) = parse(spec)?;
    let mut source = File::open("/dev/urandom").ok()?;

    let mut rolls = Vec::with_capacity(count as usize);
    for _ in 0..count {
        rolls.push(random_below(&mut source, sides)? as u32 + 1);
    }

    let total: u32 = rolls.iter().sum();
    let expression = if count == 1 {
        format!("roll d{sides}")
    } else {
        let rolls: Vec<String> = rolls.iter().map(u32::to_string).collect();
        format!("roll {count}d{sides}: {}", rolls.join(" + "))
    };
    Some(CalcResult {
        expression,
        result: total.to_string(),
    })
}

pub fn is_roll(input: &str) -> bool {
    input
        .trim()
        .split_once(' ')
        .is_some_and(|(word, _)| word.eq_ignore_ascii_case("roll"))
}

fn parse(spec: &str) -> Option<(u32, u32)> {
    let spec = spec.trim().to_ascii_lowercase();
    let (count, sides) = spec.split_once('d')?;
    let count = if count.is_empty() {
        1
    } else {
        count.parse().ok()?
    };
    let sides = sides.parse().ok()?;
    if !(1..=MAX_DICE).contains(&count) || !(2..=MAX_SIDES).contains(&sides) {
        return None;
    }
    Some((count, sides))
}

fn random_below(source: &mut impl Read, bound: u32) -> Option<u64> {
    let bound = u64::from(bound);
    // Reject the short top slice so every face has the same probability.
    let zone = bound * (u64::MAX / bound);
    let mut bytes = [0u8; 8];
    loop {
        source.read_exact(&mut bytes).ok()?;
        let value = u64::from_ne_bytes(bytes);
        if value < zone {
            return Some(value % bound);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_single_and_multiple_dice() {
        assert_eq!(parse("d20"), Some((1, 20)));
        assert_eq!(parse("4d6"), Some((4, 6)));
        assert_eq!(parse("4D6"), Some((4, 6)));
        assert_eq!(parse("100d1000"), Some((100, 1000)));
    }

    #[test]
    fn rejects_invalid_specs() {
        assert_eq!(parse(""), None);
        assert_eq!(parse("4"), None);
        assert_eq!(parse("0d6"), None);
        assert_eq!(parse("101d6"), None);
        assert_eq!(parse("4d1"), None);
        assert_eq!(parse("4d1001"), None);
        assert_eq!(parse("4d10000000000000000000"), None);
        assert_eq!(parse("99999999999999999999d6"), None);
        assert_eq!(parse("4d6x"), None);
        assert!(roll("roll d6").is_some());
        assert!(roll("Roll 4D6").is_some());
        assert!(roll("roll").is_none());
        assert!(roll("4d6").is_none());
        assert!(is_roll("roll 4d6"));
        assert!(is_roll("ROLL 4d6"));
        assert!(!is_roll("roll"));
        assert!(!is_roll("4d6"));
    }

    #[test]
    fn rolls_stay_in_range_and_show_the_total() {
        let result = roll("roll 4d6").unwrap();
        let total: u32 = result.result.parse().unwrap();
        assert!((4..=24).contains(&total));
        assert!(result.expression.starts_with("roll 4d6: "));

        let single = roll("roll d20").unwrap();
        let total: u32 = single.result.parse().unwrap();
        assert!((1..=20).contains(&total));
        assert_eq!(single.expression, "roll d20");
    }

    #[test]
    fn odd_values_cannot_favour_a_face() {
        // Two u64 values: one accepted (10) and one in the rejected top slice.
        let source = [u64::MAX, 10].map(u64::to_ne_bytes).concat();
        let mut bytes = source.as_slice();
        assert_eq!(random_below(&mut bytes, 6), Some(4));
    }
}
