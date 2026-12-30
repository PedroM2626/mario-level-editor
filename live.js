'use strict';
// Unified, low-latency Live Sync bridge for all 4 games:
//   - Mario Galaxy (Nebula): permission-free Luma `fs` service (live_pose.txt / live_cmd.txt) + UDP
//   - Super Mario Sunshine (sms.exe): persistent .local/live_mem.exe daemon (<0.1 ms/poll, gpMarioOriginal COFF RVA)
//   - Super Mario 64 (sm64coopdx): Lua mod_storage live_pose in level-editor.sav
//   - Super Mario 64 DS (melonDS): persistent TCP connection to native ARM9 GDB stub (127.0.0.1:3333)
const dgram = require('dgram'), net = require('net'), fs = require('fs'), path = require('path');
const { spawn } = require('child_process');
const { parseGalaxyTelemetry, parseSm64Telemetry } = require('./eval-bridge');
const { runningGame } = require('./sm64ds-port');

// Parse COFF symbol table of a PE executable (e.g. sms.exe) to find a global variable's RVA.
function findCoffRva(exePath, symbolName) {
  try {
    const fd = fs.openSync(exePath, 'r'), hdr = Buffer.alloc(4096);
    fs.readSync(fd, hdr, 0, 4096, 0);
    const pe = hdr.readUInt32LE(0x3c), nSec = hdr.readUInt16LE(pe + 6), optSz = hdr.readUInt16LE(pe + 20);
    const symOff = hdr.readUInt32LE(pe + 12), symCnt = hdr.readUInt32LE(pe + 16);
    if (!symOff || !symCnt) { fs.closeSync(fd); return null; }
    const secs = [];
    for (let i = 0; i < nSec; i++) { const o = pe + 24 + optSz + i * 40; secs.push(hdr.readUInt32LE(o + 12)); }
    const strOff = symOff + symCnt * 18, strLenBuf = Buffer.alloc(4);
    fs.readSync(fd, strLenBuf, 0, 4, strOff);
    const strs = Buffer.alloc(strLenBuf.readUInt32LE(0));
    fs.readSync(fd, strs, 0, strs.length, strOff);
    const syms = Buffer.alloc(symCnt * 18);
    fs.readSync(fd, syms, 0, syms.length, symOff);
    fs.closeSync(fd);
    for (let i = 0; i < symCnt; i++) {
      const o = i * 18, aux = syms[o + 17];
      let name;
      if (syms.readUInt32LE(o) === 0) { const so = syms.readUInt32LE(o + 4), end = strs.indexOf(0, so); name = strs.toString('ascii', so, end); }
      else name = syms.toString('ascii', o, o + 8).replace(/\0+$/, '');
      if (name === symbolName) {
        const val = syms.readUInt32LE(o + 8), sec = syms.readInt16LE(o + 12);
        if (sec > 0 && secs[sec - 1] !== undefined) return secs[sec - 1] + val;
      }
      i += aux;
    }
  } catch (_) {}
  return null;
}

// Find the newest file named `target` up to `depth` directories under `root`.
function findNewestFile(root, target, depth = 3) {
  if (!root || depth < 0 || !fs.existsSync(root)) return null;
  let newest = null, newestMtime = 0;
  const walk = (dir, d) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isFile() && e.name.toLowerCase() === target) {
        try { const mt = fs.statSync(full).mtimeMs; if (mt > newestMtime) { newest = full; newestMtime = mt; } } catch (_) {}
      } else if (e.isDirectory() && d > 0 && e.name !== '.cooked') walk(full, d - 1);
    }
  };
  walk(root, depth);
  return newest ? { file: newest, mtimeMs: newestMtime } : null;
}

