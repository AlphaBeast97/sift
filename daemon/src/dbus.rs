// SPDX-License-Identifier: GPL-3.0-or-later
use std::fmt;
use std::sync::{Arc, RwLock};
use std::time::Duration;

use tokio::sync::{mpsc, oneshot};
use zbus::fdo;
use zbus::object_server::SignalEmitter;

use crate::config::Config;
use crate::currency::Currency;
use crate::index::{EntryKind, Index};
use crate::status::StatusModel;

pub const BUS_NAME: &str = "io.github.alphabeast97.Sift";
pub const OBJECT_PATH: &str = "/io/github/alphabeast97/Sift";
pub const INTERFACE: &str = "io.github.alphabeast97.Sift";

pub enum Command {
    Reindex,
    EnsureFresh,
    Quit(oneshot::Sender<()>),
}

impl fmt::Debug for Command {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::Reindex => "Reindex",
            Self::EnsureFresh => "EnsureFresh",
            Self::Quit(_) => "Quit",
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum QueryError {
    TooLong,
    InvalidLimit,
}

impl fmt::Display for QueryError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::TooLong => "query exceeds 128 bytes",
            Self::InvalidLimit => "limit must be between 1 and 50",
        })
    }
}

impl std::error::Error for QueryError {}

pub fn validate_query(text: &str, limit: u32) -> Result<(), QueryError> {
    if text.len() > 128 {
        return Err(QueryError::TooLong);
    }
    if !(1..=50).contains(&limit) {
        return Err(QueryError::InvalidLimit);
    }
    Ok(())
}

pub fn version() -> String {
    format!(
        "{}+{}",
        env!("CARGO_PKG_VERSION"),
        option_env!("SIFT_GIT_HASH").unwrap_or("unknown")
    )
}

pub struct SiftService {
    index: Arc<Index>,
    status: Arc<StatusModel>,
    config: Arc<RwLock<Config>>,
    currency: Arc<Currency>,
    content: Option<Arc<crate::content::Content>>,
    commands: mpsc::UnboundedSender<Command>,
}

impl SiftService {
    pub fn new(
        index: Arc<Index>,
        status: Arc<StatusModel>,
        config: Arc<RwLock<Config>>,
        currency: Arc<Currency>,
        content: Option<Arc<crate::content::Content>>,
        commands: mpsc::UnboundedSender<Command>,
    ) -> Self {
        Self {
            index,
            status,
            config,
            currency,
            content,
            commands,
        }
    }
}

#[zbus::interface(name = "io.github.alphabeast97.Sift")]
impl SiftService {
    fn ping(&self) -> String {
        version()
    }

    fn query(&self, text: String, limit: u32) -> fdo::Result<String> {
        validate_query(&text, limit).map_err(|error| fdo::Error::InvalidArgs(error.to_string()))?;

        let text = text.trim();
        if text.is_empty() {
            return Ok(serde_json::json!({"files": []}).to_string());
        }

        let content = crate::content::parse(text);
        let files: Vec<_> = if let Some(needle) = content {
            self.content
                .as_ref()
                .map(|content| content.search(needle, limit as usize, self.index.as_ref()))
                .unwrap_or_default()
                .into_iter()
                .map(|hit| {
                    serde_json::json!({
                        "path": hit.path.to_string_lossy(),
                        "name": hit.name,
                        "kind": "file",
                        "snippet": hit.snippet,
                    })
                })
                .collect()
        } else {
            let matches = {
                let state = self.index.read();
                crate::query::query(&state.entries, text, limit as usize)
            };
            matches
                .iter()
                .map(|matched| {
                    serde_json::json!({
                        "path": matched.path.to_string_lossy(),
                        "name": matched.name,
                        "kind": match matched.kind {
                            EntryKind::File => "file",
                            EntryKind::Dir => "dir",
                        },
                    })
                })
                .collect()
        };

        let mut value = serde_json::json!({"files": files});
        if content.is_none() {
            let calc = match crate::dice::roll(text) {
                Some(roll) => Some(roll),
                None if crate::dice::is_roll(text) => None,
                None => crate::calc::evaluate_with_rates(
                    text,
                    Duration::from_millis(25),
                    self.currency.rates(),
                ),
            };
            if let Some(calc) = calc {
                value["calc"] = serde_json::json!({
                    "expression": calc.expression,
                    "result": calc.result,
                });
            }

            let emoji: Vec<_> = crate::emoji::query(text, 5)
                .into_iter()
                .map(|matched| {
                    serde_json::json!({
                        "shortcode": matched.shortcode,
                        "emoji": matched.emoji,
                        "name": matched.name,
                    })
                })
                .collect();
            if !emoji.is_empty() {
                value["emoji"] = serde_json::Value::Array(emoji);
            }
        }

        Ok(value.to_string())
    }

