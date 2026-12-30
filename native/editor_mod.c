/* The level editor's mod code: sets Mario's numbers, starts the game in the edited stage for Play,
   and provides Live Sync via Luma's permission-free `fs` service (live_pose.txt / live_cmd.txt)
   plus optional localhost UDP when `net.local` is granted.
   Built without a C runtime; see build-mod.bat. */
#include <stdint.h>
#include <luma.h>
#include <luma_fs.h>
#include <luma_input.h>
#include <luma_net.h>

int _fltused = 0;

typedef struct { float x, y, z; } Vec3f;

static const LumaCore* core = 0;
static const LumaMod* self_mod = 0;
static const LumaFsService* fs_svc = 0;
static const LumaInputInjectService* input_inj = 0;
static LumaInputInject inj_handle = 0;
static int eval_mode = 0;
static LumaInputGame inj_state = {0};
static int inj_frames_left = 0;
static const LumaNetLocalService* net = 0;
static LumaHandle live_sock = 0;
static uint16_t live_editor_port = 8766;
static int fs_write_busy = 0, fs_read_busy = 0;
static float platform_pace = 1.0f;
static float rail_accum = 0.0f;
static int rail_steps = 1, in_rail_hook = 0;

static const LumaFunction *fn_change_stage, *fn_create_file, *fn_load_file, *fn_save_busy, *fn_stage_name, *fn_scenario_no, *fn_swing, *fn_constant, *fn_clip_holder, *fn_base_matrix, *fn_shadow_matrix, *fn_get_left, *fn_add_left, *fn_coin_num, *fn_player_pos, *fn_player_vel, *fn_player_grav, *fn_player_rot, *fn_on_ground, *fn_is_dead, *fn_star_demo, *fn_cam_pos, *fn_cam_x, *fn_cam_y, *fn_cam_z, *fn_set_player_pos, *fn_rail_move;

#define SETTINGS_ROOM 65536
__declspec(dllexport) struct { char mark[16]; char text[SETTINGS_ROOM]; char end[16]; } settings = {"@LEVEL-SETTINGS", "", "@SETTINGS-END"};

static char stage[64];
static int32_t scenario = 1;
static uint8_t mario = 1; /* who plays: Mario, or Luigi */
static int32_t target_lives = 0; /* 0: game default */
static int retry_stage = 0, entered_stage = 0, lives_applied = 0;
static char music_of[64], music_from[64];
static char no_intro[40][64]; /* stages that begin at once */
static int no_intros = 0;
static int phase = 0; /* 0 wait for the title, 1 making a save, 2 loading it, 3 in the stage, 4 nothing to start */
static uint64_t frames = 0;

static int is_space(char c) { return c == ' ' || c == '\t' || c == '\r'; }
static const char* word(const char* p, const char* end, char* out, int most) {
    int n = 0;
    while (p < end && is_space(*p)) p++;
    while (p < end && !is_space(*p) && *p != '\n') { if (n < most - 1) out[n++] = *p; p++; }
    out[n] = 0;
    return p;
}
static int same(const char* a, const char* b) {
    while (*a && *a == *b) { a++; b++; }
    return *a == *b;
}
static double number(const char* s) {
    double value = 0, place = 0.1;
    int negative = *s == '-';
    if (negative) s++;
    while (*s >= '0' && *s <= '9') value = value * 10 + (*s++ - '0');
    if (*s == '.') for (s++; *s >= '0' && *s <= '9'; s++, place *= 0.1) value += (*s - '0') * place;
    return negative ? -value : value;
}

static int append_str(char* dst, int pos, int max, const char* s) {
    while (*s && pos < max - 1) dst[pos++] = *s++;
    dst[pos] = 0;
    return pos;
}
static int append_fixed2(char* dst, int pos, int max, float v) {
    if (v != v) v = 0.0f;
    if (v < -9999999.0f) v = -9999999.0f;
    if (v > 9999999.0f) v = 9999999.0f;
    int64_t scaled = (int64_t)(v * 100.0f + (v >= 0.0f ? 0.5f : -0.5f));
    if (scaled < 0) { if (pos < max - 1) dst[pos++] = '-'; scaled = -scaled; }
    int64_t whole = scaled / 100, frac = scaled % 100;
    char tmp[24];
    int n = 0;
    if (whole == 0) tmp[n++] = '0';
    else while (whole > 0 && n < 20) { tmp[n++] = (char)('0' + (whole % 10)); whole /= 10; }
    while (n > 0 && pos < max - 1) dst[pos++] = tmp[--n];
    if (pos < max - 3) {
        dst[pos++] = '.';
        dst[pos++] = (char)('0' + (frac / 10));
        dst[pos++] = (char)('0' + (frac % 10));
    }
    dst[pos] = 0;
    return pos;
}

