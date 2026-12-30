/* Persistent, low-latency Windows process memory daemon for Live Sync (sms.exe & sm64coopdx.exe).
   Line-delimited stdin/stdout protocol:
     read   <exeName> <ptrRvaHex> <fieldOffHex> <sizeBytes>  -> "OK <hex>" or "ERR <code>"
     write  <exeName> <ptrRvaHex> <fieldOffHex> <hexBytes>   -> "OK"       or "ERR <code>"
     scan   <exeName> <hexPattern>                           -> "OK <addrHex>" or "ERR <code>"
     sread  <exeName> <offHex> <sizeBytes>                   -> "OK <hex>" or "ERR <code>"
     swrite <exeName> <offHex> <hexBytes>                    -> "OK"       or "ERR <code>"
     alloc  <exeName> <sizeBytes>                            -> "OK <addrHex> <moduleBaseHex>": a new executable page
     match  <exeName> <addrHex> <hexBytes>                   -> "OK" if memory holds exactly these bytes
     poke   <exeName> <addrHex> <hexBytes>                   -> "OK": writes code or data, whatever its protection
     freeze <exeName> <1|0>                                  -> "OK": pauses / resumes the whole process
     <exeName> may be name.exe@pid, for one process among several of the same name.
     quit                                                    -> exits cleanly (and resumes a paused process) */
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <tlhelp32.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static char cached_exe[128] = "";
static DWORD cached_pid = 0;
static uintptr_t cached_base = 0;
static uintptr_t cached_scan = 0;
static HANDLE cached_proc = NULL;

static void reset_cache(void) {
    if (cached_proc) { CloseHandle(cached_proc); cached_proc = NULL; }
    cached_pid = 0;
    cached_base = 0;
    cached_scan = 0;
    cached_exe[0] = 0;
}

static DWORD find_pid(const char* name) {
    HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    if (snap == INVALID_HANDLE_VALUE) return 0;
    PROCESSENTRY32 pe;
    pe.dwSize = sizeof(pe);
    DWORD pid = 0;
    if (Process32First(snap, &pe)) {
        do {
            if (_stricmp(pe.szExeFile, name) == 0) { pid = pe.th32ProcessID; break; }
        } while (Process32Next(snap, &pe));
    }
    CloseHandle(snap);
    return pid;
}

static uintptr_t find_base(DWORD pid, const char* name) {
    HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPMODULE | TH32CS_SNAPMODULE32, pid);
    if (snap == INVALID_HANDLE_VALUE) return 0;
    MODULEENTRY32 me;
    me.dwSize = sizeof(me);
    uintptr_t base = 0;
    if (Module32First(snap, &me)) {
        do {
            if (_stricmp(me.szModule, name) == 0) { base = (uintptr_t)me.modBaseAddr; break; }
        } while (Module32Next(snap, &me));
    }
    CloseHandle(snap);
    return base;
}

/* Pausing keeps the game from running a half-written instruction. */
static HANDLE paused = NULL;
static int set_paused(int on) {
    typedef LONG (NTAPI *nt_fn)(HANDLE);
    if (on == (paused != NULL)) return 1;
    nt_fn fn = (nt_fn)(void*)GetProcAddress(GetModuleHandleA("ntdll.dll"), on ? "NtSuspendProcess" : "NtResumeProcess");
    HANDLE proc = on ? OpenProcess(PROCESS_SUSPEND_RESUME, FALSE, cached_pid) : paused;
    int ok = fn && proc && fn(proc) >= 0;
    if (on && ok) { paused = proc; return 1; }
    if (proc) CloseHandle(proc);
    if (!on) paused = NULL;
    return ok;
}

static int ensure_attached(const char* exe) {
    if (cached_proc && _stricmp(cached_exe, exe) == 0) {
        DWORD code = 0;
        if (GetExitCodeProcess(cached_proc, &code) && code == STILL_ACTIVE) return 1;
        reset_cache();
    } else if (cached_proc) {
        reset_cache();
    }
    char name[128];
    strncpy_s(name, sizeof(name), exe, _TRUNCATE);
    char* at = strchr(name, '@');
    if (at) *at = 0;
    DWORD pid = at ? (DWORD)strtoul(at + 1, NULL, 10) : find_pid(name);
    if (!pid) return 0;
    uintptr_t base = find_base(pid, name); /* 0 when that process is another program */
    if (!base) return 0;
    HANDLE proc = OpenProcess(PROCESS_VM_READ | PROCESS_VM_WRITE | PROCESS_VM_OPERATION | PROCESS_QUERY_INFORMATION, FALSE, pid);
    if (!proc) proc = OpenProcess(PROCESS_VM_READ | PROCESS_QUERY_INFORMATION, FALSE, pid);
    if (!proc) return 0;
    strncpy_s(cached_exe, sizeof(cached_exe), exe, _TRUNCATE);
    cached_pid = pid;
    cached_base = base;
    cached_scan = 0;
    cached_proc = proc;
    return 1;
}

