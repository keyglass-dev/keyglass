//! The macOS app menu: the standard one, with About Keyglass Studio, Check for Updates… and
//! Settings… (⌘,) opening the matching Settings sections in Studio's window.
//!
//! Windows and Linux have no app menu; there the sidebar's Settings entry is the way in.

// The menu exists only on macOS; the item-to-page mapping is shared so it's tested everywhere.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

const ABOUT: &str = "kg-about";
const CHECK_FOR_UPDATES: &str = "kg-check-for-updates";
const SETTINGS: &str = "kg-settings";

/// The Studio page (see `navigation::PAGES`) an app-menu item opens.
pub fn page_for_menu_item(id: &str) -> Option<&'static str> {
    match id {
        ABOUT => Some("about"),
        CHECK_FOR_UPDATES => Some("check-updates"),
        SETTINGS => Some("settings"),
        _ => None,
    }
}

/// Tauri's default macOS menu (Edit, View, Window and the app menu's Services, Hide and Quit
/// keep working), with the app menu starting:
///
/// ```text
/// About Keyglass Studio
/// Check for Updates…
/// ─────────────
/// Settings…            ⌘,
/// ─────────────
/// Services ▸ …
/// ```
#[cfg(target_os = "macos")]
pub fn build<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> tauri::Result<tauri::menu::Menu<R>> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};

    let menu = Menu::default(app)?;
    let Some(app_menu) = menu
        .items()?
        .into_iter()
        .next()
        .and_then(|i| i.as_submenu().cloned())
    else {
        return Ok(menu);
    };
    // The default About shows the system panel; Studio's About section has every version.
    app_menu.remove_at(0)?;
    let name = app.package_info().name.clone();
    app_menu.insert_items(
        &[
            &MenuItem::with_id(app, ABOUT, format!("About {name}"), true, None::<&str>)?,
            &MenuItem::with_id(
                app,
                CHECK_FOR_UPDATES,
                "Check for Updates…",
                true,
                None::<&str>,
            )?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, SETTINGS, "Settings…", true, Some("CmdOrCtrl+,"))?,
        ],
        0,
    )?;
    Ok(menu)
}

/// Opens the page for one of the items above; other menu items are handled by the system.
pub fn on_menu_event<R: tauri::Runtime>(app: &tauri::AppHandle<R>, id: &str) {
    if let Some(page) = page_for_menu_item(id) {
        crate::navigation::open_page(app, page);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::navigation::PAGES;

    #[test]
    fn each_menu_item_opens_a_page_studio_has() {
        for id in [ABOUT, CHECK_FOR_UPDATES, SETTINGS] {
            let page = page_for_menu_item(id).unwrap();
            assert!(PAGES.contains(&page), "{page}");
        }
        assert_eq!(page_for_menu_item("quit"), None);
    }
}
