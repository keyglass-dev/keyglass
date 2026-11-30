/* Typing behavior tests: per-key-type tap-hold styles (QMK Settings qsid 28 = Layer-Tap, 29 = Mod-Tap),
 * the host's base-layer override, and KC_TRNS falling through from a higher base layer.
 *
 * Everything goes through the public surfaces a host uses: Vial raw HID packets for settings and
 * keymap edits, scanned key states in, HID reports and module actions out. */
#include "fw_scanner.h"
#include "lfs_store.h"
#include "qmk/fw_qmk.h"

#include <assert.h>
#include <stdio.h>
#include <string.h>

#define ANSI_KEYS 85U

/* ANSI linear key indexes (row 3 = home row): D (3,3), F (3,4), J (3,7). F1 is (0,1). */
#define KEY_D  49U
#define KEY_F  50U
#define KEY_J  53U
#define KEY_F1 1U

#define HID_D    0x07U
#define HID_F    0x09U
#define HID_J    0x0DU
#define HID_1    0x1EU
#define MOD_LSFT 0x02U

#define LT1_F      0x4109U /* LT(1, KC_F) */
#define LSFT_T_F   0x2209U /* MT(MOD_LSFT, KC_F) */
#define QSID_PERM  22U
#define QSID_HOOKP 23U
#define QSID_CHORD 26U
#define QSID_FLOW  27U
#define QSID_LT    28U
#define QSID_MT    29U

enum { STYLE_GLOBAL = 0, STYLE_HOLD_ON_OTHER_KEY = 1, STYLE_HOME_ROW = 2, STYLE_TAP_PREFERRED = 3 };

typedef struct {
    uint8_t last_raw_tx[FW_QMK_VIAL_RAW_EPSIZE];
    uint32_t raw_tx_count;
    uint16_t last_flux_slot;
    bool last_flux_pressed;
    uint32_t flux_event_count;
} th_ctx_t;

static th_ctx_t g_ctx;
static uint32_t g_now = 10000U;

static int th_ee_load(uint8_t layout_id, uint8_t *buf, size_t len, void *ctx) {
    (void)ctx;
    return fw_lfs_load_qmk_eeprom(layout_id, buf, len);
}

static int th_ee_save(uint8_t layout_id, const uint8_t *buf, size_t len, void *ctx) {
    (void)ctx;
    return fw_lfs_save_qmk_eeprom(layout_id, buf, len);
}

static void th_raw_hid_send(const uint8_t data[FW_QMK_VIAL_RAW_EPSIZE], void *ctx) {
    th_ctx_t *t = (th_ctx_t *)ctx;
    memcpy(t->last_raw_tx, data, FW_QMK_VIAL_RAW_EPSIZE);
    t->raw_tx_count++;
}

static void th_on_flux_action(uint16_t slot, bool pressed, uint8_t mods, uint32_t layers, void *ctx) {
    (void)mods;
    (void)layers;
    th_ctx_t *t = (th_ctx_t *)ctx;
    t->last_flux_slot = slot;
    t->last_flux_pressed = pressed;
    t->flux_event_count++;
}

static void th_init(void) {
    fw_qmk_platform_t plat = {
        .eeprom_load = th_ee_load,
        .eeprom_save = th_ee_save,
        .raw_hid_send = th_raw_hid_send,
        .on_flux_action = th_on_flux_action,
        .ctx = &g_ctx,
    };
    fw_qmk_init(&plat, 1U, g_now);
}

static const uint8_t *th_raw(const uint8_t req[FW_QMK_VIAL_RAW_EPSIZE]) {
    uint8_t pkt[FW_QMK_VIAL_RAW_EPSIZE];
    memcpy(pkt, req, sizeof(pkt));
    uint32_t before = g_ctx.raw_tx_count;
    fw_qmk_raw_hid_rx(pkt, g_now);
    assert(g_ctx.raw_tx_count == before + 1U);
    return g_ctx.last_raw_tx;
}

