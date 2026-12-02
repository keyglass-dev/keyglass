//! One observed keyboard setup status, for both the HTTP check and the retained host bus topic.
//!
//! The sync routine identifies its own file inputs, including absent candidates. Watching their
//! directories (not the file inodes) also catches atomic renames and offline CLI writes.

use super::{local_setup_digest, sync_origin, V2State};
use crate::api::state::{ApiState, DeviceSink, FirmwareSession};
use keyglass_bus::PublishOptions;
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{sync_channel, RecvTimeoutError, SyncSender};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const TOPIC: &str = "host/keyboard/sync";
const DEBOUNCE: Duration = Duration::from_millis(30);
const RETRY: Duration = Duration::from_secs(2);

#[derive(Default)]
pub(in crate::api) struct SetupStatus {
    setup_io: Mutex<()>,
    attachment: Mutex<(bool, Option<FirmwareSession>)>,
    wake: Mutex<Option<SyncSender<()>>>,
}

impl SetupStatus {
    pub(in crate::api) fn observe_attachment(&self, attachment: (bool, Option<FirmwareSession>)) {
        let mut observed = self.attachment.lock().unwrap();
        if *observed != attachment {
            *observed = attachment;
            self.invalidate();
        }
    }

    pub(super) fn invalidate(&self) {
        if let Some(wake) = self.wake.lock().unwrap().as_ref() {
            let _ = wake.try_send(());
        }
    }

    /// Don't publish a halfway-through state while sync/copy is updating several files.
    pub(super) fn write<T>(&self, run: impl FnOnce() -> T) -> T {
        let _exclusive = self.setup_io.lock().unwrap();
        let result = run();
        self.invalidate();
        result
    }

    pub(super) fn check(&self, v2: &V2State, device: &dyn DeviceSink) -> Result<Value, String> {
        self.observe(v2, device, true).1
    }

    fn observe(
        &self,
        v2: &V2State,
        device: &dyn DeviceSink,
        connected: bool,
    ) -> (Inputs, Result<Value, String>) {
        let _one_at_a_time = self.setup_io.lock().unwrap();
        let mut inputs = Inputs::for_setup(v2);
        let host = v2.load_host_identity();
        let local = local_setup_digest(v2, &host, &mut inputs);
        let result = if connected {
            let marker = sync_origin::reconciled_path(&v2.registry.state_path);
            sync_origin::check(device, &marker, &host.host_id).map(|origin| {
                let remote = origin.remote.as_ref().and_then(|m| m.setup_sha256.as_ref());
                let mut body = origin.to_json();
                body["in_sync"] = json!(remote.zip(local.as_ref()).map(|(r, l)| r == l));
                body["local_setup_sha256"] = json!(local);
                body
            })
        } else {
            Err("Keyboard is not connected".into())
        };
        (inputs, result)
    }
}

/// `<module>/data` is reserved for host-helper state, not keyboard assets (see making-modules.md).
/// Use the same path rule for transfer and the watcher so ignored files can't cause sync churn.
pub(super) fn syncs_module_path(relative: &Path) -> bool {
    !relative.starts_with("data")
        && !relative.components().any(|part| {
            matches!(
                part.as_os_str().to_str(),
                Some(
                    ".git"
                        | ".DS_Store"
                        | "__pycache__"
                        | "host"
                        | "README.md"
                        | "preview.gif"
                        | "preview.png"
                )
            )
        })
}

#[derive(Default, PartialEq, Eq)]
pub(super) struct Inputs {
    files: BTreeSet<PathBuf>,
    shortcut_dirs: BTreeSet<PathBuf>,
    module_roots: BTreeSet<PathBuf>,
}

impl Inputs {
    fn for_setup(v2: &V2State) -> Self {
        let registry = &v2.registry;
        let mut inputs = Self::default();
        inputs.file(&registry.state_path);
        inputs.file(&v2.host_identity_path());
        inputs.file(&sync_origin::reconciled_path(&registry.state_path));
        inputs.module_roots.extend(
            [
                &registry.bundled_dir,
                &registry.installed_dir,
                &registry.local_dir,
            ]
            .into_iter()
            .map(|dir| absolute(dir)),
        );
        inputs
    }

    pub(super) fn file(&mut self, path: &Path) {
        self.files.insert(absolute(path));
    }

