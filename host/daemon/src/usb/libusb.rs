//! USB transport to the keyboard through libusb (`rusb`). Each command takes a cross-platform
//! per-device lock so the daemon and other Keyglass tools never interleave commands or contend
//! for an exclusive WinUSB handle on one interface.

use crate::usb::protocol::{
    build_named_payload, build_put_file_payload, build_set_time_payload, transact_io,
    UsbEndpointIo, UsbError, UsbTarget, BRIDGE_CMD_BRIDGE_VERSION, BRIDGE_CMD_DELETE_FILE,
    BRIDGE_CMD_DISPLAY_VERSION, BRIDGE_CMD_GET_FILE, BRIDGE_CMD_GET_FILE_LIST,
    BRIDGE_CMD_OS_VERSION, BRIDGE_CMD_POLL_BUS_FRAMES, BRIDGE_CMD_PUT_FILE,
    BRIDGE_CMD_SEND_LIVE_DATA, BRIDGE_CMD_SET_SYSTEM_TIME, BRIDGE_CMD_STAT_FILE, BRIDGE_TARGET,
    FIRMWARE_TARGET, FW_CMD_FILE_FROM_HOST, FW_CMD_FILE_TO_HOST, FW_CMD_GET_KEYMAP,
    FW_CMD_GET_PRESS_REFINEMENT, FW_CMD_PRESS_REFINEMENT_STATUS, FW_CMD_PUT_PRESS_REFINEMENT,
    FW_CMD_PUT_VIAL_DEF, FW_CMD_SEND_KEYMAP, FW_CMD_SET_ACTIVE_PROFILE, FW_CMD_SET_GAMEPAD_CONFIG,
    FW_CMD_SET_LANGUAGE, FW_CMD_SET_LAYER_OVERRIDE, FW_CMD_SET_PLATFORM, FW_CMD_VERSION,
    KEYBOARD_VID,
};
use rusb::{Context, DeviceHandle, UsbContext};
use std::time::Duration;

struct RusbEndpoint<'a, C: UsbContext> {
    handle: &'a mut DeviceHandle<C>,
}

impl<'a, C: UsbContext> UsbEndpointIo for RusbEndpoint<'a, C> {
    fn bulk_write(&mut self, ep: u8, data: &[u8], timeout_ms: u64) -> Result<(), UsbError> {
        let written = self
            .handle
            .write_bulk(ep, data, Duration::from_millis(timeout_ms))
            .map_err(|e| UsbError::Io(format!("bulk_write(0x{ep:02x}): {e}")))?;
        if written != data.len() {
            return Err(UsbError::Io(format!(
                "short bulk_write: {written} != {}",
                data.len()
            )));
        }
        Ok(())
    }

    fn bulk_read(&mut self, ep: u8, len: usize, timeout_ms: u64) -> Result<Vec<u8>, UsbError> {
        let mut buf = vec![0u8; len.max(1)];
        let n = self
            .handle
            .read_bulk(ep, &mut buf, Duration::from_millis(timeout_ms))
            .map_err(|e| UsbError::Io(format!("bulk_read(0x{ep:02x}): {e}")))?;
        buf.truncate(n);
        Ok(buf)
    }
}

/// How long a legacy USB transaction waits for the cross-process lock.
const LOCK_WAIT: std::time::Duration = std::time::Duration::from_secs(3);

/// Cross-platform per-PID USB lock shared by `KeyboardUsbClient` (v1/firmware bulk) and
/// `V2UsbMux` (OFV2 bridge stream). Combines an in-process atomic lock (instant mutual exclusion
/// on Windows, where WinUSB opens devices exclusively and two handles in one process would
/// otherwise fail with `ERROR_ACCESS_DENIED`) with a cross-process OS file lock (`flock` /
/// `LockFileEx` via `File::try_lock()`).
pub(crate) struct UsbLockGuard {
    in_proc: std::sync::Arc<std::sync::atomic::AtomicBool>,
    _file: std::fs::File,
}