    fn reindex(&self) {
        if let Some(content) = &self.content {
            content.refresh();
        }
        let _ = self.commands.send(Command::Reindex);
    }

    fn set_currency_enabled(&self, enabled: bool) {
        self.currency.set_enabled(enabled);
    }

    fn set_content_enabled(&self, enabled: bool) {
        if let Some(content) = &self.content {
            content.set_enabled(enabled);
        }
    }

    fn clear_content(&self) {
        if let Some(content) = &self.content {
            content.clear();
        }
    }

    fn ensure_fresh(&self) {
        let _ = self.commands.send(Command::EnsureFresh);
    }

    async fn quit(&self) -> fdo::Result<()> {
        let (sender, receiver) = oneshot::channel();
        if self.commands.send(Command::Quit(sender)).is_err() {
            return Ok(());
        }

        let _ = tokio::time::timeout(Duration::from_secs(2), receiver).await;
        Ok(())
    }

    #[zbus(property, name = "Status")]
    fn status_json(&self) -> String {
        self.status.to_json()
    }

    #[zbus(property, name = "Config")]
    fn config_json(&self) -> String {
        let config = self.config.read().unwrap();
        serde_json::json!({
            "roots": config
                .roots
                .iter()
                .map(|root| root.to_string_lossy().into_owned())
                .collect::<Vec<_>>(),
            "exclude_dirs": &config.exclude_dirs,
            "exclude_files": &config.exclude_files,
            "content_budget": config.content_budget.as_str(),
            "max_entries": config.max_entries,
        })
        .to_string()
    }

    #[zbus(signal, name = "StatusChanged")]
    pub async fn emit_status_changed(
        emitter: SignalEmitter<'_>,
        status: String,
    ) -> zbus::Result<()>;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn query_validation() {
        assert!(validate_query(&"x".repeat(129), 10).is_err());
        assert!(validate_query(&"x".repeat(128), 10).is_ok());
        assert!(validate_query("x", 0).is_err());
        assert!(validate_query("x", 51).is_err());
        assert!(validate_query("x", 10).is_ok());
    }