    pub(super) fn shortcuts(
        &mut self,
        candidates: impl IntoIterator<Item = PathBuf>,
    ) -> Option<PathBuf> {
        candidates.into_iter().find(|candidate| {
            self.shortcut_dirs.insert(absolute(candidate));
            candidate.is_dir()
        })
    }

    pub(super) fn media(
        &mut self,
        candidates: impl IntoIterator<Item = PathBuf>,
    ) -> Option<PathBuf> {
        candidates.into_iter().find(|candidate| {
            self.file(candidate);
            candidate.is_file()
        })
    }

    fn matches(&self, path: &Path) -> bool {
        self.files.iter().any(|file| file.starts_with(path))
            || self.shortcut_dirs.iter().any(|dir| {
                dir.starts_with(path)
                    || (path.parent() == Some(dir)
                        && path.extension().is_some_and(|ext| ext == "json"))
            })
            || self.module_roots.iter().any(|root| {
                root.starts_with(path)
                    || path.strip_prefix(root).is_ok_and(|relative| {
                        // Modules are immediate children of the root. Do not watch an installer's
                        // hidden staging tree; watch the rename into its final, discoverable place.
                        let mut parts = relative.components();
                        parts.next().is_some_and(|module| {
                            !module
                                .as_os_str()
                                .to_string_lossy()
                                .starts_with(".staging-")
                        }) && syncs_module_path(parts.as_path())
                    })
            })
    }

    fn watch_dirs(&self) -> BTreeMap<PathBuf, RecursiveMode> {
        let mut dirs = BTreeMap::new();
        for directory in self.files.iter().filter_map(|p| p.parent()).chain(
            self.shortcut_dirs
                .iter()
                .chain(&self.module_roots)
                .map(PathBuf::as_path),
        ) {
            if let Some(existing) = directory.ancestors().find(|p| p.is_dir()) {
                let recursive = existing == directory && self.module_roots.contains(existing);
                let mode = if recursive {
                    RecursiveMode::Recursive
                } else {
                    RecursiveMode::NonRecursive
                };
                dirs.entry(existing.to_owned())
                    .and_modify(|old| {
                        if recursive {
                            *old = mode;
                        }
                    })
                    .or_insert(mode);
                // Observe removal/replacement of the watched directory itself as well as its files.
                if let Some(parent) = existing.parent() {
                    dirs.entry(parent.to_owned())
                        .or_insert(RecursiveMode::NonRecursive);
                }
            }
        }
        dirs
    }
}

fn absolute(path: &Path) -> PathBuf {
    let path = std::path::absolute(path).unwrap_or_else(|_| path.to_owned());
    // macOS watch events use physical paths (e.g. /private/var instead of /var). Keep the
    // final component as written so replacing an input by rename still matches its name.
    for ancestor in path.ancestors().skip(1) {
        if let Ok(root) = ancestor.canonicalize() {
            return root.join(path.strip_prefix(ancestor).unwrap());
        }
    }
    path
}