impl Drop for UsbLockGuard {
    fn drop(&mut self) {
        self.in_proc
            .store(false, std::sync::atomic::Ordering::Release);
    }
}

fn in_proc_usb_slot(pid: u16) -> std::sync::Arc<std::sync::atomic::AtomicBool> {
    use std::collections::HashMap;
    use std::sync::atomic::AtomicBool;
    use std::sync::{Arc, Mutex, OnceLock};
    static SLOTS: OnceLock<Mutex<HashMap<u16, Arc<AtomicBool>>>> = OnceLock::new();
    let map = SLOTS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut g = map.lock().unwrap();
    g.entry(pid)
        .or_insert_with(|| Arc::new(AtomicBool::new(false)))
        .clone()
}

fn usb_lock_path(pid: u16) -> std::path::PathBuf {
    #[cfg(unix)]
    {
        std::path::PathBuf::from(format!("/tmp/keyglass_usb_{pid:04x}.lock"))
    }
    #[cfg(not(unix))]
    {
        std::env::temp_dir().join(format!("keyglass_usb_{pid:04x}.lock"))
    }
}

fn open_usb_lock_file(path: &std::path::Path) -> std::io::Result<std::fs::File> {
    use std::fs::OpenOptions;
    let mut opts = OpenOptions::new();
    opts.create(true).read(true).write(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        // The lock is a fixed name shared with other tools; a link planted there isn't followed.
        opts.custom_flags(libc::O_NOFOLLOW);
    }
    opts.open(path)
}

impl UsbLockGuard {
    /// Non-blocking attempt to acquire the per-PID USB lock. Returns `Ok(None)` if busy.
    pub(crate) fn try_acquire(pid: u16) -> Result<Option<Self>, UsbError> {
        use std::sync::atomic::Ordering;
        let in_proc = in_proc_usb_slot(pid);
        if in_proc
            .compare_exchange(false, true, Ordering::Acquire, Ordering::Relaxed)
            .is_err()
        {
            return Ok(None);
        }
        let path = usb_lock_path(pid);
        let file = match open_usb_lock_file(&path) {
            Ok(f) => f,
            Err(e) => {
                in_proc.store(false, Ordering::Release);
                return Err(UsbError::Io(format!("lock open {}: {e}", path.display())));
            }
        };
        match file.try_lock() {
            Ok(()) => Ok(Some(Self {
                in_proc,
                _file: file,
            })),
            Err(std::fs::TryLockError::WouldBlock) => {
                in_proc.store(false, Ordering::Release);
                Ok(None)
            }
            Err(std::fs::TryLockError::Error(e)) => {
                in_proc.store(false, Ordering::Release);
                Err(UsbError::Io(format!("lock {}: {e}", path.display())))
            }
        }
    }

    /// Acquires the per-PID USB lock, waiting up to `LOCK_WAIT` if another connection holds it.
    pub(crate) fn acquire(pid: u16) -> Result<Self, UsbError> {
        // Another holder (usually this daemon's own OFV2 session, which keeps the bridge lock
        // for as long as it's connected) can hold the lock indefinitely; waiting on it forever
        // would hang whatever asked (an update check, a backup). Give up after a short wait.
        let deadline = std::time::Instant::now() + LOCK_WAIT;
        let path = usb_lock_path(pid);
        loop {
            if let Some(guard) = Self::try_acquire(pid)? {
                return Ok(guard);
            }
            if std::time::Instant::now() >= deadline {
                return Err(UsbError::Io(format!(
                    "the keyboard is busy ({} is held by another connection)",
                    path.display()
                )));
            }
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
    }
}

pub struct KeyboardUsbClient {
    ctx: Context,
}

impl KeyboardUsbClient {
    pub fn new() -> Result<Self, UsbError> {
        let ctx = Context::new().map_err(|e| UsbError::Io(format!("libusb init: {e}")))?;
        Ok(Self { ctx })
    }

