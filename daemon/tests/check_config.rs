// SPDX-License-Identifier: GPL-3.0-or-later
use std::process::Command;

#[test]
fn check_config_reports_valid_and_invalid_files() {
    let dir = tempfile::tempdir().unwrap();
    let valid = dir.path().join("valid.toml");
    std::fs::write(&valid, "roots = [\"~/docs\"]\ncontent_budget = \"deep\"\n").unwrap();
    let output = Command::new(env!("CARGO_BIN_EXE_siftd"))
        .args(["--check-config", "--config"])
        .arg(&valid)
        .output()
        .unwrap();
    assert!(output.status.success());
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(stdout.contains("config ok: 1 roots"), "{stdout}");
    assert!(stdout.contains("deep budget"), "{stdout}");

    let invalid = dir.path().join("invalid.toml");
    std::fs::write(&invalid, "roots = [\n").unwrap();
    let output = Command::new(env!("CARGO_BIN_EXE_siftd"))
        .args(["--check-config", "--config"])
        .arg(&invalid)
        .output()
        .unwrap();
    assert!(!output.status.success());
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("invalid.toml"), "{stderr}");
}
