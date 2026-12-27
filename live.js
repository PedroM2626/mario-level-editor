'use strict';
// Unified Live Sync bridge for all 4 games:
//   - Mario Galaxy (Nebula): UDP (port+1) + permission-free Luma `fs` service (live_pose.txt / live_cmd.txt)
//   - Super Mario Sunshine (sms.exe): Windows process memory via .local/live_mem.exe (gpMarioOriginal COFF RVA)
//   - Super Mario 64 (sm64coopdx): Lua mod_storage live_pose in level-editor.sav
//   - Super Mario 64 DS (melonDS): native ARM9 GDB stub (127.0.0.1:3333) reading/writing Player* position
const dgram = require('dgram'), net = require('net'), fs = require('fs'), path = require('path');
const { execFile } = require('child_process');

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

// Find a file named `target` up to `depth` directories under `root`.
function findFile(root, target, depth = 3) {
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
  return newest;
}

// Minimal GDB RSP packet encoder/client for melonDS ARM9 stub (127.0.0.1:3333).
function gdbPacket(body) {
  let sum = 0;
  for (let i = 0; i < body.length; i++) sum = (sum + body.charCodeAt(i)) & 0xff;
  return `$${body}#${sum.toString(16).padStart(2, '0')}`;
}
function gdbQuery(port, body, timeoutMs = 400) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host: '127.0.0.1', port });
    let buf = '', done = false;
    const finish = (err, val) => { if (done) return; done = true; clearTimeout(timer); sock.destroy(); err ? reject(err) : resolve(val); };
    const timer = setTimeout(() => finish(new Error('GDB timeout')), timeoutMs);
    sock.on('error', err => finish(err));
    sock.on('connect', () => sock.write(gdbPacket(body)));
    sock.on('data', chunk => {
      buf += chunk.toString('latin1');
      const m = /\$([^#]*)#[0-9a-fA-F]{2}/.exec(buf);
      if (m) { sock.write('+'); finish(null, m[1]); }
    });
  });
}