static void th_set_keycode(uint8_t layer, uint8_t row, uint8_t col, uint16_t kc) {
    uint8_t req[FW_QMK_VIAL_RAW_EPSIZE] = {0x05U, layer, row, col, (uint8_t)(kc >> 8), (uint8_t)(kc & 0xFFU)};
    (void)th_raw(req);
}

static uint16_t th_get_keycode(uint8_t layer, uint8_t row, uint8_t col) {
    uint8_t req[FW_QMK_VIAL_RAW_EPSIZE] = {0x04U, layer, row, col};
    const uint8_t *rsp = th_raw(req);
    return (uint16_t)(((uint16_t)rsp[4] << 8) | rsp[5]);
}

/* Vial QMK Settings get (0xFE 0x0A): returns the status byte, value in *out. */
static uint8_t th_qs_get_u8(uint16_t qsid, uint8_t *out) {
    uint8_t req[FW_QMK_VIAL_RAW_EPSIZE] = {0xFEU, 0x0AU, (uint8_t)(qsid & 0xFFU), (uint8_t)(qsid >> 8)};
    const uint8_t *rsp = th_raw(req);
    *out = rsp[1];
    return rsp[0];
}

static uint8_t th_qs_get(uint16_t qsid) {
    uint8_t v = 0xEEU;
    assert(th_qs_get_u8(qsid, &v) == 0U);
    return v;
}

/* Vial QMK Settings set (0xFE 0x0B): returns the status byte. Values are written little-endian. */
static uint8_t th_qs_set(uint16_t qsid, uint16_t value) {
    uint8_t req[FW_QMK_VIAL_RAW_EPSIZE] = {
        0xFEU, 0x0BU, (uint8_t)(qsid & 0xFFU), (uint8_t)(qsid >> 8), (uint8_t)(value & 0xFFU), (uint8_t)(value >> 8)};
    return th_raw(req)[0];
}

/* ---- typing harness -------------------------------------------------------------------------- */

typedef struct {
    uint8_t kc;
    uint8_t mods; /* modifiers in the report where kc went down */
} th_press_t;

typedef struct {
    th_press_t presses[16];
    size_t n;
    uint8_t prev_bm[32];
} th_log_t;

static uint8_t g_pressed[96];

static void th_scan(th_log_t *log) {
    fw_hid_report_t hid;
    fw_qmk_process_scan(g_pressed, ANSI_KEYS, g_now, &hid);
    fw_hid_report_t q;
    while (fw_qmk_pop_hid_report(&q)) {
        for (uint16_t u = 1U; u < 0xE0U; u++) {
            bool was = (log->prev_bm[u >> 3] & (1U << (u & 7U))) != 0U;
            bool now = (q.nkro_bitmap[u >> 3] & (1U << (u & 7U))) != 0U;
            if (now && !was) {
                assert(log->n < sizeof(log->presses) / sizeof(log->presses[0]));
                log->presses[log->n].kc = (uint8_t)u;
                log->presses[log->n].mods = q.modifiers;
                log->n++;
            }
        }
        memcpy(log->prev_bm, q.nkro_bitmap, sizeof(log->prev_bm));
    }
}

typedef struct {
    uint16_t key;
    bool down;
    uint16_t after_ms; /* time since the previous step */
} th_step_t;

/* Plays the steps after a long idle (so neither the tapping term nor Flow Tap carries over), scanning
 * every 10 ms so time-based settling happens as on the keyboard, then idles until everything settles. */
static void th_play(const th_step_t *steps, size_t n, th_log_t *log) {
    memset(log, 0, sizeof(*log));
    memset(g_pressed, 0, sizeof(g_pressed));
    g_now += 1000U;
    th_scan(log);
    fw_qmk_clear_hid_queue();
    memset(log, 0, sizeof(*log));
    for (size_t i = 0; i < n; i++) {
        uint32_t at = g_now + steps[i].after_ms;
        while (g_now + 10U < at) {
            g_now += 10U;
            th_scan(log);
        }
        g_now = at;
        g_pressed[steps[i].key] = steps[i].down ? 1U : 0U;
        th_scan(log);
    }
    for (int i = 0; i < 50; i++) {
        g_now += 10U;
        th_scan(log);
    }
}