static void apply_command(const char* p, const char* end) {
    char kind[16], a[64], b[32], c[32];
    p = word(p, end, kind, sizeof(kind));
    if (same(kind, "number") || same(kind, "luigi")) {
        p = word(p, end, a, sizeof(a));
        p = word(p, end, b, sizeof(b));
        p = word(p, end, c, sizeof(c));
        int32_t who = same(kind, "luigi"), index = (int32_t)number(b);
        const char* name = a;
        float value = (float)number(c);
        uint8_t done = 0;
        void* args[5] = {0, &who, (void*)&name, &index, &value};
        if (fn_constant) fn_constant->invoke(args, &done);
    } else if (same(kind, "tp") && fn_set_player_pos) {
        p = word(p, end, a, sizeof(a));
        p = word(p, end, b, sizeof(b));
        p = word(p, end, c, sizeof(c));
        Vec3f pos = {(float)number(a), (float)number(b), (float)number(c)};
        void* args[2] = {0, &pos};
        fn_set_player_pos->invoke(args, 0);
    } else if (same(kind, "lives") && fn_get_left && fn_add_left) {
        p = word(p, end, a, sizeof(a));
        int32_t want = (int32_t)number(a), cur = 0;
        if (want >= 1 && want <= 99) {
            fn_get_left->invoke(0, &cur);
            int32_t diff = want - cur;
            if (diff != 0) { void* la[2] = {0, &diff}; fn_add_left->invoke(la, 0); }
        }
    } else if (same(kind, "stage") && fn_change_stage) {
        p = word(p, end, a, sizeof(a));
        p = word(p, end, b, sizeof(b));
        int32_t sc = (int32_t)number(b);
        if (a[0] && sc >= 1) {
            const char* name = a;
            void* ca[3] = {0, (void*)&name, &sc};
            fn_change_stage->invoke(ca, 0);
        }
    } else if (same(kind, "pace")) {
        p = word(p, end, a, sizeof(a));
        float mult = (float)number(a);
        if (mult < 0.0f) mult = 0.0f;
        if (mult > 8.0f) mult = 8.0f;
        platform_pace = mult;
    } else if (same(kind, "eval")) {
        p = word(p, end, a, sizeof(a));
        int want = (int)number(a) != 0;
        if (want && !eval_mode) {
            if (!input_inj && core && core->service)
                input_inj = (const LumaInputInjectService*)core->service(self_mod, LUMA_INPUT_INJECT_NAME, LUMA_INPUT_INJECT_MAJOR, LUMA_INPUT_INJECT_MINOR);
            if (input_inj && input_inj->begin && input_inj->begin(self_mod, 0, &inj_handle) == LUMA_OK) eval_mode = 1;
        } else if (!want && eval_mode) {
            if (input_inj && input_inj->end && inj_handle) input_inj->end(self_mod, inj_handle);
            inj_handle = 0;
            inj_frames_left = 0;
            eval_mode = 0;
        }
    } else if (same(kind, "inp") && eval_mode && input_inj && input_inj->set && inj_handle) {
        char d[16], e[16];
        p = word(p, end, a, sizeof(a));
        p = word(p, end, b, sizeof(b));
        p = word(p, end, c, sizeof(c));
        p = word(p, end, d, sizeof(d));
        p = word(p, end, e, sizeof(e));
        inj_state.size = sizeof(LumaInputGame);
        inj_state.stick_x = (float)number(a);
        inj_state.stick_y = (float)number(b);
        inj_state.buttons = (uint32_t)(int32_t)number(c) & LUMA_INPUT_BUTTONS_ALL;
        inj_state.pointer_x = 0.0f;
        inj_state.pointer_y = 0.0f;
        inj_state.pointer_on = 0;
        inj_state.shake = (uint8_t)((int)number(d) != 0);
        inj_frames_left = (int)number(e);
        if (inj_frames_left < 1) inj_frames_left = 1;
        if (inj_frames_left > 120) inj_frames_left = 120;
        input_inj->set(self_mod, inj_handle, &inj_state);
    } else if (same(kind, "reset") && fn_change_stage) {
        p = word(p, end, a, sizeof(a));
        p = word(p, end, b, sizeof(b));
        int32_t sc = (int32_t)number(b);
        inj_frames_left = 0;
        if (a[0] && sc >= 1) {
            const char* name = a;
            void* ca[3] = {0, (void*)&name, &sc};
            fn_change_stage->invoke(ca, 0);
        }
    }
}

