// SPDX-License-Identifier: GPL-3.0-or-later
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use fend_core::{ExchangeRateFnV2, ExchangeRateFnV2Options};
use serde::{Deserialize, Serialize};

const RATES_URL: &str = "https://open.er-api.com/v6/latest/EUR";
const FETCH_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_AGE_SECS: u64 = 24 * 60 * 60;
const RETRY_SECS: u64 = 60 * 60;
const MAX_CACHE_BYTES: u64 = 64 * 1024;
const MAX_RATES: usize = 512;

#[derive(Debug, Deserialize)]
struct RateResponse {
    result: String,
    base_code: String,
    rates: HashMap<String, f64>,
}

#[derive(Debug, Serialize, Deserialize)]
struct CachedRates {
    fetched_at: u64,
    rates: HashMap<String, f64>,
}

/// A snapshot of the daily EUR-based exchange rates.
#[derive(Clone)]
pub struct CurrencyRates(Arc<HashMap<String, f64>>);

impl CurrencyRates {
    pub fn new(rates: HashMap<String, f64>) -> Self {
        let mut clean = HashMap::with_capacity(rates.len().min(MAX_RATES) + 1);
        for (code, rate) in rates.into_iter().take(MAX_RATES) {
            let code = code.trim().to_ascii_uppercase();
            if code.len() == 3
                && code.chars().all(|character| character.is_ascii_uppercase())
                && rate.is_finite()
                && rate > 0.0
            {
                clean.insert(code, rate);
            }
        }
        clean.insert("EUR".to_owned(), 1.0);
        Self(Arc::new(clean))
    }

    fn entries(&self) -> &HashMap<String, f64> {
        &self.0
    }
}

impl ExchangeRateFnV2 for CurrencyRates {
    fn relative_to_base_currency(
        &self,
        currency: &str,
        _options: &ExchangeRateFnV2Options,
    ) -> Result<f64, Box<dyn std::error::Error + Send + Sync + 'static>> {
        let code = currency.trim().to_ascii_uppercase();
        self.0
            .get(&code)
            .copied()
            .ok_or_else(|| format!("no exchange rate for {code}").into())
    }
}

pub fn rates_path() -> PathBuf {
    crate::cache::cache_dir().join("rates.json")
}

pub struct Currency {
    path: PathBuf,
    enabled: AtomicBool,
    rates: RwLock<Option<(u64, CurrencyRates)>>,
    refreshing: AtomicBool,
    last_attempt: AtomicU64,
}

impl Currency {
    pub fn new(path: PathBuf) -> Self {
        let rates =
            load_cache(&path).map(|cached| (cached.fetched_at, CurrencyRates::new(cached.rates)));
        Self {
            path,
            enabled: AtomicBool::new(false),
            rates: RwLock::new(rates),
            refreshing: AtomicBool::new(false),
            last_attempt: AtomicU64::new(0),
        }
    }

    pub fn enabled(&self) -> bool {
        self.enabled.load(Ordering::Acquire)
    }

    pub fn set_enabled(self: &Arc<Self>, enabled: bool) {
        self.enabled.store(enabled, Ordering::Release);
        if enabled {
            self.ensure_fresh();
        }
    }

    pub fn rates(self: &Arc<Self>) -> Option<CurrencyRates> {
        if !self.enabled() {
            return None;
        }
        self.ensure_fresh();
        self.rates
            .read()
            .unwrap_or_else(|error| error.into_inner())
            .as_ref()
            .map(|(_, rates)| rates.clone())
    }