    #[test]
    fn query_returns_files_and_calculator_json() {
        let index = Arc::new(Index::new(
            vec![crate::index::Entry {
                path: std::path::Path::new("/home/alice/report.pdf").into(),
                name_lower: "report.pdf".into(),
                kind: EntryKind::File,
            }],
            false,
        ));
        let status = StatusModel::new(vec!["/home/alice".to_owned()]);
        let config = Arc::new(RwLock::new(crate::config::default_config(
            std::path::Path::new("/home/alice"),
        )));
        let (commands, _receiver) = mpsc::unbounded_channel();
        let currency = Arc::new(Currency::new(std::path::PathBuf::from(
            "/nonexistent/sift/rates.json",
        )));
        let service = SiftService::new(index, status, config, currency, None, commands);

        let files: serde_json::Value =
            serde_json::from_str(&service.query("report".to_owned(), 10).unwrap()).unwrap();
        assert_eq!(files["files"][0]["name"], "report.pdf");
        assert_eq!(files["files"][0]["kind"], "file");
        assert!(files.get("calc").is_none());
        assert!(files.get("emoji").is_none());

        let emoji: serde_json::Value =
            serde_json::from_str(&service.query(":fire".to_owned(), 10).unwrap()).unwrap();
        assert_eq!(emoji["files"].as_array().unwrap().len(), 0);
        assert_eq!(emoji["emoji"][0]["shortcode"], "fire");
        assert_eq!(emoji["emoji"][0]["emoji"], "🔥");
        assert_eq!(emoji["emoji"][0]["name"], "fire");
        assert!(emoji.get("calc").is_none());

        let calc: serde_json::Value =
            serde_json::from_str(&service.query("= 3*7".to_owned(), 10).unwrap()).unwrap();
        assert_eq!(calc["files"].as_array().unwrap().len(), 0);
        assert_eq!(calc["calc"]["result"], "21");
        assert!(calc.get("emoji").is_none());

        let dice: serde_json::Value =
            serde_json::from_str(&service.query("roll 4d6".to_owned(), 10).unwrap()).unwrap();
        assert_eq!(dice["files"].as_array().unwrap().len(), 0);
        assert!(
            dice["calc"]["expression"]
                .as_str()
                .unwrap()
                .starts_with("roll 4d6: ")
        );
        let total: u32 = dice["calc"]["result"].as_str().unwrap().parse().unwrap();
        assert!((4..=24).contains(&total));

        let absurd = format!("roll 4d{}", "9".repeat(40));
        let dice: serde_json::Value =
            serde_json::from_str(&service.query(absurd, 10).unwrap()).unwrap();
        assert!(dice.get("calc").is_none());
    }

    #[test]
    fn currency_can_be_enabled_and_used() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("rates.json");
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs();
        std::fs::write(
            &path,
            format!(r#"{{"fetched_at":{now},"rates":{{"USD":1.1}}}}"#),
        )
        .unwrap();

        let index = Arc::new(Index::new(Vec::new(), false));
        let status = StatusModel::new(vec!["/home/alice".to_owned()]);
        let config = Arc::new(RwLock::new(crate::config::default_config(
            std::path::Path::new("/home/alice"),
        )));
        let currency = Arc::new(Currency::new(path));
        let (commands, _receiver) = mpsc::unbounded_channel();
        let service = SiftService::new(index, status, config, currency, None, commands);

        service.set_currency_enabled(true);
        let calc: serde_json::Value =
            serde_json::from_str(&service.query("1 USD to EUR".to_owned(), 10).unwrap()).unwrap();
        assert_eq!(calc["calc"]["result"], "approx. 0.91 EUR");
    }

    #[test]
    fn config_property_reports_the_active_config() {
        let index = Arc::new(Index::new(Vec::new(), false));
        let status = StatusModel::new(vec!["/home/alice".to_owned()]);
        let config = Arc::new(RwLock::new(crate::config::default_config(
            std::path::Path::new("/home/alice"),
        )));
        let (commands, _receiver) = mpsc::unbounded_channel();
        let currency = Arc::new(Currency::new(std::path::PathBuf::from(
            "/nonexistent/sift/rates.json",
        )));
        let service = SiftService::new(index, status, config, currency, None, commands);

        let config: serde_json::Value = serde_json::from_str(&service.config_json()).unwrap();
        assert_eq!(config["roots"][0], "/home/alice");
        assert!(
            config["exclude_dirs"]
                .as_array()
                .unwrap()
                .iter()
                .any(|value| value == "go/pkg/mod")
        );
        assert_eq!(config["max_entries"], 250_000);
        assert_eq!(config["content_budget"], "balanced");
        assert_eq!(config["exclude_files"].as_array().unwrap().len(), 0);
    }
}