static size_t parse_hex(const char* hex, unsigned char* out, size_t max_len) {
    size_t n = strlen(hex) / 2;
    if (n > max_len) n = max_len;
    for (size_t i = 0; i < n; i++) {
        char pair[3] = { hex[i * 2], hex[i * 2 + 1], 0 };
        out[i] = (unsigned char)strtoul(pair, NULL, 16);
    }
    return n;
}

static uintptr_t scan_memory(const unsigned char* pat, size_t pat_len) {
    if (!cached_proc || pat_len == 0) return 0;
    MEMORY_BASIC_INFORMATION mbi;
    uintptr_t addr = 0x10000;
    const size_t CHUNK = 1024 * 1024;
    unsigned char* buf = (unsigned char*)malloc(CHUNK + pat_len);
    if (!buf) return 0;
    uintptr_t found = 0;
    while (!found && VirtualQueryEx(cached_proc, (LPCVOID)addr, &mbi, sizeof(mbi)) == sizeof(mbi)) {
        uintptr_t base = (uintptr_t)mbi.BaseAddress;
        size_t size = mbi.RegionSize;
        if (mbi.State == MEM_COMMIT && (mbi.Protect & (PAGE_READWRITE | PAGE_EXECUTE_READWRITE)) && !(mbi.Protect & (PAGE_GUARD | PAGE_NOACCESS)) && size <= 128 * 1024 * 1024) {
            for (size_t off = 0; off < size && !found; off += CHUNK) {
                size_t to_read = size - off;
                if (to_read > CHUNK + pat_len - 1) to_read = CHUNK + pat_len - 1;
                SIZE_T got = 0;
                if (ReadProcessMemory(cached_proc, (LPCVOID)(base + off), buf, to_read, &got) && got >= pat_len) {
                    for (size_t i = 0; i + pat_len <= got; i += 4) {
                        if (buf[i] == pat[0] && memcmp(buf + i, pat, pat_len) == 0) {
                            found = base + off + i;
                            break;
                        }
                    }
                }
            }
        }
        uintptr_t next = base + size;
        if (next <= addr) break;
        addr = next;
    }
    free(buf);
    return found;
}

static void put_u32(unsigned char* p, uint32_t v) {
    p[0] = (unsigned char)(v & 0xff);
    p[1] = (unsigned char)((v >> 8) & 0xff);
    p[2] = (unsigned char)((v >> 16) & 0xff);
    p[3] = (unsigned char)((v >> 24) & 0xff);
}

/* Injects reversible runtime x86 hooks into walk_window.exe v1.3.9 for gravity, groundPace, and enemyPace.
   Never modifies walk_window.exe on disk; verifies exact target prologues before patching. */
