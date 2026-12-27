/* Minimal Windows process memory helper for Live Sync with native PC ports (sms.exe).
   Usage:
     live_mem.exe read  <exeName> <ptrRvaHex> <fieldOffHex> <sizeBytes>
     live_mem.exe write <exeName> <ptrRvaHex> <fieldOffHex> <hexBytes>
   Prints hex bytes on read, "OK" on write, or exits non-zero if process is not running. */
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <tlhelp32.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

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

int main(int argc, char** argv) {
    if (argc < 6) return 2;
    const char* mode = argv[1];
    const char* exe = argv[2];
    uintptr_t rva = (uintptr_t)strtoull(argv[3], NULL, 16);
    uintptr_t off = (uintptr_t)strtoull(argv[4], NULL, 16);
    DWORD pid = find_pid(exe);
    if (!pid) return 3;
    uintptr_t base = find_base(pid, exe);
    if (!base) return 4;
    int is_write = strcmp(mode, "write") == 0;
    HANDLE proc = OpenProcess(is_write ? (PROCESS_VM_READ | PROCESS_VM_WRITE | PROCESS_VM_OPERATION) : PROCESS_VM_READ, FALSE, pid);
    if (!proc) return 5;
    uintptr_t ptr = 0;
    SIZE_T got = 0;
    if (!ReadProcessMemory(proc, (LPCVOID)(base + rva), &ptr, sizeof(ptr), &got) || !ptr) { CloseHandle(proc); return 6; }
    if (!is_write) {
        size_t len = (size_t)strtoul(argv[5], NULL, 10);
        if (len == 0 || len > 256) { CloseHandle(proc); return 7; }
        unsigned char buf[256];
        if (!ReadProcessMemory(proc, (LPCVOID)(ptr + off), buf, len, &got) || got != len) { CloseHandle(proc); return 8; }
        for (size_t i = 0; i < len; i++) printf("%02x", buf[i]);
        putchar('\n');
    } else {
        const char* hex = argv[5];
        size_t n = strlen(hex) / 2;
        if (n == 0 || n > 256) { CloseHandle(proc); return 7; }
        unsigned char buf[256];
        for (size_t i = 0; i < n; i++) {
            char pair[3] = { hex[i * 2], hex[i * 2 + 1], 0 };
            buf[i] = (unsigned char)strtoul(pair, NULL, 16);
        }
        if (!WriteProcessMemory(proc, (LPVOID)(ptr + off), buf, n, &got) || got != n) { CloseHandle(proc); return 9; }
        puts("OK");
    }
    CloseHandle(proc);
    return 0;
}