static void run_commands(const char* buf, int64_t len) {
    const char *p = buf, *end = buf + len;
    while (p < end) {
        const char* nl = p;
        while (nl < end && *nl != '\n') nl++;
        if (nl > p) apply_command(p, nl);
        p = nl + 1;
    }
}

static void on_fs_write(void* user, const LumaEvent* ev) { (void)user; (void)ev; fs_write_busy = 0; }
static void on_fs_remove(void* user, const LumaEvent* ev) { (void)user; (void)ev; }
static void on_fs_read(void* user, const LumaEvent* ev) {
    (void)user;
    fs_read_busy = 0;
    if (!fs_svc || !ev || ev->kind != LUMA_FS_EVENT_READ || ev->status != LUMA_OK) return;
    char buf[512];
    int64_t got = fs_svc->take_read(self_mod, ev->handle, buf, sizeof(buf) - 1);
    if (got > 0) {
        buf[got] = 0;
        run_commands(buf, got);
        LumaHandle h = 0;
        fs_svc->remove(self_mod, "live_cmd.txt", on_fs_remove, 0, &h);
    }
}

static void on_live_udp(void* user, const LumaEvent* ev) {
    (void)user;
    if (!net || !live_sock || !ev || ev->kind != LUMA_NET_EVENT_DATAGRAM) return;
    char buf[512];
    for (int guard = 0; guard < 16; guard++) {
        int64_t got = net->take_datagram(self_mod, live_sock, buf, sizeof(buf) - 1, 0);
        if (got <= 0) break;
        buf[got] = 0;
        run_commands(buf, got);
    }
}

static int append_int(char* dst, int pos, int max, int64_t v) {
    if (v < 0) { if (pos < max - 1) dst[pos++] = '-'; v = -v; }
    char tmp[24];
    int n = 0;
    if (v == 0) tmp[n++] = '0';
    else while (v > 0 && n < 20) { tmp[n++] = (char)('0' + (v % 10)); v /= 10; }
    while (n > 0 && pos < max - 1) dst[pos++] = tmp[--n];
    dst[pos] = 0;
    return pos;
}