function createLiveBridge(config) {
  const clients = new Set(); // { res, game }
  const states = { galaxy: null, sunshine: null, sm64: null, sm64ds: null };
  let liveUdp = null, galaxyDir = null, smsRva = null, pollTimer = null, polling = false;
  const livePort = (config.port || 8765) + 1;
  const liveMemExe = path.join(config.home, 'live_mem.exe');
  const gdbPort = config.dsGdbPort || 3333;

  const publish = (game, state) => {
    states[game] = { ...state, game, at: Date.now() };
    const payload = `data: ${JSON.stringify(states[game])}\n\n`;
    for (const c of clients) {
      if (c.game && c.game !== game) continue;
      try { c.res.write(payload); } catch (_) { clients.delete(c); }
    }
  };

  // 1. Galaxy UDP receiver (when net.local is granted or in tests)
  if (config.live !== false) {
    try {
      const sock = dgram.createSocket('udp4');
      sock.on('error', () => { try { sock.close(); } catch (_) {} liveUdp = null; });
      sock.on('message', (msg, rinfo) => {
        const parts = msg.toString('utf8').trim().split(/\s+/);
        if (parts[0] === 'P' && parts.length >= 8) {
          const vals = parts.slice(2, 8).map(Number);
          if (vals.every(Number.isFinite)) publish('galaxy', { stage: parts[1], position: vals.slice(0, 3), rotation: vals.slice(3, 6), port: rinfo.port });
        }
      });
      sock.bind(livePort, '127.0.0.1');
      sock.unref();
      liveUdp = sock;
    } catch (_) { liveUdp = null; }
  }

  // Polling loop (runs only while at least 1 browser tab has Live Sync active!)
  const memRead = (exe, rva, off, len) => new Promise((resolve, reject) => {
    execFile(liveMemExe, ['read', exe, rva.toString(16), off.toString(16), String(len)], { timeout: 300 }, (err, stdout) => {
      if (err) return reject(err);
      const hex = stdout.trim();
      resolve(hex.length === len * 2 ? Buffer.from(hex, 'hex') : null);
    });
  });
  const memWrite = (exe, rva, off, buf) => new Promise((resolve, reject) => {
    execFile(liveMemExe, ['write', exe, rva.toString(16), off.toString(16), buf.toString('hex')], { timeout: 300 }, err => err ? reject(err) : resolve());
  });

  async function pollOnce() {
    if (polling || !clients.size) return;
    polling = true;
    try {
      const wanted = new Set([...clients].map(c => c.game).filter(Boolean));
      // Galaxy: permission-free Luma `fs` service file
      if (!wanted.size || wanted.has('galaxy')) {
        const poseFile = (galaxyDir && fs.existsSync(path.join(galaxyDir, 'live_pose.txt')) ? path.join(galaxyDir, 'live_pose.txt') : null)
          || findFile(path.join(config.home, 'play', 'data'), 'live_pose.txt', 4);
        if (poseFile) {
          galaxyDir = path.dirname(poseFile);
          try {
            const st = fs.statSync(poseFile);
            if (Date.now() - st.mtimeMs < 4000) {
              const parts = fs.readFileSync(poseFile, 'utf8').trim().split(/\s+/);
              if (parts[0] === 'P' && parts.length >= 8) {
                const vals = parts.slice(2, 8).map(Number);
                if (vals.every(Number.isFinite)) publish('galaxy', { stage: parts[1], position: vals.slice(0, 3), rotation: vals.slice(3, 6) });
              }
            }
          } catch (_) {}
        }
      }
      // SM64 (sm64coopdx): Lua mod_storage live_pose
      if (wanted.has('sm64')) {
        const sav = findFile(path.join(config.home, 'play-sm64coopdx'), 'level-editor.sav', 3)
          || (process.env.APPDATA ? findFile(path.join(process.env.APPDATA, 'sm64coopdx', 'sav'), 'level-editor.sav', 2) : null);
        if (sav) {
          try {
            const st = fs.statSync(sav);
            if (Date.now() - st.mtimeMs < 5000) {
              const m = /^live_pose=(.+)$/m.exec(fs.readFileSync(sav, 'utf8'));
              if (m) {
                const nums = m[1].trim().split(/\s+/).map(Number);
                if (nums.length >= 6 && nums.every(Number.isFinite)) {
                  publish('sm64', { stage: `${nums[0]}-${nums[1]}`, position: [nums[2], nums[3], nums[4]], rotation: [0, nums[5], 0] });
                }
              }
            }
          } catch (_) {}
        }
      }
      // Sunshine (sms.exe): live_mem.exe reading gpMarioOriginal->mTranslation (offset 0x18 on x64)
      if (wanted.has('sunshine') && fs.existsSync(liveMemExe) && config.sunshinePort && fs.existsSync(config.sunshinePort)) {
        if (smsRva === null) smsRva = findCoffRva(config.sunshinePort, 'gpMarioOriginal') || 0;
        if (smsRva > 0) {
          try {
            const buf = await memRead('sms.exe', smsRva, 0x18, 12);
            if (buf) {
              const pos = [buf.readFloatLE(0), buf.readFloatLE(4), buf.readFloatLE(8)];
              if (pos.every(v => Number.isFinite(v) && Math.abs(v) < 1e7)) publish('sunshine', { stage: 'sms', position: pos, rotation: [0, 0, 0] });
            }
          } catch (_) {}
        }
      }
      // SM64 DS (melonDS ARM9 GDB stub): read PLAYER_ARR[0] pointer at 0x0209a47c -> pos at +0x60 (3 x s32 fixed 20.12)
      if (wanted.has('sm64ds')) {
        try {
          const ptrHex = await gdbQuery(gdbPort, 'm209a47c,4', 250);
          if (ptrHex && ptrHex.length === 8) {
            const ptr = Buffer.from(ptrHex, 'hex').readUInt32LE(0);
            if (ptr >= 0x02000000 && ptr < 0x02400000) {
              const posHex = await gdbQuery(gdbPort, `m${(ptr + 0x60).toString(16)},c`, 250);
              if (posHex && posHex.length === 24) {
                const b = Buffer.from(posHex, 'hex');
                const pos = [b.readInt32LE(0) / 4096, b.readInt32LE(4) / 4096, b.readInt32LE(8) / 4096];
                if (pos.every(v => Number.isFinite(v) && Math.abs(v) < 1e6)) publish('sm64ds', { stage: 'ds', position: pos, rotation: [0, 0, 0], ptr });
              }
            }
          }
        } catch (_) {}
      }
    } finally { polling = false; }
  }

  function syncTimer() {
    if (clients.size && !pollTimer) { pollTimer = setInterval(pollOnce, 80); pollTimer.unref(); pollOnce(); }
    else if (!clients.size && pollTimer) { clearInterval(pollTimer); pollTimer = null; }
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

  async function sendCommand(game, cmd) {
    const text = String(cmd || '').replace(/[\r\n]+/g, '\n').trim();
    if (!text) return { ok: false };
    const parts = text.split(/\s+/);
    if (!game || game === 'galaxy') {
      if (liveUdp) {
        const port = states.galaxy?.port || livePort + 1;
        liveUdp.send(Buffer.from(`${text}\n`, 'utf8'), port, '127.0.0.1');
      }
      if (galaxyDir) {
        try { fs.writeFileSync(path.join(galaxyDir, 'live_cmd.txt'), `${text}\n`); } catch (_) {}
      }
      return { ok: true, transport: galaxyDir ? 'fs+udp' : 'udp' };
    }
    if (game === 'sunshine' && parts[0] === 'tp' && parts.length >= 4 && fs.existsSync(liveMemExe)) {
      if (smsRva === null && config.sunshinePort) smsRva = findCoffRva(config.sunshinePort, 'gpMarioOriginal') || 0;
      if (!smsRva) throw new Error('gpMarioOriginal symbol not found in sms.exe.');
      const buf = Buffer.alloc(12);
      buf.writeFloatLE(Number(parts[1]), 0); buf.writeFloatLE(Number(parts[2]), 4); buf.writeFloatLE(Number(parts[3]), 8);
      await memWrite('sms.exe', smsRva, 0x18, buf);
      return { ok: true, transport: 'mem' };
    }
    if (game === 'sm64ds' && parts[0] === 'tp' && parts.length >= 4) {
      const ptr = states.sm64ds?.ptr;
      if (!ptr) throw new Error('SM64 DS player pointer not connected via melonDS GDB stub.');
      const buf = Buffer.alloc(12);
      buf.writeInt32LE(Math.round(Number(parts[1]) * 4096), 0);
      buf.writeInt32LE(Math.round(Number(parts[2]) * 4096), 4);
      buf.writeInt32LE(Math.round(Number(parts[3]) * 4096), 8);
      await gdbQuery(gdbPort, `M${(ptr + 0x60).toString(16)},c:${buf.toString('hex')}`, 400);
      return { ok: true, transport: 'gdb' };
    }
    return { ok: false, note: `Live command "${parts[0]}" is not supported for ${game}.` };
  }

  return { attachStream, sendCommand, close() { if (pollTimer) clearInterval(pollTimer); try { liveUdp?.close(); } catch (_) {} } };
}

module.exports = { createLiveBridge, findCoffRva, gdbPacket };
