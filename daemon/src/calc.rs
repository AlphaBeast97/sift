// SPDX-License-Identifier: GPL-3.0-or-later
use std::time::{Duration, Instant};

use fend_core::{Context, Interrupt, evaluate_with_interrupt};

use crate::currency::CurrencyRates;

const MAX_INPUT: usize = 512;
const MAX_NUMBER_DIGITS: usize = 32;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CalcResult {
    pub expression: String,
    pub result: String,
}

#[cfg(test)]
pub fn evaluate(input: &str, timeout: Duration) -> Option<CalcResult> {
    evaluate_with_rates(input, timeout, None)
}

pub fn evaluate_with_rates(
    input: &str,
    timeout: Duration,
    rates: Option<CurrencyRates>,
) -> Option<CalcResult> {
    let expression = input.trim();
    if !looks_like_calculation(expression) || has_absurd_number(expression) {
        return None;
    }

    let expression = expression.strip_prefix('=').unwrap_or(expression).trim();
    if expression.is_empty() {
        return None;
    }

    let mut context = Context::new();
    if let Some(rates) = rates {
        context.set_exchange_rate_handler_v2(rates);
    }
    let deadline = Deadline::new(timeout);
    let result = evaluate_with_interrupt(expression, &mut context, &deadline).ok()?;
    let result = tidy_result(result.get_main_result().trim());

    if result.is_empty() || result == expression {
        return None;
    }

    Some(CalcResult {
        expression: input.trim().to_owned(),
        result,
    })
}

// Unit conversions have more precision than a launcher needs: 365 days is
// 0.9993 years and 1 year is 365.242198781 days. Round to two decimals, but
// leave pure numbers and exact unit results alone.
fn tidy_result(result: &str) -> String {
    let (prefix, body) = match result.strip_prefix("approx. ") {
        Some(body) => ("approx. ", body),
        None => ("", result),
    };
    let Some((number, unit)) = body.rsplit_once(' ') else {
        return result.to_owned();
    };
    if unit.is_empty() || !unit.chars().all(|c| c.is_ascii_alphabetic() || c == '/') {
        return result.to_owned();
    }
    let Ok(value) = number.parse::<f64>() else {
        return result.to_owned();
    };
    if !value.is_finite() || value.fract() == 0.0 {
        return result.to_owned();
    }

    let rounded = (value * 100.0).round() / 100.0;
    if rounded == 0.0 {
        return result.to_owned();
    }
    let mut text = format!("{rounded:.2}");
    while text.ends_with('0') {
        text.pop();
    }
    if text.ends_with('.') {
        text.pop();
    }
    let unit = if rounded.abs() == 1.0 {
        singular_time_unit(unit)
    } else {
        unit
    };
    format!("{prefix}{text} {unit}")
}

fn singular_time_unit(unit: &str) -> &str {
    match unit {
        "years" => "year",
        "months" => "month",
        "weeks" => "week",
        "days" => "day",
        "hours" => "hour",
        "minutes" => "minute",
        "seconds" => "second",
        "milliseconds" => "millisecond",
        _ => unit,
    }
}

pub fn looks_like_calculation(input: &str) -> bool {
    let input = input.trim();
    if input.is_empty() || input.len() > MAX_INPUT {
        return false;
    }

    input.starts_with('=')
        || input
            .chars()
            .any(|character| character.is_ascii_alphabetic())
        || input
            .chars()
            .any(|character| matches!(character, '+' | '-' | '*' | '/' | '^' | '%' | '(' | ')'))
}

fn has_absurd_number(input: &str) -> bool {
    let mut digits = 0;
    for character in input.chars() {
        if character.is_ascii_digit() {
            digits += 1;
            if digits > MAX_NUMBER_DIGITS {
                return true;
            }
        } else {
            digits = 0;
        }
    }
    false
}

struct Deadline {
    end: Instant,
}

impl Deadline {
    fn new(timeout: Duration) -> Self {
        Self {
            end: Instant::now() + timeout,
        }
    }
}

impl Interrupt for Deadline {
    fn should_interrupt(&self) -> bool {
        Instant::now() >= self.end
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn evaluates_arithmetic_and_units() {
        assert_eq!(
            evaluate("1+1", Duration::from_millis(25)).unwrap().result,
            "2"
        );
        assert_eq!(
            evaluate("1 km to m", Duration::from_millis(25))
                .unwrap()
                .result,
            "1000 m"
        );
        assert_eq!(
            evaluate("2 hours in minutes", Duration::from_millis(25))
                .unwrap()
                .result,
            "120 minutes"
        );
    }

    #[test]
    fn rejects_plain_numbers_and_non_calculations() {
        assert!(evaluate("42", Duration::from_millis(25)).is_none());
        assert!(evaluate("firefox", Duration::from_millis(25)).is_none());
        assert!(evaluate("1+", Duration::from_millis(25)).is_none());
        assert!(evaluate("", Duration::from_millis(25)).is_none());
    }

    #[test]
    fn rejects_absurd_numeric_runs() {
        let huge = "9".repeat(MAX_NUMBER_DIGITS + 1);
        assert!(evaluate(&format!("1+{huge}"), Duration::from_millis(25)).is_none());
    }

    #[test]
    fn strips_a_leading_equals_and_rejects_currency() {
        assert_eq!(
            evaluate("= 3*7", Duration::from_millis(25)).unwrap().result,
            "21"
        );
        assert!(evaluate("10 USD to EUR", Duration::from_millis(25)).is_none());
    }

    #[test]
    fn converts_currency_when_rates_are_available() {
        let rates = CurrencyRates::new(std::collections::HashMap::from([
            ("USD".to_owned(), 1.1),
            ("PKR".to_owned(), 300.0),
        ]));
        assert_eq!(
            evaluate_with_rates(
                "1 USD to EUR",
                Duration::from_millis(25),
                Some(rates.clone())
            )
            .unwrap()
            .result,
            "approx. 0.91 EUR"
        );
        assert_eq!(
            evaluate_with_rates(
                "1 EUR to PKR",
                Duration::from_millis(25),
                Some(rates.clone())
            )
            .unwrap()
            .result,
            "300 PKR"
        );
        assert!(
            evaluate_with_rates("1 USD to XYZ", Duration::from_millis(25), Some(rates)).is_none()
        );
    }

    #[test]
    fn rounds_unit_results_for_display() {
        assert_eq!(
            evaluate("365 days to years", Duration::from_millis(25))
                .unwrap()
                .result,
            "approx. 1 year"
        );
        assert_eq!(
            evaluate("1 year to days", Duration::from_millis(25))
                .unwrap()
                .result,
            "365.24 days"
        );
        assert_eq!(
            evaluate("10 km to miles", Duration::from_millis(25))
                .unwrap()
                .result,
            "approx. 6.21 miles"
        );
        assert_eq!(
            evaluate("1/3", Duration::from_millis(25)).unwrap().result,
            "approx. 0.3333333333"
        );
        assert_eq!(
            evaluate("24 hours to days", Duration::from_millis(25))
                .unwrap()
                .result,
            "1 day"
        );
    }

    #[test]
    fn enforces_the_input_cap_and_deadline_type() {
        assert!(evaluate(&"1+".repeat(300), Duration::from_millis(25)).is_none());
        let deadline = Deadline::new(Duration::ZERO);
        assert!(deadline.should_interrupt());
    }
}
