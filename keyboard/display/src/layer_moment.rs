//! A layer change and the key faces for that layer reach modules as one moment.
//!
//! The firmware reports a layer change in its state message and sends the keycodes resolved
//! for the new layer in a separate message right after it (`resolved_keys`, a few ms later
//! on the UART). Published one by one, a frame could render between them: the new layer's
//! conditions (a rule `when = { layer = 0 }` stops applying) over the old layer's faces.
//!
//! So a state whose layers differ from the last published ones waits for the next
//! `resolved_keys`. The firmware builds that message after the state message, from the same
//! or a later QMK state, so the two describe the same moment and are published together. If no
//! resolved keys follow (a lost frame), the state is published after [`LAYER_FACES_TIMEOUT`].
//! Firmware that never sent resolved keys during this session isn't waited for.

use keyglass_bus::KeyboardState;
use std::time::{Duration, Instant};

/// How long a layer change waits for its resolved keys (they normally follow within ~5 ms).
pub const LAYER_FACES_TIMEOUT: Duration = Duration::from_millis(40);

#[derive(Debug, Default)]
pub struct LayerMoment {
    /// Live resolved keys have arrived from the bridge during this session.
    firmware_sends_faces: bool,
    /// (active, default) layer bitfields of the last published state.
    published_layers: Option<(u32, u32)>,
    /// The newest state that waits for its resolved keys, and when it stops waiting.
    waiting: Option<(KeyboardState, Instant)>,
}

impl LayerMoment {
    /// A state from the firmware. Returns it if it can be published now; otherwise it waits
    /// for [`Self::on_resolved_keys`] or [`Self::overdue`]. A newer state replaces a waiting one
    /// (it is the moment the next resolved keys describe) without extending the deadline.
    pub fn on_state(&mut self, state: KeyboardState, now: Instant) -> Option<KeyboardState> {
        let layers = (state.active_layer_bitfield, state.default_layer_bitfield);
        let faces_change = Some(layers) != self.published_layers;
        if state.qmk_state_valid && self.firmware_sends_faces && faces_change {
            let deadline = self
                .waiting
                .as_ref()
                .map_or(now + LAYER_FACES_TIMEOUT, |(_, at)| *at);
            self.waiting = Some((state, deadline));
            return None;
        }
        // Same layers as the faces already published (or nothing to wait for).
        self.waiting = None;
        Some(self.published(state))
    }

    /// Live resolved keys arrived and are about to be published. Returns the state they
    /// belong to, to publish right after them, if one was waiting.
    pub fn on_resolved_keys(&mut self) -> Option<KeyboardState> {
        self.firmware_sends_faces = true;
        let (state, _) = self.waiting.take()?;
        Some(self.published(state))
    }

    /// A waiting state whose resolved keys didn't arrive in time.
    pub fn overdue(&mut self, now: Instant) -> Option<KeyboardState> {
        match &self.waiting {
            Some((_, deadline)) if *deadline <= now => {
                let (state, _) = self.waiting.take()?;
                Some(self.published(state))
            }
            _ => None,
        }
    }

    fn published(&mut self, state: KeyboardState) -> KeyboardState {
        self.published_layers = Some((state.active_layer_bitfield, state.default_layer_bitfield));
        state
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn on_layer(layer: u32) -> KeyboardState {
        KeyboardState {
            active_layer_bitfield: 1 | (1 << layer),
            default_layer_bitfield: 1,
            qmk_state_valid: true,
            ..Default::default()
        }
    }

    #[test]
    fn a_layer_change_is_published_with_its_resolved_keys() {
        let now = Instant::now();
        let mut moment = LayerMoment::default();
        assert!(
            moment.on_state(on_layer(0), now).is_some(),
            "nothing to wait for yet"
        );
        assert!(moment.on_resolved_keys().is_none());
        assert!(moment.on_state(on_layer(2), now).is_none());
        assert_eq!(moment.on_resolved_keys(), Some(on_layer(2)));
        let mut modifiers = on_layer(2);
        modifiers.effective_mods = 8;
        assert_eq!(
            moment.on_state(modifiers.clone(), now),
            Some(modifiers),
            "the same layer doesn't wait"
        );
    }

    #[test]
    fn a_layer_change_that_returns_before_its_keys_is_not_held() {
        let now = Instant::now();
        let mut moment = LayerMoment::default();
        moment.on_resolved_keys();
        moment.on_state(on_layer(0), now);
        moment.on_resolved_keys();
        assert!(moment.on_state(on_layer(2), now).is_none());
        assert_eq!(moment.on_state(on_layer(0), now), Some(on_layer(0)));
        assert!(moment.on_resolved_keys().is_none());
    }

    #[test]
    fn a_lost_resolved_keys_frame_delays_the_state_only_briefly() {
        let now = Instant::now();
        let mut moment = LayerMoment::default();
        moment.on_resolved_keys();
        assert!(moment.on_state(on_layer(2), now).is_none());
        let later = now + Duration::from_millis(10);
        assert!(moment.on_state(on_layer(3), later).is_none());
        assert!(moment.overdue(later).is_none());
        assert_eq!(
            moment.overdue(now + LAYER_FACES_TIMEOUT),
            Some(on_layer(3)),
            "the newest state, by the first deadline"
        );
    }

    #[test]
    fn firmware_without_qmk_state_is_never_held() {
        let mut moment = LayerMoment::default();
        moment.on_resolved_keys();
        let legacy = KeyboardState {
            active_layer_bitfield: 4,
            ..Default::default()
        };
        assert_eq!(
            moment.on_state(legacy.clone(), Instant::now()),
            Some(legacy)
        );
    }
}