pub(super) fn start(state: &Arc<ApiState>) {
    let (wake, rx) = sync_channel(1);
    let status = &state.v2.setup_status;
    let mut slot = status.wake.lock().unwrap();
    if slot.is_some() {
        return;
    }
    *slot = Some(wake.clone());
    drop(slot);
    status.observe_attachment(state.device.attachment());

    let weak = Arc::downgrade(state);
    std::thread::Builder::new()
        .name("keyglass-setup-status".into())
        .spawn(move || {
            let inputs = Arc::new(Mutex::new(Inputs::default()));
            let rebuild = Arc::new(AtomicBool::new(false));
            let mut watcher = None;
            let mut watched: BTreeMap<PathBuf, RecursiveMode> = BTreeMap::new();
            let mut last = Value::Null;
            let mut revision = 0u64;
            let mut recheck = true;
            loop {
                match rx.recv_timeout(RETRY) {
                    Ok(()) => {
                        std::thread::sleep(DEBOUNCE);
                        // Capacity one: coalesce every wake before this computation, but keep any
                        // wake that arrives while it is running for one follow-up computation.
                        let _ = rx.try_recv();
                    }
                    Err(RecvTimeoutError::Timeout) if weak.strong_count() == 0 => break,
                    Err(RecvTimeoutError::Timeout) if !recheck => continue,
                    Err(RecvTimeoutError::Timeout) => {}
                    Err(RecvTimeoutError::Disconnected) => break,
                }
                let Some(state) = weak.upgrade() else { break };
                if state.keyboard_reserved() {
                    recheck = true;
                    continue;
                }
                let status = &state.v2.setup_status;
                let attachment = *status.attachment.lock().unwrap();
                let (next_inputs, observation) =
                    status.observe(&state.v2, &*state.device, attachment.0);
                recheck = attachment.0 && observation.is_err();
                let desired = next_inputs.watch_dirs();
                *inputs.lock().unwrap() = next_inputs;
                if rebuild.swap(false, Ordering::Relaxed) {
                    // A lost watch is indistinguishable from a quiet directory. Reattach and read
                    // again to catch changes during the gap, rather than keeping stale truth.
                    watcher = None;
                    watched.clear();
                }
                if watcher.is_none() {
                    watcher = new_watcher(inputs.clone(), rebuild.clone(), wake.clone());
                }
                if let Some(watcher) = &mut watcher {
                    let obsolete: Vec<_> = watched
                        .iter()
                        .filter(|(dir, _)| !desired.contains_key(*dir))
                        .map(|(dir, _)| dir.clone())
                        .collect();
                    for dir in obsolete {
                        let _ = watcher.unwatch(&dir);
                        watched.remove(&dir);
                    }
                    for (dir, mode) in desired {
                        if watched.get(&dir) == Some(&mode) {
                            continue;
                        }
                        match watcher.watch(&dir, mode) {
                            Ok(()) => {
                                watched.insert(dir, mode);
                                // Changes between taking the snapshot and subscribing to a new
                                // input must not be missed (e.g. a newly selected media path).
                                let _ = wake.try_send(());
                            }
                            Err(err) => {
                                eprintln!(
                                    "keyglassd: could not watch keyboard setup input {}: {err}",
                                    dir.display()
                                );
                                recheck = true;
                            }
                        }
                    }
                } else {
                    recheck = true;
                }
                // A different attachment arrived during this read; don't attribute the result to it.
                if attachment != *status.attachment.lock().unwrap() {
                    continue;
                }
                let mut body = match observation {
                    Ok(body) => body,
                    Err(error) => json!({"in_sync": null, "error": error}),
                };
                body["connection"] = json!(if !attachment.0 {
                    "disconnected"
                } else if body.get("error").is_some() {
                    "unreadable"
                } else {
                    "connected"
                });
                if body != last {
                    last = body.clone();
                    revision += 1;
                    body["revision"] = json!(revision);
                    let _ = state.v2.broker.publish(
                        TOPIC,
                        body,
                        PublishOptions::retained().with_origin("host"),
                    );
                }
            }
        })
        .expect("keyboard setup status worker");
    let _ = status.wake.lock().unwrap().as_ref().unwrap().try_send(());
}

fn new_watcher(
    inputs: Arc<Mutex<Inputs>>,
    rebuild: Arc<AtomicBool>,
    wake: SyncSender<()>,
) -> Option<RecommendedWatcher> {
    let watcher = notify::recommended_watcher(move |event: notify::Result<Event>| {
        let event = match event {
            Ok(e) if !e.need_rescan() => e,
            _ => {
                rebuild.store(true, Ordering::Relaxed);
                let _ = wake.try_send(());
                return;
            }
        };
        if matches!(event.kind, EventKind::Access(_)) {
            return;
        }
        let inputs = inputs.lock().unwrap();
        for path in &event.paths {
            if inputs.matches(path) {
                // A watched directory can be atomically replaced with a new directory at the
                // same path; an existing watch may still refer to the old inode.
                if (event.kind.is_remove()
                    || matches!(
                        event.kind,
                        EventKind::Modify(notify::event::ModifyKind::Name(_))
                    ))
                    && inputs.watch_dirs().contains_key(path)
                {
                    rebuild.store(true, Ordering::Relaxed);
                }
                let _ = wake.try_send(());
                return;
            }
        }
    });
    watcher
        .map_err(|e| eprintln!("keyglassd: cannot subscribe to keyboard setup files: {e}"))
        .ok()
}