// Persistent live_mem.exe daemon: 1 child process kept open for <0.1 ms memory reads/writes.
function createMemDaemon(exePath) {
  let proc = null, buf = '', pending = null;
  const failPending = err => { if (pending) { const p = pending; pending = null; p.reject(err); } };
  function ensure() {
    if (proc && !proc.killed && proc.exitCode === null) return proc;
    if (!fs.existsSync(exePath)) return null;
    const mine = proc = spawn(exePath, [], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    buf = '';
    proc.stdout.on('data', chunk => {
      if (proc !== mine) return;
      buf += chunk.toString('utf8');
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (pending) { const p = pending; pending = null; p.resolve(line); }
      }
    });
    proc.on('exit', () => { if (proc !== mine) return; proc = null; failPending(new Error('live_mem exited')); });
    proc.on('error', err => { if (proc !== mine) return; proc = null; failPending(err); });
    return proc;
  }
  // One request at a time: polling and a command may ask together.
  let last = Promise.resolve();
  function ask(line, timeoutMs) {
    const answer = last.then(() => askNow(line, timeoutMs));
    last = answer.catch(() => {});
    return answer;
  }
  function askNow(line, timeoutMs = 250) {
    return new Promise((resolve, reject) => {
      const p = ensure();
      if (!p) return reject(new Error('live_mem.exe not built'));
      if (pending) return reject(new Error('busy'));
      // a late answer must not be taken for the next question's: the helper is started anew
      const timer = setTimeout(() => { if (pending) { pending = null; proc = null; p.kill(); reject(new Error('timeout')); } }, timeoutMs);
      pending = {
        resolve: v => { clearTimeout(timer); resolve(v); },
        reject: e => { clearTimeout(timer); reject(e); },
      };
      p.stdin.write(`${line}\n`);
    });
  }
  return {
    async read(exe, rva, off, len) {
      const res = await ask(`read ${exe} ${rva.toString(16)} ${off.toString(16)} ${len}`);
      if (!res.startsWith('OK ')) return null;
      const hex = res.slice(3).trim();
      return hex.length === len * 2 ? Buffer.from(hex, 'hex') : null;
    },
    async write(exe, rva, off, data) {
      const res = await ask(`write ${exe} ${rva.toString(16)} ${off.toString(16)} ${data.toString('hex')}`);
      if (!res.startsWith('OK')) throw new Error(res || 'write failed');
    },
    async read32(exe, rva, off, len) {
      const res = await ask(`read32 ${exe} ${rva.toString(16)} ${off.toString(16)} ${len}`);
      if (!res.startsWith('OK ')) return null;
      const hex = res.slice(3).trim();
      return hex.length === len * 2 ? Buffer.from(hex, 'hex') : null;
    },
    async write32(exe, rva, off, data) {
      const res = await ask(`write32 ${exe} ${rva.toString(16)} ${off.toString(16)} ${data.toString('hex')}`);
      if (!res.startsWith('OK')) throw new Error(res || 'write32 failed');
    },
    async scan(exe, patternBuf) {
      const res = await ask(`scan ${exe} ${patternBuf.toString('hex')}`, 1500);
      if (!res.startsWith('OK ')) return null;
      return res.slice(3).trim();
    },
    async sread(exe, off, len) {
      const res = await ask(`sread ${exe} ${off.toString(16)} ${len}`);
      if (!res.startsWith('OK ')) return null;
      const hex = res.slice(3).trim();
      return hex.length === len * 2 ? Buffer.from(hex, 'hex') : null;
    },
    async swrite(exe, off, data) {
      const res = await ask(`swrite ${exe} ${off.toString(16)} ${data.toString('hex')}`);
      if (!res.startsWith('OK')) throw new Error(res || 'swrite failed');
    },
    close() { if (proc) { try { proc.stdin.write('quit\n'); } catch (_) {} try { proc.kill(); } catch (_) {} proc = null; } },
  };
}