static void do_tango_hook(int32_t grav_q8, int32_t ground_q8, int32_t enemy_q8, const char* kinds_hex) {
    const uintptr_t RVA_GRAV = 0x90ff70;
    const uintptr_t RVA_EXEC = 0x893230;
    unsigned char orig_grav[69], orig_exec[5];
    SIZE_T got = 0;
    if (!ReadProcessMemory(cached_proc, (LPCVOID)(cached_base + RVA_GRAV), orig_grav, sizeof(orig_grav), &got) || got != sizeof(orig_grav)) { puts("ERR read_grav"); return; }
    if (!ReadProcessMemory(cached_proc, (LPCVOID)(cached_base + RVA_EXEC), orig_exec, sizeof(orig_exec), &got) || got != sizeof(orig_exec)) { puts("ERR read_exec"); return; }
    /* Verify v1.3.9 prologues: ScaleGravityByCharFactor (55 8b ec 80 b9 03 07 00 00) and executePack (a1 f8 9b e2 11). */
    const unsigned char want_grav[9] = { 0x55, 0x8b, 0xec, 0x80, 0xb9, 0x03, 0x07, 0x00, 0x00 };
    const unsigned char want_exec[5] = { 0xa1, 0xf8, 0x9b, 0xe2, 0x11 };
    if (memcmp(orig_grav, want_grav, sizeof(want_grav)) != 0 || memcmp(orig_exec, want_exec, sizeof(want_exec)) != 0) {
        puts("ERR version_mismatch");
        return;
    }

    LPVOID remote_ptr = VirtualAllocEx(cached_proc, NULL, 4096, MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE);
    if (!remote_ptr) { puts("ERR alloc"); return; }
    uint32_t remote = (uint32_t)(uintptr_t)remote_ptr;

    unsigned char page[4096];
    memset(page, 0x90, sizeof(page));
    /* Data area at +0x000 */
    put_u32(page + 0x000, (uint32_t)grav_q8);
    put_u32(page + 0x004, (uint32_t)ground_q8);
    put_u32(page + 0x008, (uint32_t)enemy_q8);
    put_u32(page + 0x00c, 0); /* frame counter */
    put_u32(page + 0x010, 0); /* re-entrancy guard */
    memset(page + 0x020, 0, 328);
    parse_hex(kinds_hex, page + 0x020, 328);

    /* 1. Gravity trampoline at +0x200: copy 69-byte function, redirect its 3 returns to epilogue at +0x250. */
    memcpy(page + 0x200, orig_grav, sizeof(orig_grav));
    const size_t ret_offs[3] = { 0x12, 0x30, 0x41 };
    for (int i = 0; i < 3; i++) {
        size_t at = 0x200 + ret_offs[i];
        page[at] = 0xeb; /* jmp rel8 to 0x250 */
        page[at + 1] = (unsigned char)(0x250 - (at + 2));
        page[at + 2] = 0x90;
        page[at + 3] = 0x90;
    }
    /* Epilogue at +0x250: imul eax, [remote+0x000]; sar eax, 8; pop ebp; ret 4 */
    unsigned char* ep = page + 0x250;
    ep[0] = 0x0f; ep[1] = 0xaf; ep[2] = 0x05; put_u32(ep + 3, remote + 0x000);
    ep[7] = 0xc1; ep[8] = 0xf8; ep[9] = 0x08;
    ep[10] = 0x5d;
    ep[11] = 0xc2; ep[12] = 0x04; ep[13] = 0x00;

    /* 2. executePack original trampoline at +0x300: orig 5 bytes + jmp (base + RVA_EXEC + 5) */
    memcpy(page + 0x300, orig_exec, 5);
    page[0x305] = 0xe9;
    put_u32(page + 0x306, (uint32_t)((cached_base + RVA_EXEC + 5) - (remote + 0x30a)));

    /* 3. executePack pace hook at +0x320 (__thiscall: ecx = fBase_c*) */
    unsigned char* c = page + 0x320;
    size_t k = 0;
    /* cmp dword ptr [remote+0x010], 0; jne to_orig */
    c[k++] = 0x83; c[k++] = 0x3d; put_u32(c + k, remote + 0x010); k += 4; c[k++] = 0x00;
    c[k++] = 0x0f; c[k++] = 0x85; size_t j_orig1 = k; k += 4;
    /* movzx eax, word ptr [ecx+0x0c] */
    c[k++] = 0x0f; c[k++] = 0xb7; c[k++] = 0x41; c[k++] = 0x0c;
    /* cmp eax, 0xbf; jne not_player; inc dword ptr [remote+0x00c]; jmp to_orig */
    c[k++] = 0x3d; put_u32(c + k, 0xbf); k += 4;
    c[k++] = 0x75; c[k++] = 11; /* skip inc (6) + jmp rel32 (5) */
    c[k++] = 0xff; c[k++] = 0x05; put_u32(c + k, remote + 0x00c); k += 4;
    c[k++] = 0xe9; size_t j_orig2 = k; k += 4;
    /* not_player: cmp eax, 327; ja to_orig */
    c[k++] = 0x3d; put_u32(c + k, 327); k += 4;
    c[k++] = 0x0f; c[k++] = 0x87; size_t j_orig3 = k; k += 4;
    /* movzx edx, byte ptr [eax + remote + 0x020]; test edx, edx; je to_orig */
    c[k++] = 0x0f; c[k++] = 0xb6; c[k++] = 0x90; put_u32(c + k, remote + 0x020); k += 4;
    c[k++] = 0x85; c[k++] = 0xd2;
    c[k++] = 0x0f; c[k++] = 0x84; size_t j_orig4 = k; k += 4;
    /* mov eax, [remote + edx*4]  (edx=1 -> +0x004 ground_q8, edx=2 -> +0x008 enemy_q8) */
    c[k++] = 0x8b; c[k++] = 0x04; c[k++] = 0x95; put_u32(c + k, remote); k += 4;
    /* cmp eax, 256; je to_orig */
    c[k++] = 0x3d; put_u32(c + k, 256); k += 4;
    c[k++] = 0x0f; c[k++] = 0x84; size_t j_orig5 = k; k += 4;
    /* Compute steps: n = ((frame * rate) >> 8) - (((frame - 1) * rate) >> 8) */
    /* push ebx; push esi; push edi; mov esi, ecx; mov ebx, eax (rate) */
    c[k++] = 0x53; c[k++] = 0x56; c[k++] = 0x57;
    c[k++] = 0x8b; c[k++] = 0xf1; /* mov esi, ecx */
    c[k++] = 0x8b; c[k++] = 0xd8; /* mov ebx, eax */
    /* mov edx, [remote+0x00c] (frame); mov eax, edx; imul eax, ebx; shr eax, 8; mov edi, eax */
    c[k++] = 0x8b; c[k++] = 0x15; put_u32(c + k, remote + 0x00c); k += 4;
    c[k++] = 0x8b; c[k++] = 0xc2;
    c[k++] = 0x0f; c[k++] = 0xaf; c[k++] = 0xc3;
    c[k++] = 0xc1; c[k++] = 0xe8; c[k++] = 0x08;
    c[k++] = 0x8b; c[k++] = 0xf8; /* mov edi, eax */
    /* dec edx; imul edx, ebx; shr edx, 8; sub edi, edx */
    c[k++] = 0x4a;
    c[k++] = 0x0f; c[k++] = 0xaf; c[k++] = 0xd3;
    c[k++] = 0xc1; c[k++] = 0xea; c[k++] = 0x08;
    c[k++] = 0x2b; c[k++] = 0xfa; /* sub edi, edx (edi = steps) */
    /* cmp edi, 0; jg do_loop; mov eax, 1; pop edi; pop esi; pop ebx; ret */
    c[k++] = 0x83; c[k++] = 0xff; c[k++] = 0x00;
    c[k++] = 0x7f; c[k++] = 9;
    c[k++] = 0xb8; put_u32(c + k, 1); k += 4;
    c[k++] = 0x5f; c[k++] = 0x5e; c[k++] = 0x5b; c[k++] = 0xc3;
    /* do_loop: mov dword ptr [remote+0x010], 1 */
    c[k++] = 0xc7; c[k++] = 0x05; put_u32(c + k, remote + 0x010); k += 4; put_u32(c + k, 1); k += 4;
    /* loop_head: mov ecx, esi; call orig_exec (remote+0x300); dec edi; jnz loop_head */
    size_t loop_head = k;
    c[k++] = 0x8b; c[k++] = 0xce;
    c[k++] = 0xe8; put_u32(c + k, (uint32_t)((remote + 0x300) - (remote + 0x320 + k + 4))); k += 4;
    c[k++] = 0x4f;
    c[k++] = 0x75; c[k++] = (unsigned char)(loop_head - (k + 1));
    /* mov dword ptr [remote+0x010], 0; pop edi; pop esi; pop ebx; ret */
    c[k++] = 0xc7; c[k++] = 0x05; put_u32(c + k, remote + 0x010); k += 4; put_u32(c + k, 0); k += 4;
    c[k++] = 0x5f; c[k++] = 0x5e; c[k++] = 0x5b; c[k++] = 0xc3;

    /* Patch all jumps to orig_exec (remote + 0x300) */
    size_t j_list[5] = { j_orig1, j_orig2, j_orig3, j_orig4, j_orig5 };
    for (int i = 0; i < 5; i++) {
        put_u32(c + j_list[i], (uint32_t)((remote + 0x300) - (remote + 0x320 + j_list[i] + 4)));
    }

    if (!WriteProcessMemory(cached_proc, remote_ptr, page, sizeof(page), &got) || got != sizeof(page)) { puts("ERR write_page"); return; }

    /* Install 5-byte JMPs into walk_window.exe .text (in-memory only). */
    DWORD oldProt = 0;
    if (grav_q8 != 256) {
        unsigned char jmp[5];
        jmp[0] = 0xe9;
        put_u32(jmp + 1, (uint32_t)((remote + 0x200) - (cached_base + RVA_GRAV + 5)));
        if (VirtualProtectEx(cached_proc, (LPVOID)(cached_base + RVA_GRAV), 5, PAGE_EXECUTE_READWRITE, &oldProt)) {
            WriteProcessMemory(cached_proc, (LPVOID)(cached_base + RVA_GRAV), jmp, 5, &got);
            VirtualProtectEx(cached_proc, (LPVOID)(cached_base + RVA_GRAV), 5, oldProt, &oldProt);
        }
    }
    if (ground_q8 != 256 || enemy_q8 != 256) {
        unsigned char jmp[5];
        jmp[0] = 0xe9;
        put_u32(jmp + 1, (uint32_t)((remote + 0x320) - (cached_base + RVA_EXEC + 5)));
        if (VirtualProtectEx(cached_proc, (LPVOID)(cached_base + RVA_EXEC), 5, PAGE_EXECUTE_READWRITE, &oldProt)) {
            WriteProcessMemory(cached_proc, (LPVOID)(cached_base + RVA_EXEC), jmp, 5, &got);
            VirtualProtectEx(cached_proc, (LPVOID)(cached_base + RVA_EXEC), 5, oldProt, &oldProt);
        }
    }
    FlushInstructionCache(cached_proc, NULL, 0);
    printf("OK %x\n", remote);
}