static void th_expect(const th_log_t *log, const th_press_t *expected, size_t n, const char *what) {
    bool ok = log->n == n;
    for (size_t i = 0; ok && i < n; i++)
        ok = log->presses[i].kc == expected[i].kc && log->presses[i].mods == expected[i].mods;
    if (!ok) {
        fprintf(stderr, "tap-hold: %s: got", what);
        for (size_t i = 0; i < log->n; i++)
            fprintf(stderr, " %02X/%02X", log->presses[i].kc, log->presses[i].mods);
        fprintf(stderr, ", want");
        for (size_t i = 0; i < n; i++)
            fprintf(stderr, " %02X/%02X", expected[i].kc, expected[i].mods);
        fprintf(stderr, "\n");
    }
    assert(ok);
}

#define EXPECT(log, what, ...)                                                                                         \
    do {                                                                                                               \
        const th_press_t want_[] = {__VA_ARGS__};                                                                      \
        th_expect((log), want_, sizeof(want_) / sizeof(want_[0]), (what));                                             \
    } while (0)

/* F down, J down, J up, F up, all inside the 200 ms tapping term (opposite hands). */
static const th_step_t NESTED_OPPOSITE[] = {
    {KEY_F, true, 0U}, {KEY_J, true, 30U}, {KEY_J, false, 30U}, {KEY_F, false, 30U}};
/* F down, D down, D up, F up, inside the tapping term (same hand). */
static const th_step_t NESTED_SAME_HAND[] = {
    {KEY_F, true, 0U}, {KEY_D, true, 30U}, {KEY_D, false, 30U}, {KEY_F, false, 30U}};
/* F down, D down, F up, D up: a same-hand roll. */
static const th_step_t ROLL_SAME_HAND[] = {
    {KEY_F, true, 0U}, {KEY_D, true, 30U}, {KEY_F, false, 30U}, {KEY_D, false, 30U}};
/* F down, J down, F up while J still down (opposite-hand roll, nothing released inside F's press). */
static const th_step_t ROLL_OPPOSITE[] = {
    {KEY_F, true, 0U}, {KEY_J, true, 30U}, {KEY_F, false, 30U}, {KEY_J, false, 30U}};
/* F held past the tapping term, then J tapped. */
static const th_step_t HOLD_THEN_J[] = {
    {KEY_F, true, 0U}, {KEY_J, true, 250U}, {KEY_J, false, 30U}, {KEY_F, false, 30U}};
#define PLAY(steps, log) th_play((steps), sizeof(steps) / sizeof((steps)[0]), (log))