static void send_live_pose(const char* now) {
    if (!now || !now[0] || !fn_player_pos) return;
    if (!live_sock && (!fs_svc || fs_write_busy)) return;
    Vec3f* pos = 0;
    Vec3f* vel = 0;
    Vec3f* grav = 0;
    Vec3f* rot = 0;
    Vec3f cpos = {0, 0, 0}, cx = {1, 0, 0}, cy = {0, 1, 0}, cz = {0, 0, 1};
    uint8_t grounded = 0, dead = 0, star_demo = 0;
    int32_t sc = 1, lives = 0, coins = 0;
    fn_player_pos->invoke(0, &pos);
    if (!pos) return;
    if (fn_player_vel) fn_player_vel->invoke(0, &vel);
    if (fn_player_grav) fn_player_grav->invoke(0, &grav);
    if (fn_player_rot) fn_player_rot->invoke(0, &rot);
    if (fn_on_ground) fn_on_ground->invoke(0, &grounded);
    if (fn_is_dead) fn_is_dead->invoke(0, &dead);
    if (fn_star_demo) fn_star_demo->invoke(0, &star_demo);
    if (fn_scenario_no) fn_scenario_no->invoke(0, &sc);
    if (fn_get_left) fn_get_left->invoke(0, &lives);
    if (fn_coin_num) fn_coin_num->invoke(0, &coins);
    if (fn_cam_pos) fn_cam_pos->invoke(0, &cpos);
    if (fn_cam_x) fn_cam_x->invoke(0, &cx);
    if (fn_cam_y) fn_cam_y->invoke(0, &cy);
    if (fn_cam_z) fn_cam_z->invoke(0, &cz);
    char buf[640];
    int n = 0;
    /* Legacy P line for backward compatibility */
    n = append_str(buf, n, sizeof(buf), "P ");
    n = append_str(buf, n, sizeof(buf), now);
    n = append_str(buf, n, sizeof(buf), " ");
    n = append_fixed2(buf, n, sizeof(buf), pos->x);
    n = append_str(buf, n, sizeof(buf), " ");
    n = append_fixed2(buf, n, sizeof(buf), pos->y);
    n = append_str(buf, n, sizeof(buf), " ");
    n = append_fixed2(buf, n, sizeof(buf), pos->z);
    n = append_str(buf, n, sizeof(buf), " ");
    n = append_fixed2(buf, n, sizeof(buf), rot ? rot->x : 0.0f);
    n = append_str(buf, n, sizeof(buf), " ");
    n = append_fixed2(buf, n, sizeof(buf), rot ? rot->y : 0.0f);
    n = append_str(buf, n, sizeof(buf), " ");
    n = append_fixed2(buf, n, sizeof(buf), rot ? rot->z : 0.0f);
    n = append_str(buf, n, sizeof(buf), "\nT ");
    n = append_str(buf, n, sizeof(buf), now);
    n = append_str(buf, n, sizeof(buf), " "); n = append_int(buf, n, sizeof(buf), sc);
    n = append_str(buf, n, sizeof(buf), " "); n = append_int(buf, n, sizeof(buf), (int64_t)frames);
    n = append_str(buf, n, sizeof(buf), " "); n = append_fixed2(buf, n, sizeof(buf), pos->x);
    n = append_str(buf, n, sizeof(buf), " "); n = append_fixed2(buf, n, sizeof(buf), pos->y);
    n = append_str(buf, n, sizeof(buf), " "); n = append_fixed2(buf, n, sizeof(buf), pos->z);
    n = append_str(buf, n, sizeof(buf), " "); n = append_fixed2(buf, n, sizeof(buf), vel ? vel->x : 0.0f);
    n = append_str(buf, n, sizeof(buf), " "); n = append_fixed2(buf, n, sizeof(buf), vel ? vel->y : 0.0f);
    n = append_str(buf, n, sizeof(buf), " "); n = append_fixed2(buf, n, sizeof(buf), vel ? vel->z : 0.0f);
    n = append_str(buf, n, sizeof(buf), " "); n = append_fixed2(buf, n, sizeof(buf), grav ? grav->x : 0.0f);
    n = append_str(buf, n, sizeof(buf), " "); n = append_fixed2(buf, n, sizeof(buf), grav ? grav->y : -1.0f);
    n = append_str(buf, n, sizeof(buf), " "); n = append_fixed2(buf, n, sizeof(buf), grav ? grav->z : 0.0f);
    n = append_str(buf, n, sizeof(buf), " "); n = append_fixed2(buf, n, sizeof(buf), rot ? rot->x : 0.0f);
    n = append_str(buf, n, sizeof(buf), " "); n = append_fixed2(buf, n, sizeof(buf), rot ? rot->y : 0.0f);
    n = append_str(buf, n, sizeof(buf), " "); n = append_fixed2(buf, n, sizeof(buf), rot ? rot->z : 0.0f);
    n = append_str(buf, n, sizeof(buf), " "); n = append_int(buf, n, sizeof(buf), grounded ? 1 : 0);
    n = append_str(buf, n, sizeof(buf), " "); n = append_int(buf, n, sizeof(buf), lives);
    n = append_str(buf, n, sizeof(buf), " "); n = append_int(buf, n, sizeof(buf), coins);
    n = append_str(buf, n, sizeof(buf), " "); n = append_int(buf, n, sizeof(buf), dead ? 1 : 0);
    n = append_str(buf, n, sizeof(buf), " "); n = append_int(buf, n, sizeof(buf), star_demo ? 1 : 0);
    n = append_str(buf, n, sizeof(buf), " "); n = append_fixed2(buf, n, sizeof(buf), cpos.x);
    n = append_str(buf, n, sizeof(buf), " "); n = append_fixed2(buf, n, sizeof(buf), cpos.y);
    n = append_str(buf, n, sizeof(buf), " "); n = append_fixed2(buf, n, sizeof(buf), cpos.z);
    n = append_str(buf, n, sizeof(buf), " "); n = append_fixed2(buf, n, sizeof(buf), cx.x);
    n = append_str(buf, n, sizeof(buf), " "); n = append_fixed2(buf, n, sizeof(buf), cx.y);
    n = append_str(buf, n, sizeof(buf), " "); n = append_fixed2(buf, n, sizeof(buf), cx.z);
    n = append_str(buf, n, sizeof(buf), " "); n = append_fixed2(buf, n, sizeof(buf), cy.x);
    n = append_str(buf, n, sizeof(buf), " "); n = append_fixed2(buf, n, sizeof(buf), cy.y);
    n = append_str(buf, n, sizeof(buf), " "); n = append_fixed2(buf, n, sizeof(buf), cy.z);
    n = append_str(buf, n, sizeof(buf), " "); n = append_fixed2(buf, n, sizeof(buf), cz.x);
    n = append_str(buf, n, sizeof(buf), " "); n = append_fixed2(buf, n, sizeof(buf), cz.y);
    n = append_str(buf, n, sizeof(buf), " "); n = append_fixed2(buf, n, sizeof(buf), cz.z);
    n = append_str(buf, n, sizeof(buf), "\n");
    if (net && live_sock) net->send_to(self_mod, live_sock, "127.0.0.1", live_editor_port, buf, (uint64_t)n);
    if (fs_svc && !fs_write_busy) {
        LumaHandle h = 0;
        if (fs_svc->write(self_mod, "live_pose.txt", buf, (uint64_t)n, on_fs_write, 0, &h) >= 0) fs_write_busy = 1;
    }
}