    pub fn probe_attached(&self) -> (bool, Option<(u8, u8)>) {
        let Ok(devs) = self.ctx.devices() else {
            return (false, None);
        };
        let mut has_bridge = false;
        let mut firmware = None;
        for d in devs.iter() {
            if let Ok(desc) = d.device_descriptor() {
                if desc.vendor_id() == KEYBOARD_VID {
                    if desc.product_id() == BRIDGE_TARGET.pid {
                        has_bridge = true;
                    } else if desc.product_id() == FIRMWARE_TARGET.pid {
                        firmware.get_or_insert((d.bus_number(), d.address()));
                    }
                }
            }
        }
        (has_bridge, firmware)
    }

    pub fn transact(
        &self,
        target: UsbTarget,
        cmd: u8,
        payload: &[u8],
        timeout_ms: u64,
    ) -> Result<Vec<u8>, UsbError> {
        let _lock = UsbLockGuard::acquire(target.pid)?;
        let devs = self
            .ctx
            .devices()
            .map_err(|e| UsbError::Io(format!("device_list: {e}")))?;
        let mut handle = None;
        for d in devs.iter() {
            if let Ok(desc) = d.device_descriptor() {
                if desc.vendor_id() == KEYBOARD_VID && desc.product_id() == target.pid {
                    let h = d.open().map_err(|e| {
                        if matches!(e, rusb::Error::Access) {
                            UsbError::Io(format!(
                                "open 0x{:04x}: {e} (close any other app using the keyboard, such as the Flux app, and check USB permissions/WinUSB driver)",
                                target.pid
                            ))
                        } else {
                            UsbError::Io(format!("open 0x{:04x}: {e}", target.pid))
                        }
                    })?;
                    handle = Some(h);
                    break;
                }
            }
        }
        let mut handle = handle.ok_or_else(|| {
            UsbError::NotFound(format!("VID=0x{KEYBOARD_VID:04x} PID=0x{:04x}", target.pid))
        })?;

        let _ = handle.set_auto_detach_kernel_driver(true);
        handle
            .claim_interface(target.interface)
            .map_err(|e| UsbError::Io(format!("claim_interface({}): {e}", target.interface)))?;

        let res = {
            let mut ep = RusbEndpoint {
                handle: &mut handle,
            };
            transact_io(&mut ep, target, cmd, payload, timeout_ms)
        };
        let _ = handle.release_interface(target.interface);
        res
    }

    /// Version strings each component reports, keyed `firmware`, `bridge`, `display` and `os`.
    pub fn get_firmware_version(&self) -> Result<String, UsbError> {
        let raw = self.transact(FIRMWARE_TARGET, FW_CMD_VERSION, &[], 2000)?;
        Ok(String::from_utf8_lossy(&raw).trim_matches('\0').to_string())
    }

    pub fn get_versions(&self) -> serde_json::Value {
        let ask = |target: UsbTarget, cmd: u8| {
            self.transact(target, cmd, &[], 2000)
                .ok()
                .map(|b| String::from_utf8_lossy(&b).trim_matches('\0').to_string())
        };
        serde_json::json!({
            "firmware": ask(FIRMWARE_TARGET, FW_CMD_VERSION),
            "bridge": ask(BRIDGE_TARGET, BRIDGE_CMD_BRIDGE_VERSION),
            "display": ask(BRIDGE_TARGET, BRIDGE_CMD_DISPLAY_VERSION),
            "os": ask(BRIDGE_TARGET, BRIDGE_CMD_OS_VERSION),
        })
    }

    /// Sets the keyboard's clock to `utc_timestamp` (`YYYY-MM-DD HH:MM:SS`, UTC) and its time zone
    /// to the IANA zone `timezone_name`.
    pub fn set_system_time(
        &self,
        utc_timestamp: &str,
        timezone_name: &str,
    ) -> Result<(), UsbError> {
        let p = build_set_time_payload(utc_timestamp, timezone_name)?;
        self.transact(BRIDGE_TARGET, BRIDGE_CMD_SET_SYSTEM_TIME, &p, 3000)?;
        Ok(())
    }