static void test_style_settings_protocol(void) {
    /* Query (0xFE 0x09) lists 28 and 29 after 27, then the 0xFFFF terminator. */
    uint8_t req[FW_QMK_VIAL_RAW_EPSIZE] = {0xFEU, 0x09U, 27U, 0U};
    const uint8_t *rsp = th_raw(req);
    assert(rsp[0] == 28U && rsp[1] == 0U);
    assert(rsp[2] == 29U && rsp[3] == 0U);
    assert(rsp[4] == 0xFFU && rsp[5] == 0xFFU);

    /* Fresh settings: both styles follow the global settings. */
    assert(th_qs_get(QSID_LT) == STYLE_GLOBAL);
    assert(th_qs_get(QSID_MT) == STYLE_GLOBAL);

    /* Every style round-trips; each type keeps its own value. */
    for (uint8_t s = 0U; s < 4U; s++) {
        assert(th_qs_set(QSID_LT, s) == 0U);
        assert(th_qs_set(QSID_MT, (uint8_t)(3U - s)) == 0U);
        assert(th_qs_get(QSID_LT) == s);
        assert(th_qs_get(QSID_MT) == 3U - s);
    }

    /* Out-of-range styles are refused and change nothing. */
    assert(th_qs_set(QSID_LT, STYLE_HOME_ROW) == 0U);
    assert(th_qs_set(QSID_MT, STYLE_HOLD_ON_OTHER_KEY) == 0U);
    assert(th_qs_set(QSID_LT, 4U) != 0U);
    assert(th_qs_set(QSID_MT, 0xFFU) != 0U);
    assert(th_qs_get(QSID_LT) == STYLE_HOME_ROW);
    assert(th_qs_get(QSID_MT) == STYLE_HOLD_ON_OTHER_KEY);

    /* The global tapping flags that share the same byte stay independent in both directions. */
    assert(th_qs_get(QSID_PERM) == 0U && th_qs_get(QSID_HOOKP) == 0U && th_qs_get(QSID_CHORD) == 0U);
    assert(th_qs_set(QSID_PERM, 1U) == 0U && th_qs_set(QSID_CHORD, 1U) == 0U);
    assert(th_qs_get(QSID_LT) == STYLE_HOME_ROW && th_qs_get(QSID_MT) == STYLE_HOLD_ON_OTHER_KEY);
    assert(th_qs_set(QSID_LT, STYLE_TAP_PREFERRED) == 0U);
    assert(th_qs_get(QSID_PERM) == 1U && th_qs_get(QSID_HOOKP) == 0U && th_qs_get(QSID_CHORD) == 1U);

    /* Styles survive a power cycle, and so does the keymap stored after the settings. */
    th_set_keycode(0U, 3U, 4U, LSFT_T_F);
    g_now += 1000U;
    assert(fw_qmk_poll_eeprom_flush(g_now, 500U, true));
    assert(fw_lfs_host_unmount_and_remount() == 0);
    g_now += 100U;
    th_init();
    assert(th_qs_get(QSID_LT) == STYLE_TAP_PREFERRED);
    assert(th_qs_get(QSID_MT) == STYLE_HOLD_ON_OTHER_KEY);
    assert(th_qs_get(QSID_PERM) == 1U && th_qs_get(QSID_CHORD) == 1U);
    assert(th_get_keycode(0U, 3U, 4U) == LSFT_T_F);

    /* Back to everything off for the behavior tests. */
    assert(th_qs_set(QSID_PERM, 0U) == 0U && th_qs_set(QSID_HOOKP, 0U) == 0U && th_qs_set(QSID_CHORD, 0U) == 0U);
    assert(th_qs_set(QSID_FLOW, 0U) == 0U);
    assert(th_qs_set(QSID_LT, STYLE_GLOBAL) == 0U && th_qs_set(QSID_MT, STYLE_GLOBAL) == 0U);
}

static void test_layer_tap_styles(void) {
    th_log_t log;
    th_set_keycode(0U, 3U, 4U, LT1_F);
    th_set_keycode(1U, 3U, 7U, HID_1); /* J on layer 1 types '1' */

    /* Style 0 with every global flag off: a nested tap inside the term is two taps. */
    PLAY(NESTED_OPPOSITE, &log);
    EXPECT(&log, "LT global, nested", {HID_F, 0U}, {HID_J, 0U});

    /* Style 1: pressing another key makes LT a hold right away. */
    assert(th_qs_set(QSID_LT, STYLE_HOLD_ON_OTHER_KEY) == 0U);
    PLAY(NESTED_OPPOSITE, &log);
    EXPECT(&log, "LT hold-on-other-key, nested", {HID_1, 0U});
    PLAY(ROLL_OPPOSITE, &log);
    EXPECT(&log, "LT hold-on-other-key, roll", {HID_1, 0U});

    /* Style 2: an opposite-hand key tapped inside LT's press is a hold (permissive hold)... */
    assert(th_qs_set(QSID_LT, STYLE_HOME_ROW) == 0U);
    PLAY(NESTED_OPPOSITE, &log);
    EXPECT(&log, "LT home-row, nested opposite", {HID_1, 0U});
    /* ...a roll into the next key stays a tap. */
    PLAY(ROLL_OPPOSITE, &log);
    EXPECT(&log, "LT home-row, roll opposite", {HID_F, 0U}, {HID_J, 0U});

    /* Style 3: only the tapping term decides. */
    assert(th_qs_set(QSID_LT, STYLE_TAP_PREFERRED) == 0U);
    PLAY(NESTED_OPPOSITE, &log);
    EXPECT(&log, "LT tap-preferred, nested", {HID_F, 0U}, {HID_J, 0U});
    PLAY(HOLD_THEN_J, &log);
    EXPECT(&log, "LT tap-preferred, held past term", {HID_1, 0U});

    /* Style 3 overrides a global flag that would otherwise make it a hold. */
    assert(th_qs_set(QSID_HOOKP, 1U) == 0U);
    PLAY(NESTED_OPPOSITE, &log);
    EXPECT(&log, "LT tap-preferred over global hold-on-other-key", {HID_F, 0U}, {HID_J, 0U});
    /* Style 0 follows that global flag. */
    assert(th_qs_set(QSID_LT, STYLE_GLOBAL) == 0U);
    PLAY(NESTED_OPPOSITE, &log);
    EXPECT(&log, "LT global hold-on-other-key", {HID_1, 0U});
    assert(th_qs_set(QSID_HOOKP, 0U) == 0U);
}