static void read_settings(void) {
    const char *p = settings.text, *end = p;
    while (end < settings.text + SETTINGS_ROOM && *end) end++;
    while (p < end) {
        char kind[16], a[64], b[32], c[32];
        p = word(p, end, kind, sizeof(kind));
        if (same(kind, "stage")) {
            p = word(p, end, stage, sizeof(stage));
            p = word(p, end, b, sizeof(b));
            scenario = (int32_t)number(b);
            p = word(p, end, c, sizeof(c));
            mario = !same(c, "Luigi");
        } else if (same(kind, "music")) {
            p = word(p, end, music_of, sizeof(music_of));
            p = word(p, end, music_from, sizeof(music_from));
        } else if (same(kind, "lives")) {
            p = word(p, end, a, sizeof(a));
            target_lives = (int32_t)number(a);
        } else if (same(kind, "retry")) {
            p = word(p, end, a, sizeof(a));
            retry_stage = (int)number(a) != 0;
        } else if (same(kind, "skipintro")) {
            p = word(p, end, a, sizeof(a));
            if (no_intros < 40) { int i = 0; for (; a[i] && i < 63; i++) no_intro[no_intros][i] = a[i]; no_intro[no_intros++][i] = 0; }
        } else if (same(kind, "number") || same(kind, "luigi")) {
            p = word(p, end, a, sizeof(a));
            p = word(p, end, b, sizeof(b));
            p = word(p, end, c, sizeof(c));
            int32_t who = same(kind, "luigi"), index = (int32_t)number(b);
            const char* name = a;
            float value = (float)number(c);
            uint8_t done = 0;
            void* args[5] = {0, &who, (void*)&name, &index, &value};
            fn_constant->invoke(args, &done);
            if (!done) core->log(self_mod, "level editor: the game refused a number of the player's");
        }
        while (p < end && *p != '\n') p++;
        p++;
    }
}

