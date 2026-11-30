use std::{fs, process::Command};

#[test]
fn reading_or_setting_config_redacts_secrets_without_replacing_the_stored_values() {
    let tmp = std::env::temp_dir().join(format!("fluxctl-config-{}", std::process::id()));
    let bundled = tmp.join("bundled");
    fs::create_dir_all(bundled.join("demo")).unwrap();
    fs::write(
        bundled.join("demo/module.toml"),
        r#"
id = "demo"
name = "Example"
version = "1"
category = "widget"
[[settings]]
key = "token"
label = "Token"
kind = "string"
secret = true
[[settings]]
key = "host"
label = "Server"
kind = "string"
"#,
    )
    .unwrap();
    let run = |args: &[&str]| {
        let result = Command::new(env!("CARGO_BIN_EXE_fluxctl"))
            .args(["--offline", "--data-dir"])
            .arg(&tmp)
            .arg("--bundled-dir")
            .arg(&bundled)
            .args(["modules", "config", "demo"])
            .args(args)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        String::from_utf8(result.stdout).unwrap()
    };
    for out in [
        run(&[
            "--json",
            "--set",
            "token=private-fixture",
            "--set",
            "host=public-example",
        ]),
        run(&[]),
        run(&["--json"]),
    ] {
        assert!(out.contains("public-example"));
        assert!(out.contains("[REDACTED]"));
        assert!(!out.contains("private-fixture"));
    }
    assert!(run(&["--reveal-secrets", "--json"]).contains("private-fixture"));
    fs::remove_dir_all(tmp).unwrap();
}