static void test_mod_tap_styles(void) {
    th_log_t log;
    th_set_keycode(0U, 3U, 4U, LSFT_T_F);

    /* Style 2 (home-row): rolling or nesting a same-hand key stays a tap... */
    assert(th_qs_set(QSID_MT, STYLE_HOME_ROW) == 0U);
    PLAY(ROLL_SAME_HAND, &log);
    EXPECT(&log, "MT home-row, same-hand roll", {HID_F, 0U}, {HID_D, 0U});
    PLAY(NESTED_SAME_HAND, &log);
    EXPECT(&log, "MT home-row, same-hand nested", {HID_F, 0U}, {HID_D, 0U});
    /* ...holding it while tapping an opposite-hand key is Shift. */
    PLAY(NESTED_OPPOSITE, &log);
    EXPECT(&log, "MT home-row, opposite nested", {HID_J, MOD_LSFT});
    /* A same-hand key after the tapping term is still a hold: the term always wins. */
    {
        static const th_step_t hold_then_d[] = {
            {KEY_F, true, 0U}, {KEY_D, true, 250U}, {KEY_D, false, 30U}, {KEY_F, false, 30U}};
        PLAY(hold_then_d, &log);
        EXPECT(&log, "MT home-row, held past term + same hand", {HID_D, MOD_LSFT});
    }

    /* Style 1: any other key, same hand included, makes it Shift on press. */
    assert(th_qs_set(QSID_MT, STYLE_HOLD_ON_OTHER_KEY) == 0U);
    PLAY(ROLL_SAME_HAND, &log);
    EXPECT(&log, "MT hold-on-other-key, same-hand roll", {HID_D, MOD_LSFT});

    /* Style 3: opposite-hand nested inside the term is still two taps. */
    assert(th_qs_set(QSID_MT, STYLE_TAP_PREFERRED) == 0U);
    PLAY(NESTED_OPPOSITE, &log);
    EXPECT(&log, "MT tap-preferred, nested", {HID_F, 0U}, {HID_J, 0U});
    PLAY(HOLD_THEN_J, &log);
    EXPECT(&log, "MT tap-preferred, held past term", {HID_J, MOD_LSFT});
    /* Style 3 overrides global permissive hold too. */
    assert(th_qs_set(QSID_PERM, 1U) == 0U);
    PLAY(NESTED_OPPOSITE, &log);
    EXPECT(&log, "MT tap-preferred over global permissive", {HID_F, 0U}, {HID_J, 0U});
    assert(th_qs_set(QSID_PERM, 0U) == 0U);

    /* Styles are per type: an LT style does not change Mod-Tap keys. */
    assert(th_qs_set(QSID_MT, STYLE_GLOBAL) == 0U);
    assert(th_qs_set(QSID_LT, STYLE_HOLD_ON_OTHER_KEY) == 0U);
    PLAY(ROLL_SAME_HAND, &log);
    EXPECT(&log, "MT global while LT is hold-on-other-key", {HID_F, 0U}, {HID_D, 0U});
    /* And a global home-row setup (permissive + chordal) still applies to style 0. */
    assert(th_qs_set(QSID_PERM, 1U) == 0U && th_qs_set(QSID_CHORD, 1U) == 0U);
    PLAY(NESTED_SAME_HAND, &log);
    EXPECT(&log, "MT global permissive+chordal, same hand", {HID_F, 0U}, {HID_D, 0U});
    PLAY(NESTED_OPPOSITE, &log);
    EXPECT(&log, "MT global permissive+chordal, opposite", {HID_J, MOD_LSFT});
    assert(th_qs_set(QSID_PERM, 0U) == 0U && th_qs_set(QSID_CHORD, 0U) == 0U);
    assert(th_qs_set(QSID_LT, STYLE_GLOBAL) == 0U);
}