static int busy(void) {
    uint8_t result = 1;
    fn_save_busy->invoke(0, &result);
    return result;
}

static int32_t on_rail_move(LumaCall* call, void* user) {
    (void)user;
    if (in_rail_hook || platform_pace == 1.0f) return 0;
    if (rail_steps <= 0) return 1; /* skip this frame (freeze or slow-motion) */
    if (rail_steps > 1 && fn_rail_move) {
        in_rail_hook = 1;
        for (int i = 1; i < rail_steps; i++) fn_rail_move->invoke(call->args, 0);
        in_rail_hook = 0;
    }
    return 0;
}

static int32_t on_frame(LumaCall* call, void* user) {
    (void)call; (void)user;
    frames++;
    if (eval_mode && input_inj && input_inj->set && inj_handle) {
        if (inj_frames_left > 0) {
            input_inj->set(self_mod, inj_handle, &inj_state);
            inj_frames_left--;
        } else {
            LumaInputGame neutral = {0};
            neutral.size = sizeof(LumaInputGame);
            input_inj->set(self_mod, inj_handle, &neutral);
        }
    }
    if (platform_pace != 1.0f) {
        rail_accum += platform_pace;
        rail_steps = (int)rail_accum;
        rail_accum -= (float)rail_steps;
    } else {
        rail_steps = 1;
        rail_accum = 0.0f;
    }
    const char* now = 0;
    fn_stage_name->invoke(0, &now);
    if (now && now[0] && !same(now, "Boot") && !same(now, "FileSelect")) {
        if ((frames % 3u) == 0) send_live_pose(now);
        if (fs_svc && !fs_read_busy && (frames % 6u) == 0) {
            LumaHandle h = 0;
            if (fs_svc->read(self_mod, "live_cmd.txt", on_fs_read, 0, &h) >= 0) fs_read_busy = 1;
        }
    }
    if (phase == 4) return 0;
    int32_t slot = 1;
    uint8_t yes = 1;
    if (phase == 0 && now && now[0] && !same(now, "Boot") && frames >= 30) {
        void* args[2] = {0, &slot};
        fn_create_file->invoke(args, 0);
        phase = 1;
    } else if (phase == 1 && !busy()) {
        void* args[3] = {0, &slot, &mario};
        fn_load_file->invoke(args, 0);
        phase = 2;
    } else if (phase == 2 && !busy()) {
        const char* name = stage;
        void* args[3] = {0, (void*)&name, &scenario};
        fn_change_stage->invoke(args, 0);
        phase = 3;
    } else if (phase == 3 && now && same(now, stage)) {
        void* args[2] = {0, &yes}; /* a new save has no spin yet */
        fn_swing->invoke(args, 0);
        entered_stage = 1;
        if (!lives_applied && target_lives > 0 && fn_get_left && fn_add_left) {
            int32_t cur = 0;
            fn_get_left->invoke(0, &cur);
            int32_t diff = target_lives - cur;
            if (diff != 0) { void* la[2] = {0, &diff}; fn_add_left->invoke(la, 0); }
            lives_applied = 1;
        }
    } else if (phase == 3 && retry_stage && entered_stage && now && now[0] && !same(now, stage) && fn_get_left && fn_add_left) {
        int32_t cur = 0;
        fn_get_left->invoke(0, &cur);
        if (cur <= 0) {
            int32_t want = target_lives > 0 ? target_lives : 4;
            int32_t diff = want - cur;
            void* la[2] = {0, &diff};
            fn_add_left->invoke(la, 0);
            const char* name = stage;
            void* ca[3] = {0, (void*)&name, &scenario};
            fn_change_stage->invoke(ca, 0);
            entered_stage = 0;
            lives_applied = 0;
        }
    }
    return 0;
}

/* The game asks for this name right before it makes each placed object: the last one in the log is the one that
   closed the game, if one does. */
static int32_t on_object(LumaCall* call, void* user) {
    static const char lead[] = "level editor: placing ";
    static char last[64];
    char line[sizeof(lead) + 64];
    const char* name = *(const char**)call->args[1];
    int n = 0, k = 0;
    (void)user;
    if (phase != 3 || !name || same(name, last)) return 0;
    while (lead[n]) { line[n] = lead[n]; n++; }
    while (name[k] && k < 63) { last[k] = line[n++] = name[k]; k++; }
    last[k] = line[n] = 0;
    core->log(self_mod, line);
    return 0;
}

