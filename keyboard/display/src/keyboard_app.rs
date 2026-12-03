//! Sandboxed-interface manager for native on-keyboard framebuffer apps (`[entrypoints] keyboard_bin`).
//!
//! Protocol (simple, zero-dependency, completely decoupled from any specific game/app):
//! - Child process is spawned with `cwd = <module_dir>`, confined to `<module_dir>/<bin_rel>`.
//! - `keyglass-display` forwards physical key events to child `stdin` as ASCII lines:
//!   `K <key_index> <1|0>\n`
//! - Child writes raw RGBA8 frames to `stdout`:
//!   4-byte magic `"KGFB"` + `u16 LE width` + `u16 LE height` + `(width * height * 4)` RGBA8 bytes.
//! - Frames are capped at `1920 * 1080 * 4` bytes and read on a dedicated background thread so
//!   the display render loop never blocks.

use keyglass_modules::ir::KeyboardAppCmd;
use std::io::{BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;

const KGFB_MAGIC: &[u8; 4] = b"KGFB";
const MAX_FRAME_PIXELS: usize = 1920 * 1080;

#[derive(Default)]
struct SharedFrame {
    width: u32,
    height: u32,
    rgba: Vec<u8>,
    seq: u64,
    exited: bool,
}

struct RunningApp {
    module_id: String,
    key: String,
    child: Child,
    stdin: Option<ChildStdin>,
    shared: Arc<Mutex<SharedFrame>>,
}

impl RunningApp {
    fn stop(&mut self) {
        self.stdin = None;
        #[cfg(unix)]
        {
            let pid = self.child.id() as i32;
            if pid > 0 {
                unsafe {
                    libc::kill(-pid, libc::SIGKILL);
                }
            }
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Drop for RunningApp {
    fn drop(&mut self) {
        self.stop();
    }
}

#[derive(Default)]
pub struct KeyboardAppManager {
    active: Option<RunningApp>,
    last_uploaded_seq: u64,
    rect: [f32; 4],
    pixelated: bool,
    exited_module_id: Option<String>,
}

/// Snapshot handed to the Mali-G52 GL renderer each frame.
pub struct KeyboardAppFrame<'a> {
    pub width: i32,
    pub height: i32,
    pub rect: [f32; 4],
    pub pixelated: bool,
    /// `Some(rgba)` only when a new frame arrived since the previous render!
    pub upload_rgba: Option<&'a [u8]>,
}

impl KeyboardAppManager {
    pub fn new() -> Self {
        Self::default()
    }

    /// Reconciles the requested `KeyboardAppCmd` for this frame (start / keep / stop).
    pub fn reconcile(&mut self, cmd: Option<&KeyboardAppCmd>) {
        // Check if current child exited on its own (e.g. user selected Quit inside the app).
        if let Some(ref mut app) = self.active {
            let eof = app.shared.lock().map(|s| s.exited).unwrap_or(false);
            let proc_done = app.child.try_wait().ok().flatten().is_some();
            if eof || proc_done {
                let mid = app.module_id.clone();
                eprintln!("[keyboard-app] `{mid}` exited cleanly");
                app.stop();
                self.active = None;
                self.last_uploaded_seq = 0;
                self.exited_module_id = Some(mid);
                return;
            }
        }

        let Some(cmd) = cmd else {
            if let Some(mut app) = self.active.take() {
                eprintln!("[keyboard-app] stopping `{}`", app.module_id);
                app.stop();
                self.last_uploaded_seq = 0;
            }
            return;
        };

        self.rect = cmd.rect;
        self.pixelated = cmd.pixelated;
        let desired_key = format!(
            "{}::{}::{}::{}",
            cmd.module_id,
            cmd.module_dir,
            cmd.bin_rel,
            cmd.args.join("\0")
        );
        if self.active.as_ref().map(|a| a.key.as_str()) == Some(desired_key.as_str()) {
            return;
        }

        // Stop any previous app before launching the new one.
        if let Some(mut old) = self.active.take() {
            old.stop();
            self.last_uploaded_seq = 0;
        }

        match spawn_app(cmd, desired_key) {
            Ok(app) => {
                eprintln!(
                    "[keyboard-app] started `{}` ({})",
                    app.module_id, cmd.bin_rel
                );
                self.active = Some(app);
            }
            Err(e) => {
                eprintln!("[keyboard-app] failed to start `{}`: {e}", cmd.module_id);
                self.exited_module_id = Some(cmd.module_id.clone());
            }
        }
    }

    pub fn take_exited_module(&mut self) -> Option<String> {
        self.exited_module_id.take()
    }

    pub fn is_active(&self) -> bool {
        self.active.is_some()
    }

    /// Forwards a physical keyboard key press/release directly to the active app's stdin
    /// (non-blocking on Unix so a hung child pipe never freezes the display render loop).
    pub fn send_key(&mut self, key_index: u16, pressed: bool) {
        let Some(ref mut app) = self.active else {
            return;
        };
        let Some(ref mut stdin) = app.stdin else {
            return;
        };
        let line = format!("K {} {}\n", key_index, if pressed { 1 } else { 0 });
        match stdin.write_all(line.as_bytes()) {
            Ok(()) => {
                let _ = stdin.flush();
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {}
            Err(_) => {
                app.stdin = None;
            }
        }
    }

    /// Copies the latest frame (if any) into `scratch` and returns render metadata.
    pub fn fetch_frame<'a>(&mut self, scratch: &'a mut Vec<u8>) -> Option<KeyboardAppFrame<'a>> {
        let app = self.active.as_ref()?;
        let guard = app.shared.lock().ok()?;
        if guard.width == 0 || guard.height == 0 || guard.rgba.is_empty() {
            return None;
        }
        let upload_rgba = if guard.seq != self.last_uploaded_seq {
            self.last_uploaded_seq = guard.seq;
            scratch.clear();
            scratch.extend_from_slice(&guard.rgba);
            Some(scratch.as_slice())
        } else {
            None
        };
        Some(KeyboardAppFrame {
            width: guard.width as i32,
            height: guard.height as i32,
            rect: self.rect,
            pixelated: self.pixelated,
            upload_rgba,
        })
    }
}

fn resolve_confined_bin(module_dir: &Path, bin_rel: &str) -> Result<PathBuf, String> {
    if bin_rel.is_empty() || bin_rel.contains('\0') {
        return Err("empty keyboard_bin".into());
    }
    let rel = Path::new(bin_rel);
    if rel.is_absolute() {
        return Err("keyboard_bin must be relative to the module directory".into());
    }
    for c in rel.components() {
        if matches!(c, std::path::Component::ParentDir) {
            return Err("keyboard_bin path traversal rejected".into());
        }
    }
    let canon_dir = std::fs::canonicalize(module_dir).map_err(|e| format!("module_dir: {e}"))?;
    let candidate = canon_dir.join(rel);
    let canon_bin = std::fs::canonicalize(&candidate)
        .map_err(|e| format!("keyboard_bin {}: {e}", candidate.display()))?;
    if !canon_bin.starts_with(&canon_dir) {
        return Err("keyboard_bin escapes module directory".into());
    }
    Ok(canon_bin)
}

fn spawn_app(cmd: &KeyboardAppCmd, key: String) -> Result<RunningApp, String> {
    let mod_dir = PathBuf::from(&cmd.module_dir);
    let bin_path = resolve_confined_bin(&mod_dir, &cmd.bin_rel)?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = std::fs::metadata(&bin_path) {
            let mode = meta.permissions().mode();
            if (mode & 0o111) == 0 {
                let mut perms = meta.permissions();
                perms.set_mode(mode | 0o755);
                let _ = std::fs::set_permissions(&bin_path, perms);
            }
        }
    }

    let mut cmd_builder = Command::new(&bin_path);
    cmd_builder
        .args(&cmd.args)
        .current_dir(&mod_dir)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd_builder.process_group(0);
    }
    let mut child = cmd_builder
        .spawn()
        .map_err(|e| format!("spawn {}: {e}", bin_path.display()))?;

    let stdin = child.stdin.take();
    #[cfg(unix)]
    if let Some(ref s) = stdin {
        use std::os::unix::io::AsRawFd;
        let fd = s.as_raw_fd();
        unsafe {
            let flags = libc::fcntl(fd, libc::F_GETFL);
            if flags >= 0 {
                libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK);
            }
        }
    }
    let stdout = child.stdout.take().ok_or("missing child stdout")?;
    let shared = Arc::new(Mutex::new(SharedFrame::default()));
    let shared_bg = shared.clone();
    let mid = cmd.module_id.clone();

    thread::Builder::new()
        .name(format!("kg-app-{mid}"))
        .spawn(move || {
            let mut r = BufReader::with_capacity(262_144, stdout);
            let mut hdr = [0u8; 8];
            let mut buf: Vec<u8> = Vec::new();
            loop {
                if r.read_exact(&mut hdr).is_err() {
                    break;
                }
                // Resync if non-KGFB stdout text was printed by the child before frames start
                if &hdr[0..4] != KGFB_MAGIC {
                    let mut shift = hdr;
                    let mut synced = false;
                    let mut one = [0u8; 1];
                    for _ in 0..65_536 {
                        if r.read_exact(&mut one).is_err() {
                            break;
                        }
                        shift.copy_within(1..8, 0);
                        shift[7] = one[0];
                        if &shift[0..4] == KGFB_MAGIC {
                            hdr = shift;
                            synced = true;
                            break;
                        }
                    }
                    if !synced {
                        break;
                    }
                }
                let w = u16::from_le_bytes([hdr[4], hdr[5]]) as usize;
                let h = u16::from_le_bytes([hdr[6], hdr[7]]) as usize;
                let pixels = w.saturating_mul(h);
                if w == 0 || h == 0 || pixels > MAX_FRAME_PIXELS {
                    eprintln!("[keyboard-app:{mid}] invalid KGFB dimensions {w}x{h}");
                    break;
                }
                let byte_len = pixels * 4;
                buf.resize(byte_len, 0);
                if r.read_exact(&mut buf).is_err() {
                    break;
                }
                if let Ok(mut st) = shared_bg.lock() {
                    st.width = w as u32;
                    st.height = h as u32;
                    st.rgba.clear();
                    st.rgba.extend_from_slice(&buf);
                    st.seq = st.seq.wrapping_add(1);
                }
            }
            if let Ok(mut st) = shared_bg.lock() {
                st.exited = true;
            }
        })
        .map_err(|e| format!("spawn reader thread: {e}"))?;

    Ok(RunningApp {
        module_id: cmd.module_id.clone(),
        key,
        child,
        stdin,
        shared,
    })
}