// Persistent GDB RSP client for melonDS ARM9 stub (keeps 1 TCP connection open, never pauses/unpauses repeatedly).
function gdbPacket(body) {
  let sum = 0;
  for (let i = 0; i < body.length; i++) sum = (sum + body.charCodeAt(i)) & 0xff;
  return `$${body}#${sum.toString(16).padStart(2, '0')}`;
}
function createGdbClient(port) {
  let sock = null, connected = false, connecting = false, buf = '', pending = null, lastTry = 0;
  const reset = err => {
    connected = false; connecting = false;
    if (sock) { try { sock.destroy(); } catch (_) {} sock = null; }
    if (pending) { const p = pending; pending = null; p.reject(err || new Error('disconnected')); }
  };
  function connect() {
    if (connected) return Promise.resolve();
    if (connecting || Date.now() - lastTry < 1000) return Promise.reject(new Error('waiting'));
    connecting = true; lastTry = Date.now(); buf = '';
    return new Promise((resolve, reject) => {
      const s = net.createConnection({ host: '127.0.0.1', port });
      sock = s;
      const timer = setTimeout(() => { reset(new Error('connect timeout')); reject(new Error('connect timeout')); }, 300);
      s.once('connect', () => { clearTimeout(timer); connected = true; connecting = false; resolve(); });
      s.on('error', err => { clearTimeout(timer); reset(err); reject(err); });
      s.on('close', () => reset(new Error('closed')));
      s.on('data', chunk => {
        buf += chunk.toString('latin1');
        const m = /\$([^#]*)#[0-9a-fA-F]{2}/.exec(buf);
        if (m) {
          buf = buf.slice(m.index + m[0].length);
          try { s.write('+'); } catch (_) {}
          if (pending) { const p = pending; pending = null; p.resolve(m[1]); }
        }
      });
    });
  }
  async function query(body, timeoutMs = 250) {
    if (!connected) await connect();
    if (pending) throw new Error('busy');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { if (pending) { pending = null; reject(new Error('timeout')); } }, timeoutMs);
      pending = { resolve: v => { clearTimeout(timer); resolve(v); }, reject: e => { clearTimeout(timer); reject(e); } };
      try { sock.write(gdbPacket(body)); } catch (e) { clearTimeout(timer); pending = null; reset(e); reject(e); }
    });
  }
  return { query, close() { reset(); } };
}

