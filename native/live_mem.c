/* Persistent, low-latency Windows process memory daemon for Live Sync (sms.exe & sm64coopdx.exe).
   Line-delimited stdin/stdout protocol:
     read   <exeName> <ptrRvaHex> <fieldOffHex> <sizeBytes>  -> "OK <hex>" or "ERR <code>"
     write  <exeName> <ptrRvaHex> <fieldOffHex> <hexBytes>   -> "OK"       or "ERR <code>"
     scan   <exeName> <hexPattern>                           -> "OK <addrHex>" or "ERR <code>"
     sread  <exeName> <offHex> <sizeBytes>                   -> "OK <hex>" or "ERR <code>"
     swrite <exeName> <offHex> <hexBytes>                    -> "OK"       or "ERR <code>"
     quit                                                    -> exits cleanly */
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

static int ensure_attached(const char* exe) {
    if (cached_proc && _stricmp(cached_exe, exe) == 0) {
        DWORD code = 0;
        if (GetExitCodeProcess(cached_proc, &code) && code == STILL_ACTIVE) return 1;
        reset_cache();
    } else if (cached_proc) {
        reset_cache();
    }
    DWORD pid = find_pid(exe);
    if (!pid) return 0;
    uintptr_t base = find_base(pid, exe);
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

        if (strcmp(cmd, "scan") == 0) {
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
    reset_cache();
    return 0;
}