    pub fn send_live_data(&self, hdlc_wire: &[u8]) -> Result<(), UsbError> {
        self.transact(BRIDGE_TARGET, BRIDGE_CMD_SEND_LIVE_DATA, hdlc_wire, 3000)?;
        Ok(())
    }

    pub fn poll_bus_frames(&self) -> Result<Vec<u8>, UsbError> {
        self.transact(BRIDGE_TARGET, BRIDGE_CMD_POLL_BUS_FRAMES, &[], 1500)
    }

    pub fn get_file_list(&self, remote_dir: &str) -> Result<String, UsbError> {
        let p = build_named_payload(remote_dir)?;
        let raw = self.transact(BRIDGE_TARGET, BRIDGE_CMD_GET_FILE_LIST, &p, 4000)?;
        Ok(String::from_utf8_lossy(&raw).to_string())
    }

    pub fn get_file(&self, remote_name: &str) -> Result<Vec<u8>, UsbError> {
        let p = build_named_payload(remote_name)?;
        self.transact(BRIDGE_TARGET, BRIDGE_CMD_GET_FILE, &p, 8000)
    }

    pub fn put_file(&self, remote_name: &str, data: &[u8]) -> Result<(), UsbError> {
        let p = build_put_file_payload(remote_name, data)?;
        self.transact(BRIDGE_TARGET, BRIDGE_CMD_PUT_FILE, &p, 15000)?;
        Ok(())
    }

    pub fn delete_file(&self, remote_name: &str) -> Result<(), UsbError> {
        let p = build_named_payload(remote_name)?;
        self.transact(BRIDGE_TARGET, BRIDGE_CMD_DELETE_FILE, &p, 4000)?;
        Ok(())
    }

    pub fn stat_file(&self, remote_name: &str) -> Result<bool, UsbError> {
        let p = build_named_payload(remote_name)?;
        let raw = self.transact(BRIDGE_TARGET, BRIDGE_CMD_STAT_FILE, &p, 3000)?;
        let s = String::from_utf8_lossy(&raw);
        let tok = s.trim_matches('\0');
        if tok.starts_with("exists") {
            Ok(true)
        } else if tok == "absent" {
            Ok(false)
        } else {
            Err(UsbError::Io(format!(
                "unexpected stat_file response: {tok}"
            )))
        }
    }

    pub fn get_keymap(&self) -> Result<Vec<u8>, UsbError> {
        self.transact(FIRMWARE_TARGET, FW_CMD_GET_KEYMAP, &[], 5000)
    }

    /// Flashes the attached keyboard while binding its application and bootloader identities
    /// within this client's USB context. Windows assigns synthetic bus numbers per context,
    /// so a path captured here must never be compared against a different context's numbers.
    pub fn flash_uf2(&self, bytes: &[u8]) -> Result<String, String> {
        crate::usb::picoboot::flash_uf2_live(&self.ctx, bytes, || {
            self.enter_firmware_bootloader().map_err(|e| e.to_string())
        })
    }