function createLiveBridge(config) {
  const clients = new Set(); // { res, game }
  const states = { galaxy: null, sunshine: null, sm64: null, sm64ds: null };
  const telemetries = { galaxy: null, sunshine: null, sm64: null, sm64ds: null };
  const lastSig = { galaxy: '', sunshine: '', sm64: '', sm64ds: '' };
  let liveUdp = null, galaxyDir = null, smsRva = null, pollTimer = null, polling = null, scanTick = 0;
  const watched = {}; // game: until when it is read for /api/eval, with no stream open
  let udpPort = 0, udpAt = 0, sm64Save = null;
  let sm64Scanned = false, sm64LastScan = 0, sm64Base = 0, sm64CmdSeq = 1;
  const SM64_MAGIC = Buffer.alloc(12);
  SM64_MAGIC.writeFloatLE(13579.25, 0); SM64_MAGIC.writeFloatLE(-24680.5, 4); SM64_MAGIC.writeFloatLE(31415.75, 8);
  const livePort = config.livePort || (config.port && config.port !== 8770 ? config.port + 1 : 8766);
  const mem = createMemDaemon(path.join(config.home, 'live_mem.exe'));
  const gdb = createGdbClient(config.dsGdbPort || 3333);

  // The mailbox object holds its place more than once: first what is drawn, then, last, the game's own numbers
  // (the ones the Lua code reads). sm64Base: how far those are from what the scan found.
  async function findSm64Box() {
    if (!await mem.scan('sm64coopdx.exe', SM64_MAGIC)) return false;
    const parts = [];
    for (let at = 0; at < 0x400; at += 128) {
      const part = await mem.sread('sm64coopdx.exe', at, 128);
      if (!part) break;
      parts.push(part);
    }
    sm64Base = Math.max(0, Buffer.concat(parts).lastIndexOf(SM64_MAGIC));
    return true;
  }

  const publish = (game, state) => {
    const now = Date.now();
    const sig = `${state.stage}|${state.position.map(v => Math.round(v * 2)).join(',')}|${(state.rotation || [0, 0, 0]).map(v => Math.round(v)).join(',')}`;
    const prev = states[game];
    states[game] = { ...state, game, at: now };
    if (sig === lastSig[game] && prev && now - prev.at < 500) return;
    lastSig[game] = sig;
    const payload = `data: ${JSON.stringify(states[game])}\n\n`;
    for (const c of clients) {
      if (c.game && c.game !== game) continue;
      try { c.res.write(payload); } catch (_) { clients.delete(c); }
    }
  };

  if (config.live !== false) {
    try {
      const sock = dgram.createSocket('udp4');
      sock.on('error', () => { try { sock.close(); } catch (_) {} liveUdp = null; });
      sock.on('message', (msg, rinfo) => {
        const text = msg.toString('utf8');
        if (/^[PT] /.test(text)) { udpPort = rinfo.port; udpAt = Date.now(); }
        const tele = parseGalaxyTelemetry(text);
        if (tele) telemetries.galaxy = { ...tele, port: rinfo.port, at: Date.now() };
        const m = /^P\s+(\S+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)/m.exec(text);
        if (m) {
          const vals = m.slice(2).map(Number);
          if (vals.every(Number.isFinite)) publish('galaxy', { stage: m[1], position: vals.slice(0, 3), rotation: vals.slice(3, 6), port: rinfo.port });
        }
      });
      sock.bind(livePort, '127.0.0.1');
      sock.unref();
      liveUdp = sock;
    } catch (_) { liveUdp = null; }
  }

  const wantedGames = () => new Set([...[...clients].map(c => c.game || 'galaxy'), ...Object.keys(watched).filter(game => watched[game] > Date.now())]);
  const pollOnce = () => polling ||= poll().finally(() => { polling = null; });
  async function poll() {
    const wanted = wantedGames();
    if (!wanted.size) return syncTimer();
    scanTick++;
    // 1. Galaxy: permission-free Luma `fs` service file (re-scan mod-data every 20 ticks to follow stage switches)
    if (wanted.has('galaxy')) {
      let found = null;
      if (!galaxyDir || (scanTick % 20) === 0 || !fs.existsSync(path.join(galaxyDir, 'live_pose.txt'))) {
        found = findNewestFile(path.join(config.home, 'play', 'data', 'mod-data'), 'live_pose.txt', 2)
          || findNewestFile(path.join(config.home, 'play', 'data'), 'live_pose.txt', 3);
        if (found) galaxyDir = path.dirname(found.file);
      }
      const poseFile = galaxyDir ? path.join(galaxyDir, 'live_pose.txt') : null;
      if (poseFile && fs.existsSync(poseFile)) {
        try {
          const st = fs.statSync(poseFile);
          if (Date.now() - st.mtimeMs < 4000) {
            const text = fs.readFileSync(poseFile, 'utf8');
            const tele = parseGalaxyTelemetry(text);
            if (tele) telemetries.galaxy = { ...tele, at: Date.now() };
            const m = /^P\s+(\S+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)/m.exec(text);
            if (m) {
              const vals = m.slice(2).map(Number);
              if (vals.every(Number.isFinite)) publish('galaxy', { stage: m[1], position: vals.slice(0, 3), rotation: vals.slice(3, 6) });
            }
          }
        } catch (_) {}
      }
    }
    // 2. SM64 (sm64coopdx): level-editor.sav for the full telemetry, and the RAM mailbox object (<0.05 ms/poll) for a fresher pose
    if (wanted.has('sm64')) {
      let gotRam = false, savedPose = null;
      if (!sm64Save || (scanTick % 20) === 0) {
        sm64Save = (findNewestFile(path.join(config.home, 'play-sm64coopdx'), 'level-editor.sav', 3)
          || (process.env.APPDATA ? findNewestFile(path.join(process.env.APPDATA, 'sm64coopdx', 'sav'), 'level-editor.sav', 2) : null))?.file || null;
      }
      try {
        if (sm64Save && Date.now() - fs.statSync(sm64Save).mtimeMs < 5000) {
          const raw = fs.readFileSync(sm64Save, 'utf8');
          const tele = parseSm64Telemetry(raw);
          if (tele) telemetries.sm64 = { ...tele, at: Date.now() };
          const nums = /^live_pose=(.+)$/m.exec(raw)?.[1].trim().split(/\s+/).map(Number);
          if (nums?.length >= 6 && nums.every(Number.isFinite)) savedPose = { stage: `${nums[0]}-${nums[1]}`, position: [nums[2], nums[3], nums[4]], rotation: [0, nums[5], 0] };
        }
      } catch (_) { sm64Save = null; }
      try {
        if (!sm64Scanned && Date.now() - sm64LastScan > 1500) {
          sm64LastScan = Date.now();
          sm64Scanned = await findSm64Box();
        }
        if (sm64Scanned) {
          const magicCheck = await mem.sread('sm64coopdx.exe', sm64Base, 12);
          if (!magicCheck || !magicCheck.equals(SM64_MAGIC)) {
            sm64Scanned = false;
          } else {
            const posBuf = await mem.sread('sm64coopdx.exe', sm64Base + 0xc4, 12);
            const yawBuf = await mem.sread('sm64coopdx.exe', sm64Base + 0x34, 4);
            if (posBuf) {
              const pos = [posBuf.readFloatLE(0), posBuf.readFloatLE(4), posBuf.readFloatLE(8)];
              const yaw = yawBuf ? (yawBuf.readInt32LE(0) * 360) / 65536 : 0;
              if (pos.every(v => Number.isFinite(v) && Math.abs(v) < 1e6)) {
                publish('sm64', { stage: 'sm64', position: pos, rotation: [0, yaw, 0] });
                gotRam = true;
              }
            }
          }
        }
      } catch (_) { sm64Scanned = false; }
      if (!gotRam && savedPose) publish('sm64', savedPose);
    }
    // 3. Sunshine (sms.exe): persistent live_mem.exe daemon (<0.1 ms/poll)
    if (wanted.has('sunshine') && config.sunshinePort && fs.existsSync(config.sunshinePort)) {
      if (smsRva === null) smsRva = findCoffRva(config.sunshinePort, 'gpMarioOriginal') || 0;
      if (smsRva > 0) {
        try {
          const buf = await mem.read('sms.exe', smsRva, 0x18, 12);
          if (buf) {
            const pos = [buf.readFloatLE(0), buf.readFloatLE(4), buf.readFloatLE(8)];
            if (pos.every(v => Number.isFinite(v) && Math.abs(v) < 1e7)) publish('sunshine', { stage: 'sms', position: pos, rotation: [0, 0, 0] });
          }
        } catch (_) {}
      }
    }
    // 4. SM64 DS: try Tango PC Port (walk_window.exe _gPlayers RVA 0x1eb5730) first, then melonDS ARM9 GDB stub
    if (wanted.has('sm64ds')) {
      let gotPort = false;
      try {
        const b = await mem.read32(runningGame(), 0x1eb5730, 0x60, 12);
        if (b) {
          const pos = [b.readInt32LE(0) / 4096, b.readInt32LE(4) / 4096, b.readInt32LE(8) / 4096];
          if (pos.every(v => Number.isFinite(v) && Math.abs(v) < 1e6)) {
            publish('sm64ds', { stage: 'ds-port', position: pos, rotation: [0, 0, 0], transport: 'tango' });
            gotPort = true;
          }
        }
      } catch (_) {}
      if (!gotPort) {
        try {
          const ptrHex = await gdb.query('m209a47c,4', 200);
          if (ptrHex && ptrHex.length === 8) {
            const ptr = Buffer.from(ptrHex, 'hex').readUInt32LE(0);
            if (ptr >= 0x02000000 && ptr < 0x02400000) {
              const posHex = await gdb.query(`m${(ptr + 0x60).toString(16)},c`, 200);
              if (posHex && posHex.length === 24) {
                const b = Buffer.from(posHex, 'hex');
                const pos = [b.readInt32LE(0) / 4096, b.readInt32LE(4) / 4096, b.readInt32LE(8) / 4096];
                if (pos.every(v => Number.isFinite(v) && Math.abs(v) < 1e6)) publish('sm64ds', { stage: 'ds', position: pos, rotation: [0, 0, 0], ptr, transport: 'gdb' });
              }
            }
          }
        } catch (_) {}
      }
    }
  }

  function syncTimer() {
    const wanted = wantedGames().size;
    if (wanted && !pollTimer) { pollTimer = setInterval(pollOnce, 40); pollTimer.unref(); pollOnce(); }
    else if (!wanted && pollTimer) { clearInterval(pollTimer); pollTimer = null; gdb.close(); }
  }

  function attachStream(request, response, game) {
    response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', 'Connection': 'keep-alive', 'X-Content-Type-Options': 'nosniff' });
    response.write(': ok\n\n');
    const cur = game ? states[game] : states.galaxy;
    if (cur && Date.now() - cur.at < 5000) response.write(`data: ${JSON.stringify(cur)}\n\n`);
    const entry = { res: response, game: game || '' };
    clients.add(entry);
    syncTimer();
    request.on('close', () => { clients.delete(entry); syncTimer(); });
  }

  // Keeps a game read for a few seconds more; waits for a first reading when there is none yet.
  async function watch(game) {
    if (!Object.hasOwn(states, game) || config.live === false) return;
    watched[game] = Date.now() + 5000;
    const fresh = [telemetries[game], states[game]].some(s => s && Date.now() - s.at < 1000);
    syncTimer();
    if (!fresh) await pollOnce();
  }

  // Whether the level Play last started may move the player: true, false, or null when there is none to look at.
  function galaxyInputAllowed() {
    const mods = path.join(config.home, 'play', 'data', 'mods');
    try {
      const found = fs.readdirSync(mods).filter(name => name.startsWith('level-') && fs.existsSync(path.join(mods, name, 'luma.json')));
      if (!found.length) return null;
      return found.some(name => (JSON.parse(fs.readFileSync(path.join(mods, name, 'luma.json'), 'utf8')).permissions || []).some(p => p.name === 'input.inject'));
    } catch (_) { return null; }
  }

  // The game empties this file some frames after we write it: what it has not read yet stays, the newest of each kind.
  function writeCommandFile(text) {
    const file = path.join(galaxyDir, 'live_cmd.txt'), kind = line => line.split(' ')[0];
    let waiting = [];
    try { waiting = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean); } catch (_) {}
    const lines = text.split('\n'), kinds = new Set(lines.map(kind));
    // number lines each set another of the player's numbers
    const kept = waiting.filter(line => ['number', 'luigi'].includes(kind(line)) ? !lines.includes(line) : !kinds.has(kind(line)));
    while (kept.length && [...kept, ...lines].join('\n').length > 500) kept.shift(); // the game reads 511 bytes
    try { fs.writeFileSync(file, `${[...kept, ...lines].join('\n')}\n`); } catch (_) {}
  }

  async function sendCommand(game, cmd) {
    const text = String(cmd || '').replace(/[\r\n]+/g, '\n').trim();
    if (!text) return { ok: false };
    const parts = text.split(/\s+/);
    if (!game || game === 'galaxy') {
      if (liveUdp) {
        const port = udpPort || livePort + 1;
        liveUdp.send(Buffer.from(`${text}\n`, 'utf8'), port, '127.0.0.1');
      }
      if (Date.now() - udpAt < 1000) return { ok: true, transport: 'udp' }; // it listens there: by the file too, it would do it twice
      if (!galaxyDir) {
        const found = findNewestFile(path.join(config.home, 'play', 'data', 'mod-data'), 'live_pose.txt', 2);
        if (found) galaxyDir = path.dirname(found.file);
      }
      if (galaxyDir) {
        writeCommandFile(text);
      }
      return { ok: true, transport: galaxyDir ? 'fs+udp' : 'udp' };
    }
    if (game === 'sm64') {
      if (!sm64Scanned) sm64Scanned = await findSm64Box();
      if (!sm64Scanned) return { ok: false, note: 'sm64coopdx live mailbox not found (start the stage with Play first).' };
      const sendBox = async (kind, v0, v1, v2) => {
        sm64CmdSeq = (sm64CmdSeq % 50000) + 1;
        const buf = Buffer.alloc(16);
        buf.writeFloatLE(Number(v0) || 0, 0);
        buf.writeFloatLE(Number(v1) || 0, 4);
        buf.writeFloatLE(Number(v2) || 0, 8);
        buf.writeFloatLE(sm64CmdSeq * 16 + kind, 12);
        await mem.swrite('sm64coopdx.exe', sm64Base + 0x0c, buf);
        return { ok: true, transport: 'sm64-mailbox' };
      };
      if (parts[0] === 'tp' && parts.length >= 4) return sendBox(1, parts[1], parts[2], parts[3]);
      if (parts[0] === 'sm64phys' && parts.length >= 4) return sendBox(2, parts[1], parts[2], parts[3]);
      if (parts[0] === 'pace' && parts.length >= 2) return sendBox(3, parts[1], parts[2] ?? -1, parts[3] ?? -1);
      if (parts[0] === 'lives' && parts.length >= 2) return sendBox(3, -1, -1, parts[1]);
      if (parts[0] === 'moveobj' && parts.length >= 7) {
        await sendBox(4, parts[1], parts[2], parts[3]);
        await new Promise(r => setTimeout(r, 20));
        return sendBox(5, parts[4], parts[5], parts[6]);
      }
      if (parts[0] === 'evalinp' && parts.length >= 4) return sendBox(6, parts[1], parts[2], parts[3]);
      if (parts[0] === 'evalreset') return sendBox(7, 0, 0, 0);
      return { ok: false, note: `Unknown sm64 live command "${parts[0]}".` };
    }
    if (game === 'sunshine' && parts[0] === 'tp' && parts.length >= 4) {
      if (smsRva === null && config.sunshinePort) smsRva = findCoffRva(config.sunshinePort, 'gpMarioOriginal') || 0;
      if (!smsRva) throw new Error('gpMarioOriginal symbol not found in sms.exe.');
      const buf = Buffer.alloc(12);
      buf.writeFloatLE(Number(parts[1]), 0); buf.writeFloatLE(Number(parts[2]), 4); buf.writeFloatLE(Number(parts[3]), 8);
      await mem.write('sms.exe', smsRva, 0x18, buf);
      return { ok: true, transport: 'mem' };
    }
    if (game === 'sm64ds' && parts[0] === 'tp' && parts.length >= 4) {
      const buf = Buffer.alloc(12);
      buf.writeInt32LE(Math.round(Number(parts[1]) * 4096), 0);
      buf.writeInt32LE(Math.round(Number(parts[2]) * 4096), 4);
      buf.writeInt32LE(Math.round(Number(parts[3]) * 4096), 8);
      if (states.sm64ds?.transport === 'tango') {
        await mem.write32(runningGame(), 0x1eb5730, 0x60, buf);
        return { ok: true, transport: 'tango-mem' };
      }
      const ptr = states.sm64ds?.ptr;
      if (!ptr) throw new Error('SM64 DS player pointer not connected.');
      await gdb.query(`M${(ptr + 0x60).toString(16)},c:${buf.toString('hex')}`, 400);
      return { ok: true, transport: 'gdb' };
    }
    if (game === 'sm64ds' && parts[0] === 'dsphys' && parts.length >= 3) {
      const key = parts[1], val = Number(parts[2]);
      if (!Number.isFinite(val)) return { ok: false };
      // Direct RAM data addresses in SM64 DS (ASME v1): jump combo words, run/strength halfwords, and pace table.
      const DS_WORDS = { jump: [0x2101e3c, 4096], doubleJump: [0x2101e40, 4096], tripleJump: [0x2101e44, 4096], groundPace: [0x2004e44, 256], enemyPace: [0x2004e48, 256] };
      const DS_HALFS = {
        runMario: [0x20f6a3c, 4096 / 40], runLuigi: [0x20f6a3e, 4096 / 40], runWario: [0x20f6a40, 4096 / 40], runYoshi: [0x20f6a42, 4096 / 40],
        strengthMario: [0x20f6a0c, 4096], strengthLuigi: [0x20f6a0e, 4096], strengthWario: [0x20f6a10, 4096], strengthYoshi: [0x20f6a12, 4096],
      };
      if (DS_WORDS[key]) {
        const [addr, scale] = DS_WORDS[key], buf = Buffer.alloc(4);
        buf.writeInt32LE(Math.round(val * scale), 0);
        await gdb.query(`M${addr.toString(16)},4:${buf.toString('hex')}`, 400);
        return { ok: true, transport: 'gdb' };
      }
      if (DS_HALFS[key]) {
        const [addr, scale] = DS_HALFS[key], buf = Buffer.alloc(2);
        buf.writeUInt16LE(Math.max(1, Math.min(65535, Math.round(val * scale))), 0);
        await gdb.query(`M${addr.toString(16)},2:${buf.toString('hex')}`, 400);
        return { ok: true, transport: 'gdb' };
      }
      return { ok: false, note: `${key} requires ROM reload on SM64 DS.` };
    }
    return { ok: false, note: `Live command "${parts[0]}" is not supported for ${game}.` };
  }

  return {
    attachStream,
    watch,
    galaxyInputAllowed,
    sendCommand,
    sendEvalCommand: sendCommand,
    getState: game => states[game] || null,
    getTelemetry: game => {
      const t = telemetries[game];
      return t && Date.now() - t.at < 5000 ? t : null;
    },
    close() { if (pollTimer) clearInterval(pollTimer); mem.close(); gdb.close(); try { liveUdp?.close(); } catch (_) {} },
  };
}

module.exports = { createLiveBridge, findCoffRva, gdbPacket };
