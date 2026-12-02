//! Opening the system settings pane where the person grants Keyglass Studio a permission one of
//! its modules is waiting for (the daemon reports these as `module_needs` on `/v2/status`).

use crate::daemon_api::CommandError;

/// The settings pane for `permission` on this computer, if it has one. Only fixed, known panes
/// are opened; the interface names the permission, never the URL.
fn settings_url(permission: &str) -> Option<&'static str> {
    match permission {
        "local_network" if cfg!(target_os = "macos") => {
            Some("x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork")
        }
        _ => None,
    }
}

/// Opens the settings where `permission` is granted (macOS: `local_network` opens Privacy &
/// Security → Local Network).
#[tauri::command]
pub fn open_permission_settings(permission: String) -> Result<(), CommandError> {
    let Some(url) = settings_url(&permission) else {
        return Err(CommandError::local(format!(
            "There's no settings page for {permission:?} on this computer"
        )));
    };
    let mut child = std::process::Command::new("open")
        .arg(url)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| CommandError::local(format!("Couldn't open System Settings: {e}")))?;
    // `open` hands the URL over and exits; reap it so it doesn't linger.
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_known_permissions_have_a_settings_pane_and_local_network_only_on_macos() {
        assert_eq!(
            settings_url("local_network").is_some(),
            cfg!(target_os = "macos")
        );
        for unknown in [
            "",
            "camera",
            "x-apple.systempreferences:anything",
            "local_network ",
        ] {
            assert_eq!(settings_url(unknown), None, "{unknown:?}");
        }
    }
}