    pub fn enter_firmware_bootloader(&self) -> Result<(u8, Vec<u8>), UsbError> {
        let devs = self
            .ctx
            .devices()
            .map_err(|e| UsbError::Io(format!("device_list: {e}")))?;
        let mut fw_paths: Vec<(u8, Vec<u8>)> = Vec::new();
        for d in devs.iter() {
            if let Ok(desc) = d.device_descriptor() {
                if desc.vendor_id() == KEYBOARD_VID && desc.product_id() == FIRMWARE_TARGET.pid {
                    let ports = d.port_numbers().map_err(|e| {
                        UsbError::Io(format!(
                            "USB port path of the keyboard firmware is unavailable: {e}"
                        ))
                    })?;
                    if ports.is_empty() {
                        return Err(UsbError::Io(
                            "USB port path of the keyboard firmware is empty; refusing to flash"
                                .into(),
                        ));
                    }
                    fw_paths.push((d.bus_number(), ports));
                }
            }
        }
        if fw_paths.is_empty() {
            return Err(UsbError::NotFound(format!(
                "Keyboard firmware (VID 0x{KEYBOARD_VID:04x}, PID 0x{:04x}) is not attached; refusing to flash",
                FIRMWARE_TARGET.pid
            )));
        }
        if fw_paths.len() > 1 {
            return Err(UsbError::Io(
                "More than one keyboard is attached; refusing to flash".into(),
            ));
        }
        let target_path = fw_paths.into_iter().next().unwrap();
        // The firmware resets into its boot loader and may not answer first, so the reply is ignored.
        let _ = self.transact(
            FIRMWARE_TARGET,
            crate::usb::protocol::FW_CMD_ENTER_BOOTLOADER,
            &[],
            2000,
        );
        Ok(target_path)
    }

    pub fn send_keymap(&self, blob: &[u8]) -> Result<(), UsbError> {
        self.transact(FIRMWARE_TARGET, FW_CMD_SEND_KEYMAP, blob, 8000)?;
        Ok(())
    }

    pub fn set_language(&self, lang: u32) -> Result<(), UsbError> {
        self.transact(
            FIRMWARE_TARGET,
            FW_CMD_SET_LANGUAGE,
            &lang.to_le_bytes(),
            3000,
        )?;
        Ok(())
    }

    pub fn set_platform(&self, platform: u32) -> Result<(), UsbError> {
        self.transact(
            FIRMWARE_TARGET,
            FW_CMD_SET_PLATFORM,
            &platform.to_le_bytes(),
            3000,
        )?;
        Ok(())
    }

    pub fn set_active_profile(&self, profile: u32) -> Result<(), UsbError> {
        self.transact(
            FIRMWARE_TARGET,
            FW_CMD_SET_ACTIVE_PROFILE,
            &profile.to_le_bytes(),
            3000,
        )?;
        Ok(())
    }

    /// `GET_RUNTIME_STATE`: the firmware's active profile, actuation mode and platform, 12 bytes.
    /// It is read every poll, so it gets a short timeout.
    pub fn get_runtime_state(&self) -> Result<Vec<u8>, UsbError> {
        self.transact(
            FIRMWARE_TARGET,
            crate::usb::protocol::FW_CMD_GET_RUNTIME_STATE,
            &[],
            1000,
        )
    }

    pub fn firmware_file_to_host(&self, file_type: u32) -> Result<Vec<u8>, UsbError> {
        self.transact(
            FIRMWARE_TARGET,
            FW_CMD_FILE_TO_HOST,
            &file_type.to_le_bytes(),
            5000,
        )
    }

    pub fn firmware_file_from_host(&self, transfer_bytes: &[u8]) -> Result<(), UsbError> {
        self.transact(FIRMWARE_TARGET, FW_CMD_FILE_FROM_HOST, transfer_bytes, 5000)?;
        Ok(())
    }

    /// `PRESS_REFINEMENT_STATUS`: the firmware's 16-byte press-refinement status.
    pub fn press_refinement_status(&self) -> Result<Vec<u8>, UsbError> {
        self.transact(FIRMWARE_TARGET, FW_CMD_PRESS_REFINEMENT_STATUS, &[], 3000)
    }

    /// `PUT_PRESS_REFINEMENT`: stores a press-refinement record; the firmware writes it whole and
    /// verifies it before it answers.
    pub fn put_press_refinement(&self, record: &[u8]) -> Result<(), UsbError> {
        self.transact(FIRMWARE_TARGET, FW_CMD_PUT_PRESS_REFINEMENT, record, 8000)?;
        Ok(())
    }

    /// `GET_PRESS_REFINEMENT`: the stored press-refinement record.
    pub fn get_press_refinement(&self) -> Result<Vec<u8>, UsbError> {
        self.transact(FIRMWARE_TARGET, FW_CMD_GET_PRESS_REFINEMENT, &[], 3000)
    }