static fw_runtime_t g_rt;

static void th_runtime_init(uint32_t profile0_default_layers) {
    fw_runtime_init(&g_rt);
    g_rt.qmk_enabled = 1U;
    g_rt.num_profiles = 2U;
    g_rt.profiles[0].default_layer_bitfield = profile0_default_layers;
    g_rt.profiles[1].default_layer_bitfield = 1U << 2;
    assert(fw_runtime_set_active_profile(&g_rt, 0U) == 0);
}

static uint32_t th_default_layers(void) {
    fw_qmk_state_t qs;
    fw_qmk_get_state(&qs);
    return qs.default_layer_state;
}

/* Which layer's binding F1 types from right now. */
static uint8_t th_f1_source_layer(void) {
    uint8_t src = 0xFFU;
    (void)fw_qmk_resolve_key(KEY_F1, &src);
    return src;
}

/* The host picks the base layer per platform (FW_CMD_SET_LAYER_OVERRIDE). Re-sending the active
 * profile or the profile settings, or cycling profiles, must not undo that choice. */
static void test_layer_override_outlives_profile_changes(void) {
    th_set_keycode(0U, 0U, 1U, 0x003AU); /* F1 types KC_F1 on layer 0 */
    th_set_keycode(1U, 0U, 1U, 0x003BU); /* ...and KC_F2 on layer 1 */
    th_set_keycode(2U, 0U, 1U, 0x003CU); /* ...and KC_F3 on layer 2 */
    th_runtime_init(1U << 1);            /* profile 0 defaults to layer 1 */
    assert(th_default_layers() == (1U << 1) && th_f1_source_layer() == 1U);

    assert(fw_runtime_set_layer_override(&g_rt, 0U) == 0);
    assert(th_default_layers() == 1U && th_f1_source_layer() == 0U);
    assert(fw_runtime_base_layer(&g_rt) == 0U);

    /* SET_ACTIVE_PROFILE (re-sent after a reconnect, or a different profile) keeps the override. */
    assert(fw_runtime_set_active_profile(&g_rt, 0U) == 0);
    assert(th_default_layers() == 1U);
    assert(fw_runtime_set_active_profile(&g_rt, 1U) == 0);
    assert(th_default_layers() == 1U);

    /* FILE_FROM_HOST profile settings keep it too. */
    uint8_t settings[32U + 2U * 8U] = {0};
    settings[16] = 2U;          /* two profiles */
    settings[32U + 4U] = 0x02U; /* profile 0 default layers: layer 1 */
    settings[40U + 4U] = 0x04U; /* profile 1 default layers: layer 2 */
    assert(fw_runtime_load_profile_settings(&g_rt, settings, sizeof(settings)) == 0);
    assert(th_default_layers() == 1U);

    /* Typing follows the override. */
    {
        th_log_t log;
        static const th_step_t tap_f1[] = {{KEY_F1, true, 0U}, {KEY_F1, false, 40U}};
        PLAY(tap_f1, &log);
        EXPECT(&log, "F1 under override 0", {0x3AU, 0U});
    }

    /* Switching the override moves the base layer; clearing it returns to the profile's (profile 1: layer 2). */
    assert(fw_runtime_set_layer_override(&g_rt, 1U) == 0);
    assert(th_default_layers() == (1U << 1));
    assert(fw_runtime_set_layer_override(&g_rt, 0xFFU) == 0);
    assert(th_default_layers() == (1U << 2) && th_f1_source_layer() == 2U);

    /* Out-of-range layers are refused and change nothing. */
    assert(fw_runtime_set_layer_override(&g_rt, 0U) == 0);
    assert(fw_runtime_set_layer_override(&g_rt, 16U) != 0);
    assert(th_default_layers() == 1U && fw_runtime_base_layer(&g_rt) == 0U);
    assert(fw_runtime_set_layer_override(&g_rt, 0xFFU) == 0);
}