static int32_t on_flat_shadow(LumaCall* call, void* user) {
    void *matrix = 0, *shadow = *(void**)call->result, *actor = *(void**)call->args[1];
    void* of[1] = {actor};
    void* args[2] = {shadow, &matrix};
    (void)user;
    if (!shadow || !actor) return 0;
    fn_base_matrix->invoke(of, &matrix);
    fn_shadow_matrix->invoke(args, 0);
    return 0;
}
static int32_t on_clip_area(LumaCall* call, void* user) {
    uint8_t there = 0;
    (void)user;
    fn_clip_holder->invoke(0, &there);
    if (there) return 0;
    *(uint8_t*)call->result = 0;
    return 1;
}
static int32_t on_appear_switch(LumaCall* call, void* user) {
    (void)user;
    if (call->args[0]) return 0;
    *(uint8_t*)call->result = 1;
    return 1;
}
/* The two questions of a stage that begins, both "no" when one tries again: the flight of the camera, the player's arrival. */
static int32_t on_intro(LumaCall* call, void* user) {
    const char* now = 0;
    (void)user;
    if (!no_intros || !fn_stage_name) return 0;
    fn_stage_name->invoke(0, &now);
    for (int i = 0; now && i < no_intros; i++) if (same(now, no_intro[i])) { *(uint8_t*)call->result = 0; return 1; }
    return 0;
}
static int32_t on_find_watcher(LumaCall* call, void* user) {
    (void)user;
    if (*(void**)call->args[1]) return 0;
    *(void**)call->result = 0;
    return 1;
}
static int32_t on_music(LumaCall* call, void* user) {
    static const char* other = music_from;
    static int32_t any = 1;
    const char** name = (const char**)call->args[2];
    (void)user;
    if (!music_of[0] || !*name || !same(*name, music_of)) return 0;
    *name = other;
    *(int32_t*)call->args[3] = any;
    return 0;
}
static int32_t on_music_place(LumaCall* call, void* user) {
    const char* now = 0;
    (void)call; (void)user;
    if (!music_of[0]) return 0;
    fn_stage_name->invoke(0, &now);
    return now && same(now, music_of);
}

static int32_t start(const LumaCore* given, const LumaMod* mod) {
    core = given;
    self_mod = mod;
    read_settings();
    if (!stage[0]) phase = 4;
    if (core && core->service) {
        fs_svc = (const LumaFsService*)core->service(self_mod, LUMA_FS_NAME, LUMA_FS_MAJOR, LUMA_FS_MINOR);
        net = (const LumaNetLocalService*)core->service(self_mod, LUMA_NET_LOCAL_NAME, LUMA_NET_LOCAL_MAJOR, 1u);
        if (net && net->udp_open) {
            if (net->udp_open(self_mod, 8767, 0, on_live_udp, 0, &live_sock) != LUMA_OK) {
                net->udp_open(self_mod, 0, 0, on_live_udp, 0, &live_sock);
            }
        }
    }
    return 0;
}