    fn ensure_fresh(self: &Arc<Self>) {
        let now = unix_now();
        let fresh = self
            .rates
            .read()
            .unwrap_or_else(|error| error.into_inner())
            .as_ref()
            .is_some_and(|(fetched_at, _)| now.saturating_sub(*fetched_at) < MAX_AGE_SECS);
        if fresh || self.refreshing.load(Ordering::Acquire) {
            return;
        }

        let last_attempt = self.last_attempt.load(Ordering::Acquire);
        if last_attempt != 0 && now.saturating_sub(last_attempt) < RETRY_SECS {
            return;
        }
        if self.refreshing.swap(true, Ordering::AcqRel) {
            return;
        }
        self.last_attempt.store(now, Ordering::Release);

        let currency = Arc::clone(self);
        std::thread::spawn(move || {
            let fetched = fetch_rates().and_then(|(fetched_at, rates)| {
                save_cache(&currency.path, fetched_at, &rates)?;
                Ok((fetched_at, rates))
            });
            if let Ok((fetched_at, rates)) = fetched {
                *currency
                    .rates
                    .write()
                    .unwrap_or_else(|error| error.into_inner()) = Some((fetched_at, rates));
            }
            currency.refreshing.store(false, Ordering::Release);
        });
    }
}

fn load_cache(path: &Path) -> Option<CachedRates> {
    if fs::metadata(path).ok()?.len() > MAX_CACHE_BYTES {
        return None;
    }
    let text = fs::read_to_string(path).ok()?;
    let cached: CachedRates = serde_json::from_str(&text).ok()?;
    if cached.rates.is_empty() || cached.rates.len() > MAX_RATES {
        return None;
    }
    Some(cached)
}

fn save_cache(path: &Path, fetched_at: u64, rates: &CurrencyRates) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let cached = CachedRates {
        fetched_at,
        rates: rates.entries().clone(),
    };
    let data = serde_json::to_vec(&cached).map_err(std::io::Error::other)?;
    let temporary = path.with_extension("json.tmp");
    fs::write(&temporary, data)?;
    fs::rename(temporary, path)
}

fn fetch_rates() -> Result<(u64, CurrencyRates), Box<dyn std::error::Error + Send + Sync + 'static>>
{
    let config = ureq::Agent::config_builder()
        .timeout_global(Some(FETCH_TIMEOUT))
        .https_only(true)
        .build();
    let agent = ureq::Agent::new_with_config(config);
    let mut response = agent.get(RATES_URL).call()?;
    let text = response
        .body_mut()
        .with_config()
        .limit(MAX_CACHE_BYTES)
        .read_to_string()?;
    let payload: RateResponse = serde_json::from_str(&text)?;
    if payload.result != "success" || payload.base_code != "EUR" || payload.rates.is_empty() {
        return Err("exchange rate response was not a successful EUR table".into());
    }
    Ok((unix_now(), CurrencyRates::new(payload.rates)))
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |duration| duration.as_secs())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rates() -> CurrencyRates {
        CurrencyRates::new(HashMap::from([
            ("USD".to_owned(), 1.1),
            ("GBP".to_owned(), 0.8),
            ("PKR".to_owned(), 300.0),
            ("bad".to_owned(), 0.0),
        ]))
    }

    #[test]
    fn rates_are_eur_based_and_ignore_invalid_values() {
        let rates = rates();
        assert_eq!(rates.0.get("EUR"), Some(&1.0));
        assert_eq!(rates.0.get("USD"), Some(&1.1));
        assert!(rates.0.get("GBP").is_some());
        assert!(rates.0.get("PKR").is_some());
        assert!(rates.0.get("bad").is_none());
    }

    #[test]
    fn cached_rates_load_and_respect_the_toggle() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("rates.json");
        save_cache(&path, unix_now(), &rates()).unwrap();

        let currency = Arc::new(Currency::new(path));
        assert!(currency.rates().is_none());
        currency.set_enabled(true);
        let loaded = currency.rates().unwrap();
        assert_eq!(loaded.0.get("USD"), Some(&1.1));
    }

    #[test]
    fn corrupt_or_oversized_cache_is_ignored() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("rates.json");
        assert!(load_cache(&path).is_none());

        fs::write(&path, "not json").unwrap();
        assert!(load_cache(&path).is_none());

        fs::write(&path, " ".repeat(MAX_CACHE_BYTES as usize + 1)).unwrap();
        assert!(load_cache(&path).is_none());
    }
}