int main(void) {
    char line[1024];
    setvbuf(stdout, NULL, _IONBF, 0);
    while (fgets(line, sizeof(line), stdin)) {
        char cmd[16] = "", exe[128] = "", a[520] = "", b[520] = "", c[520] = "";
        int n = sscanf_s(line, "%15s %127s %519s %519s %519s",
            cmd, (unsigned)sizeof(cmd), exe, (unsigned)sizeof(exe),
            a, (unsigned)sizeof(a), b, (unsigned)sizeof(b), c, (unsigned)sizeof(c));
        if (n >= 1 && strcmp(cmd, "quit") == 0) break;
        if (n < 3) { puts("ERR args"); continue; }
        if (!ensure_attached(exe)) { puts("ERR not_running"); continue; }

        if (strcmp(cmd, "tangohook") == 0 && n >= 5) {
            /* tangohook walk_window.exe <gravQ8> <groundQ8> <enemyQ8> <kindsHex> */
            char d[700] = "";
            sscanf_s(line, "%*s %*s %*s %*s %*s %699s", d, (unsigned)sizeof(d));
            do_tango_hook((int32_t)strtol(a, NULL, 10), (int32_t)strtol(b, NULL, 10), (int32_t)strtol(c, NULL, 10), d);
        } else if (strcmp(cmd, "alloc") == 0) {
            LPVOID page = VirtualAllocEx(cached_proc, NULL, (size_t)strtoul(a, NULL, 10), MEM_COMMIT | MEM_RESERVE, PAGE_EXECUTE_READWRITE);
            if (!page) { puts("ERR alloc"); continue; }
            printf("OK %llx %llx\n", (unsigned long long)(uintptr_t)page, (unsigned long long)cached_base);
        } else if ((strcmp(cmd, "match") == 0 || strcmp(cmd, "poke") == 0) && n >= 4) {
            LPVOID at = (LPVOID)(uintptr_t)strtoull(a, NULL, 16);
            unsigned char buf[256], now[256];
            size_t len = parse_hex(b, buf, sizeof(buf));
            SIZE_T got = 0;
            if (len == 0) { puts("ERR len"); continue; }
            if (cmd[0] == 'm') {
                puts(ReadProcessMemory(cached_proc, at, now, len, &got) && got == len && memcmp(buf, now, len) == 0 ? "OK" : "ERR differs");
                continue;
            }
            DWORD prot = 0;
            if (!VirtualProtectEx(cached_proc, at, len, PAGE_EXECUTE_READWRITE, &prot)) { puts("ERR protect"); continue; }
            BOOL ok = WriteProcessMemory(cached_proc, at, buf, len, &got) && got == len;
            VirtualProtectEx(cached_proc, at, len, prot, &prot);
            FlushInstructionCache(cached_proc, at, len);
            puts(ok ? "OK" : "ERR write");
        } else if (strcmp(cmd, "freeze") == 0) {
            puts(set_paused(a[0] == '1') ? "OK" : "ERR freeze");
        } else if (strcmp(cmd, "scan") == 0) {
            unsigned char pat[64];
            size_t len = parse_hex(a, pat, sizeof(pat));
            uintptr_t hit = scan_memory(pat, len);
            if (!hit) { puts("ERR not_found"); continue; }
            cached_scan = hit;
            printf("OK %llx\n", (unsigned long long)hit);
        } else if (strcmp(cmd, "sread") == 0 && n >= 4) {
            if (!cached_scan) { puts("ERR no_scan"); continue; }
            intptr_t off = (intptr_t)strtoll(a, NULL, 16);
            size_t len = (size_t)strtoul(b, NULL, 10);
            if (len == 0 || len > 256) { puts("ERR len"); continue; }
            unsigned char buf[256];
            SIZE_T got = 0;
            if (!ReadProcessMemory(cached_proc, (LPCVOID)(cached_scan + off), buf, len, &got) || got != len) { puts("ERR read"); continue; }
            fputs("OK ", stdout);
            for (size_t i = 0; i < len; i++) printf("%02x", buf[i]);
            putchar('\n');
        } else if (strcmp(cmd, "swrite") == 0 && n >= 4) {
            if (!cached_scan) { puts("ERR no_scan"); continue; }
            intptr_t off = (intptr_t)strtoll(a, NULL, 16);
            unsigned char buf[256];
            size_t len = parse_hex(b, buf, sizeof(buf));
            if (len == 0) { puts("ERR len"); continue; }
            SIZE_T got = 0;
            if (!WriteProcessMemory(cached_proc, (LPVOID)(cached_scan + off), buf, len, &got) || got != len) { puts("ERR write"); continue; }
            puts("OK");
        } else if ((strcmp(cmd, "read") == 0 || strcmp(cmd, "write") == 0 || strcmp(cmd, "read32") == 0 || strcmp(cmd, "write32") == 0) && n >= 5) {
            int ptr32 = (strcmp(cmd, "read32") == 0 || strcmp(cmd, "write32") == 0);
            int is_read = (strcmp(cmd, "read") == 0 || strcmp(cmd, "read32") == 0);
            uintptr_t rva = (uintptr_t)strtoull(a, NULL, 16);
            uintptr_t off = (uintptr_t)strtoull(b, NULL, 16);
            uintptr_t ptr = 0;
            SIZE_T got = 0;
            if (ptr32) {
                uint32_t p32 = 0;
                if (!ReadProcessMemory(cached_proc, (LPCVOID)(cached_base + rva), &p32, 4, &got) || !p32) { puts("ERR null_ptr"); continue; }
                ptr = (uintptr_t)p32;
            } else {
                if (!ReadProcessMemory(cached_proc, (LPCVOID)(cached_base + rva), &ptr, sizeof(ptr), &got) || !ptr) { puts("ERR null_ptr"); continue; }
            }
            if (is_read) {
                size_t len = (size_t)strtoul(c, NULL, 10);
                if (len == 0 || len > 256) { puts("ERR len"); continue; }
                unsigned char buf[256];
                if (!ReadProcessMemory(cached_proc, (LPCVOID)(ptr + off), buf, len, &got) || got != len) { puts("ERR read"); continue; }
                fputs("OK ", stdout);
                for (size_t i = 0; i < len; i++) printf("%02x", buf[i]);
                putchar('\n');
            } else {
                unsigned char buf[256];
                size_t len = parse_hex(c, buf, sizeof(buf));
                if (len == 0) { puts("ERR len"); continue; }
                if (!WriteProcessMemory(cached_proc, (LPVOID)(ptr + off), buf, len, &got) || got != len) { puts("ERR write"); continue; }
                puts("OK");
            }
        } else {
            puts("ERR cmd");
        }
    }
    set_paused(0);
    reset_cache();
    return 0;
}