static const LumaImport imports[] = {
    LUMA_FUNCTION(fn_change_stage, "MR::requestChangeStageInGameMoving", "void(const char *, s32)"),
    LUMA_FUNCTION(fn_create_file, "GameSequenceFunction::startCreateUserFileSequence", "void(int)"),
    LUMA_FUNCTION(fn_load_file, "GameSequenceFunction::startGameDataLoadSequence", "void(int, bool)"),
    LUMA_FUNCTION(fn_save_busy, "GameSequenceFunction::isActiveSaveDataHandleSequence", "bool()"),
    LUMA_FUNCTION(fn_stage_name, "MR::getCurrentStageName", "const char *()"),
    LUMA_FUNCTION(fn_scenario_no, "MR::getCurrentScenarioNo", "s32()"),
    LUMA_FUNCTION(fn_swing, "MR::setPlayerSwingPermission", "void(bool)"),
    LUMA_FUNCTION(fn_get_left, "GameDataFunction::getPlayerLeft", "s32()"),
    LUMA_FUNCTION(fn_add_left, "GameDataFunction::addPlayerLeft", "void(int)"),
    LUMA_FUNCTION(fn_coin_num, "MR::getCoinNum", "s32()"),
    LUMA_FUNCTION(fn_player_pos, "MR::getPlayerPos", "Vec3f *()"),
    LUMA_FUNCTION(fn_player_vel, "MR::getPlayerVelocity", "Vec3f *()"),
    LUMA_FUNCTION(fn_player_grav, "MR::getPlayerGravity", "const Vec3f *()"),
    LUMA_FUNCTION(fn_player_rot, "MR::getPlayerRotate", "Vec3f *()"),
    LUMA_FUNCTION(fn_on_ground, "MR::isOnGroundPlayer", "bool()"),
    LUMA_FUNCTION(fn_is_dead, "MR::isPlayerDead", "bool()"),
    LUMA_FUNCTION(fn_star_demo, "MR::isPowerStarGetDemoActive", "bool()"),
    LUMA_FUNCTION(fn_cam_pos, "MR::getCamPos", "const Vec3f()"),
    LUMA_FUNCTION(fn_cam_x, "MR::getCamXdir", "Vec3f()"),
    LUMA_FUNCTION(fn_cam_y, "MR::getCamYdir", "Vec3f()"),
    LUMA_FUNCTION(fn_cam_z, "MR::getCamZdir", "Vec3f()"),
    LUMA_FUNCTION(fn_set_player_pos, "MR::setPlayerPos", "void(const Vec3f &)"),
    LUMA_FUNCTION(fn_rail_move, "RailRider::move", "void()"),
    LUMA_FUNCTION(fn_constant, "setMarioConstant", "bool(s32, const char *, s32, f32)"),
    LUMA_FUNCTION(fn_clip_holder, "MR::isExistClipAreaHolder", "bool()"),
    LUMA_FUNCTION(fn_base_matrix, "LiveActor::getBaseMtx", "MtxPtr() const"),
    LUMA_FUNCTION(fn_shadow_matrix, "ShadowVolumeFlatModel::setBaseMatrixPtr", "void(MtxPtr)"),
    LUMA_HOOK_ON("ActorShadow::createShadowVolumeFlatModelFromCSV", "ShadowVolumeFlatModel *(LiveActor *, const TableIter &)", LUMA_AFTER, on_flat_shadow),
    LUMA_HOOK_ON("MR::isInClipArea", "bool(const Vec3f &, f32)", LUMA_BEFORE, on_clip_area),
    LUMA_HOOK_ON("StageSwitchCtrl::isOnSwitchAppear", "bool() const", LUMA_BEFORE, on_appear_switch),
    LUMA_HOOK_ON("SwitchWatcherHolder::findSwitchWatcher", "SwitchWatcher *(const StageSwitchCtrl *)", LUMA_BEFORE, on_find_watcher),
    LUMA_HOOK_ON("MR::startStageBGMFromStageName", "SoundHandle *(const char *, const char *, s32)", LUMA_BEFORE, on_music),
    LUMA_HOOK_ON("ChangeBgmCube::movement", "void()", LUMA_BEFORE, on_music_place),
    LUMA_HOOK_ON("GameScene::isValidScenarioOpeningCamera", "bool() const", LUMA_BEFORE, on_intro),
    LUMA_HOOK_ON("MR::isBeginScenarioStarter", "bool()", LUMA_BEFORE, on_intro),
    LUMA_HOOK_ON("GameSystem::update", "void()", LUMA_AFTER, on_frame),
    LUMA_HOOK_ON("RailRider::move", "void()", LUMA_BEFORE, on_rail_move),
    LUMA_HOOK_ON("MR::getJapaneseObjectName", "const char *(const char *)", LUMA_BEFORE, on_object),
};

__declspec(dllexport) const LumaModInfo luma_mod = {
    sizeof(LumaModInfo), LUMA_API, imports, sizeof(imports) / sizeof(imports[0]), start, 0, 0, 0, 0, 0, 0, 0, 0, 0};
