/* Persistent, low-latency Windows process memory daemon for Live Sync (sms.exe).
   Reads line-delimited commands from stdin and prints one line per response to stdout:
     read  <exeName> <ptrRvaHex> <fieldOffHex> <sizeBytes>  -> "OK <hex>" or "ERR <code>"
     write <exeName> <ptrRvaHex> <fieldOffHex> <hexBytes>   -> "OK"       or "ERR <code>"
     quit                                                   -> exits cleanly
   Caches the open process handle + module base address so each poll takes < 0.1 ms. */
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
static HANDLE cached_proc = NULL;

static void reset_cache(void) {
    if (cached_proc) { CloseHandle(cached_proc); cached_proc = NULL; }
    cached_pid = 0;
    cached_base = 0;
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
    HANDLE proc = OpenProcess(PROCESS_VM_READ | PROCESS_VM_WRITE | PROCESS_VM_OPERATION | PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
    if (!proc) proc = OpenProcess(PROCESS_VM_READ | PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
    if (!proc) return 0;
    strncpy_s(cached_exe, sizeof(cached_exe), exe, _TRUNCATE);
    cached_pid = pid;
    cached_base = base;
    cached_proc = proc;
    return 1;
}

int main(void) {
    char line[1024];
    setvbuf(stdout, NULL, _IONBF, 0);
    while (fgets(line, sizeof(line), stdin)) {
        char cmd[16] = "", exe[128] = "", rva_s[32] = "", off_s[32] = "", arg[520] = "";
        int n = sscanf_s(line, "%15s %127s %31s %31s %519s",
            cmd, (unsigned)sizeof(cmd), exe, (unsigned)sizeof(exe),
            rva_s, (unsigned)sizeof(rva_s), off_s, (unsigned)sizeof(off_s),
            arg, (unsigned)sizeof(arg));
        if (n >= 1 && strcmp(cmd, "quit") == 0) break;
        if (n < 5) { puts("ERR args"); continue; }
        if (!ensure_attached(exe)) { puts("ERR not_running"); continue; }
        uintptr_t rva = (uintptr_t)strtoull(rva_s, NULL, 16);
        uintptr_t off = (uintptr_t)strtoull(off_s, NULL, 16);
        uintptr_t ptr = 0;
        SIZE_T got = 0;
        if (!ReadProcessMemory(cached_proc, (LPCVOID)(cached_base + rva), &ptr, sizeof(ptr), &got) || !ptr) {
            puts("ERR null_ptr");
            continue;
        }
        if (strcmp(cmd, "read") == 0) {
            size_t len = (size_t)strtoul(arg, NULL, 10);
            if (len == 0 || len > 256) { puts("ERR len"); continue; }
            unsigned char buf[256];
            if (!ReadProcessMemory(cached_proc, (LPCVOID)(ptr + off), buf, len, &got) || got != len) {
                puts("ERR read");
                continue;
            }
            fputs("OK ", stdout);
            for (size_t i = 0; i < len; i++) printf("%02x", buf[i]);
            putchar('\n');
        } else if (strcmp(cmd, "write") == 0) {
            size_t len = strlen(arg) / 2;
            if (len == 0 || len > 256) { puts("ERR len"); continue; }
            unsigned char buf[256];
            for (size_t i = 0; i < len; i++) {
                char pair[3] = { arg[i * 2], arg[i * 2 + 1], 0 };
                buf[i] = (unsigned char)strtoul(pair, NULL, 16);
            }
            if (!WriteProcessMemory(cached_proc, (LPVOID)(ptr + off), buf, len, &got) || got != len) {
                puts("ERR write");
                continue;
            }
            puts("OK");
        } else {
            puts("ERR cmd");
        }
    }
    reset_cache();
    return 0;
}