/* Layer 1 picked as the base layer by the host's override, with KC_TRNS on it, falls through to
 * layer 0, including under a toggled layer that is transparent too. */
static void test_transparent_base_layer_falls_through(void) {
    th_set_keycode(0U, 0U, 1U, 0x7E14U); /* module action slot 0x14 on layer 0's F1 */
    th_set_keycode(1U, 0U, 1U, 0x0001U); /* KC_TRNS on layer 1 */
    th_set_keycode(4U, 0U, 1U, 0x0001U); /* KC_TRNS on layer 4 */
    th_set_keycode(1U, 0U, 2U, 0x5264U); /* TG(4) on layer 1's F2 */
    th_set_keycode(4U, 0U, 2U, 0x0001U); /* KC_TRNS on layer 4's F2 */
    th_runtime_init(1U);
    assert(fw_runtime_set_layer_override(&g_rt, 1U) == 0);
    assert(th_default_layers() == (1U << 1));

    uint8_t src = 0xFFU;
    assert(fw_qmk_resolve_key(KEY_F1, &src) == 0x7E14U && src == 0U);

    th_log_t log;
    uint32_t before = g_ctx.flux_event_count;
    static const th_step_t tap_f1[] = {{KEY_F1, true, 0U}, {KEY_F1, false, 40U}};
    PLAY(tap_f1, &log);
    assert(g_ctx.flux_event_count == before + 2U && g_ctx.last_flux_slot == 0x14U && !g_ctx.last_flux_pressed);
    assert(log.n == 0U); /* a module action never types anything */

    /* Toggle layer 4 on with TG(4): F1 still reaches layer 0 through layers 4 and 1. */
    static const th_step_t tap_f2[] = {{2U, true, 0U}, {2U, false, 40U}};
    PLAY(tap_f2, &log);
    fw_qmk_state_t qs;
    fw_qmk_get_state(&qs);
    assert((qs.layer_state & (1U << 4)) != 0U);
    assert(fw_qmk_resolve_key(KEY_F1, &src) == 0x7E14U && src == 0U);
    before = g_ctx.flux_event_count;
    PLAY(tap_f1, &log);
    assert(g_ctx.flux_event_count == before + 2U && g_ctx.last_flux_slot == 0x14U);

    /* TG(4) is transparent on layer 4, so it comes from layer 1 and toggles back off. */
    PLAY(tap_f2, &log);
    fw_qmk_get_state(&qs);
    assert((qs.layer_state & (1U << 4)) == 0U);
    assert(fw_runtime_set_layer_override(&g_rt, 0xFFU) == 0);
}

void test_fw_qmk_typing(void) {
    fw_lfs_host_reset_flash();
    assert(fw_lfs_host_format_and_mount() == 0);
    memset(&g_ctx, 0, sizeof(g_ctx));
    th_init();

    test_style_settings_protocol();
    test_layer_tap_styles();
    test_mod_tap_styles();
    test_layer_override_outlives_profile_changes();
    test_transparent_base_layer_falls_through();

    printf("fw_qmk typing tests passed.\n");
}
