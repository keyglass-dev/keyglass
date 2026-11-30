//! The v1 JSON file stores a matrix per layer and the two single/double tap-hold pairs per dance.
//! Older backups may contain only the first eight layers and the nonempty tap dances.
use serde::{Deserialize, Serialize};

const ROWS: usize = 6;
const COLS: usize = 16;
type Packet = [u8; 32];
type Result<T> = std::result::Result<T, String>;

#[derive(Debug, Serialize, Deserialize)]
pub struct Setup {
    #[serde(default)]
    format: String,
    pub layers: Vec<Vec<Vec<Keycode>>>,
    #[serde(default)]
    pub tap_dances: Vec<TapDance>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Keycode {
    Number(u16),
    Text(String),
}

impl Keycode {
    fn value(&self) -> Result<u16> {
        match self {
            Self::Number(n) => Ok(*n),
            Self::Text(s) => super::parse_u16_keycode(s),
        }
    }
}

#[derive(Debug, Serialize, Deserialize, PartialEq)]
pub struct TapDance {
    index: u8,
    #[serde(default)]
    on_tap: u16,
    #[serde(default)]
    on_hold: u16,
    #[serde(default)]
    on_double_tap: u16,
    #[serde(default)]
    on_tap_hold: u16,
    #[serde(default = "default_term")]
    tapping_term: u16,
}

fn default_term() -> u16 {
    200
}

fn packet(bytes: &[u8]) -> Packet {
    let mut p = [0; 32];
    p[..bytes.len()].copy_from_slice(bytes);
    p
}

fn counts(xfer: &mut impl FnMut(&Packet) -> Result<Packet>) -> Result<(u8, u8)> {
    let resp = xfer(&packet(&[0x11]))?;
    if resp[0] != 0x11 || resp[1] == 0 {
        return Err("Firmware didn't report the dynamic keymap layer count".into());
    }
    let cmd = packet(&[0xFE, 0x0D, 0]);
    let dyn_info = xfer(&cmd)?;
    if dyn_info == cmd {
        return Err("Firmware didn't report dynamic entry counts".into());
    }
    Ok((resp[1], dyn_info[0]))
}

fn read_layer(
    layer: u8,
    xfer: &mut impl FnMut(&Packet) -> Result<Packet>,
) -> Result<[[u16; COLS]; ROWS]> {
    let mut bytes = [0; ROWS * COLS * 2];
    let mut offset = u16::from(layer) * bytes.len() as u16;
    // VIA GET_BUFFER: up to 28 contiguous keymap bytes per USB round trip, big-endian keys.
    for chunk in bytes.chunks_mut(28) {
        let [hi, lo] = offset.to_be_bytes();
        let cmd = packet(&[0x12, hi, lo, chunk.len() as u8]);
        let reply = xfer(&cmd)?;
        if reply[..4] != cmd[..4] {
            return Err(format!("Failed to read keymap at offset {offset}"));
        }
        chunk.copy_from_slice(&reply[4..4 + chunk.len()]);
        offset += chunk.len() as u16;
    }
    Ok(std::array::from_fn(|r| {
        std::array::from_fn(|c| {
            let i = (r * COLS + c) * 2;
            u16::from_be_bytes([bytes[i], bytes[i + 1]])
        })
    }))
}

fn read_dance(index: u8, xfer: &mut impl FnMut(&Packet) -> Result<Packet>) -> Result<TapDance> {
    let r = xfer(&packet(&[0xFE, 0x0D, 1, index]))?;
    if r[0] != 0 {
        return Err(format!("Tap dance {index} read failed (status {})", r[0]));
    }
    let word = |i: usize| u16::from_le_bytes([r[i], r[i + 1]]);
    Ok(TapDance {
        index,
        on_tap: word(1),
        on_hold: word(3),
        on_double_tap: word(5),
        on_tap_hold: word(7),
        tapping_term: word(9),
    })
}

pub fn export(mut xfer: impl FnMut(&Packet) -> Result<Packet>) -> Result<Setup> {
    let (layer_count, dance_count) = counts(&mut xfer)?;
    let mut layers = Vec::new();
    for layer in 0..layer_count {
        layers.push(
            read_layer(layer, &mut xfer)?
                .into_iter()
                .map(|row| row.into_iter().map(Keycode::Number).collect())
                .collect(),
        );
    }
    let tap_dances = (0..dance_count)
        .map(|i| read_dance(i, &mut xfer))
        .collect::<Result<_>>()?;
    Ok(Setup {
        format: "keyglass-vial-setup-v1".into(),
        layers,
        tap_dances,
    })
}

pub fn import(
    setup: &Setup,
    mut xfer: impl FnMut(&Packet) -> Result<Packet>,
) -> Result<(usize, usize)> {
    let (layer_count, dance_count) = counts(&mut xfer)?;
    if setup.layers.len() > layer_count as usize {
        return Err(format!(
            "File has {} layers; firmware supports {layer_count}. No keys were written.",
            setup.layers.len()
        ));
    }
    if setup.tap_dances.iter().any(|td| td.index >= dance_count) {
        return Err(format!(
            "Tap dance index outside firmware's {dance_count} entries"
        ));
    }
    // Validate the whole file before writing. Partial files remain useful, but don't truncate them.
    for rows in &setup.layers {
        if rows.len() > ROWS || rows.iter().any(|cols| cols.len() > COLS) {
            return Err(format!("Expected a matrix no larger than {ROWS}x{COLS}"));
        }
        for kc in rows.iter().flatten() {
            kc.value()?;
        }
    }
    let mut written = 0;
    for (l, rows) in setup.layers.iter().enumerate() {
        let live = read_layer(l as u8, &mut xfer)?;
        for (r, cols) in rows.iter().enumerate() {
            for (c, kc) in cols.iter().enumerate() {
                let kc = kc.value()?;
                if live[r][c] != kc {
                    let [hi, lo] = kc.to_be_bytes();
                    xfer(&packet(&[0x05, l as u8, r as u8, c as u8, hi, lo]))?;
                    let readback = xfer(&packet(&[0x04, l as u8, r as u8, c as u8]))?;
                    if readback[0] != 0x04 || readback[4..6] != [hi, lo] {
                        return Err(format!("Key L{l} ({r},{c}) didn't read back as 0x{kc:04X}"));
                    }
                    written += 1;
                }
            }
        }
    }
    let mut written_dances = 0;
    for td in &setup.tap_dances {
        if read_dance(td.index, &mut xfer)? != *td {
            let mut cmd = packet(&[0xFE, 0x0D, 2, td.index]);
            for (dst, n) in cmd[4..14].chunks_exact_mut(2).zip([
                td.on_tap,
                td.on_hold,
                td.on_double_tap,
                td.on_tap_hold,
                td.tapping_term,
            ]) {
                dst.copy_from_slice(&n.to_le_bytes());
            }
            if xfer(&cmd)?[0] != 0 || read_dance(td.index, &mut xfer)? != *td {
                return Err(format!("Tap dance {} write failed readback", td.index));
            }
            written_dances += 1;
        }
    }
    Ok((written, written_dances))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Keyboard {
        layers: u8,
        bytes: Vec<u8>,
        dance: [u8; 10],
    }

    impl Keyboard {
        fn xfer(&mut self, cmd: &Packet) -> Result<Packet> {
            let mut resp = *cmd;
            match cmd[0] {
                0x11 => resp[1] = self.layers,
                0x12 => {
                    let pos = u16::from_be_bytes([cmd[1], cmd[2]]) as usize;
                    let len = cmd[3] as usize;
                    resp[4..4 + len].copy_from_slice(&self.bytes[pos..pos + len]);
                }
                4 | 5 => {
                    let pos = (cmd[1] as usize * 96 + cmd[2] as usize * 16 + cmd[3] as usize) * 2;
                    if cmd[0] == 4 {
                        resp[4..6].copy_from_slice(&self.bytes[pos..pos + 2]);
                    } else {
                        self.bytes[pos..pos + 2].copy_from_slice(&cmd[4..6]);
                    }
                }
                0xfe => match (cmd[1], cmd[2], cmd[3]) {
                    (13, 0, _) => {
                        resp = [0; 32];
                        resp[0] = 1;
                    }
                    (13, 1, 0) => {
                        resp[0] = 0;
                        resp[1..11].copy_from_slice(&self.dance);
                    }
                    (13, 2, 0) => {
                        resp[0] = 0;
                        self.dance.copy_from_slice(&cmd[4..14]);
                    }
                    _ => return Err("unsupported dynamic entry".into()),
                },
                _ => return Err("unsupported VIA command".into()),
            }
            Ok(resp)
        }
    }

    #[test]
    fn a_backup_restores_the_last_key_of_the_last_reported_layer_and_rejects_a_smaller_target() {
        let mut kb = Keyboard {
            layers: 16,
            bytes: vec![0; 16 * 192],
            dance: [0x14, 0x7e, 0x64, 0x52, 0, 0, 0, 0, 250, 0],
        };
        let tail = kb.bytes.len() - 2;
        kb.bytes[tail..].copy_from_slice(&[0x7e, 0x15]);
        let text = serde_json::to_string(&export(|p| kb.xfer(p)).unwrap()).unwrap();
        let backup: Setup = serde_json::from_str(&text).unwrap();
        kb.bytes.fill(0);
        kb.dance.fill(0);
        kb.layers = 8;
        assert!(import(&backup, |p| kb.xfer(p))
            .unwrap_err()
            .contains("supports 8"));
        kb.layers = 16;
        assert_eq!(import(&backup, |p| kb.xfer(p)).unwrap(), (1, 1));
        assert_eq!(kb.bytes[tail..], [0x7e, 0x15]);
        assert_eq!(kb.dance, [0x14, 0x7e, 0x64, 0x52, 0, 0, 0, 0, 250, 0]);
        let mut old_backup = backup;
        old_backup.layers.truncate(8);
        old_backup.tap_dances.clear();
        assert_eq!(import(&old_backup, |p| kb.xfer(p)).unwrap(), (0, 0));
        assert_eq!(kb.bytes[tail..], [0x7e, 0x15]);
    }
}