    /// `PUT_VIAL_DEF`: uploads a dynamic XZ-compressed `vial.json` definition to RP2040 LittleFS.
    pub fn put_vial_def(&self, xz_bytes: &[u8]) -> Result<(), UsbError> {
        self.transact(FIRMWARE_TARGET, FW_CMD_PUT_VIAL_DEF, xz_bytes, 5000)?;
        Ok(())
    }

    /// `SET_GAMEPAD_CONFIG` (0x74): configures the RP2040 Hall-effect Analog Gamepad engine.
    /// `mode`: 0=Off (no USB controller), 1=Classic HID Gamepad, 2=XInput.
    /// `curve`: 0=Linear, 1=SCurve, 2=Snappy, 3=Precision.
    pub fn set_gamepad_config(
        &self,
        mode: u8,
        deadzone_um: u16,
        saturation_um: u16,
        curve: u8,
        radial_clamp: bool,
    ) -> Result<(), UsbError> {
        let mut payload = [0u8; 7];
        payload[0] = mode;
        payload[1..3].copy_from_slice(&deadzone_um.to_le_bytes());
        payload[3..5].copy_from_slice(&saturation_um.to_le_bytes());
        payload[5] = curve;
        payload[6] = u8::from(radial_clamp);
        self.transact(FIRMWARE_TARGET, FW_CMD_SET_GAMEPAD_CONFIG, &payload, 3000)?;
        Ok(())
    }

    /// `SET_LAYER_OVERRIDE` (0x75): switches QMK's default layer for App Linking (`Some(0..=15)`),
    /// or restores the active profile's default layer (`None` -> `0xFF`).
    pub fn set_layer_override(&self, layer: Option<u8>) -> Result<(), UsbError> {
        let byte = layer.unwrap_or(0xFF);
        self.transact(FIRMWARE_TARGET, FW_CMD_SET_LAYER_OVERRIDE, &[byte], 3000)?;
        Ok(())
    }
}

#[cfg(test)]
mod lock_tests {
    use super::{UsbLockGuard, LOCK_WAIT};

    #[test]
    fn usb_lock_excludes_another_process_until_released() {
        const EXPECT_AVAILABLE: &str = "KEYGLASS_USB_LOCK_TEST_EXPECT_AVAILABLE";
        const PID: u16 = 0xbeef;
        if let Ok(expected) = std::env::var(EXPECT_AVAILABLE) {
            let acquired = UsbLockGuard::try_acquire(PID).expect("child lock attempt");
            assert_eq!(acquired.is_some(), expected == "true");
            return;
        }

        let check_child = |available: bool| {
            let output = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "usb::libusb::lock_tests::usb_lock_excludes_another_process_until_released",
                    "--nocapture",
                ])
                .env(EXPECT_AVAILABLE, available.to_string())
                .output()
                .expect("run lock check in a separate process");
            assert!(
                output.status.success(),
                "child failed: {}{}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            );
        };

        let held = UsbLockGuard::acquire(PID).expect("parent holder");
        check_child(false);
        drop(held);
        check_child(true);
    }

    #[test]
    fn a_held_usb_lock_makes_a_second_transaction_give_up_instead_of_waiting_forever() {
        // A pid nothing else uses, so the test never meets a real keyboard's lock.
        let pid = 0xfeed;
        let held = UsbLockGuard::acquire(pid).expect("first holder");
        let started = std::time::Instant::now();
        let second = UsbLockGuard::acquire(pid);
        assert!(
            second.is_err(),
            "the lock is held, so a second holder must not get it"
        );
        assert!(started.elapsed() >= LOCK_WAIT);
        assert!(started.elapsed() < LOCK_WAIT + std::time::Duration::from_secs(2));
        drop(held);
        assert!(
            UsbLockGuard::acquire(pid).is_ok(),
            "free again once released"
        );
    }
}
