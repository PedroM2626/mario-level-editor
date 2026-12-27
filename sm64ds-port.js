'use strict';
// Integrates the native Super Mario 64 DS PC Port (tangosdev/sm64ds-decomp, walk_window.exe)
// into the level editor: clones romdata.bin into an isolated SM64DS_ASSET_ROOT, patches the
// stage's overlay (ov008 + stageNumber) with moved/removed objects & start position, updates
// romdata.manifest SHA-256 hashes, and launches walk_window.exe straight into the stage at 60+ FPS HD.
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const { start } = require('./emulator');

const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');
const s16 = v => Math.max(-32768, Math.min(32767, Math.round(v)));
const binary = deg => Math.round(((deg % 360 + 360) % 360) * 65536 / 360) << 16 >> 16;

function ensureJunction(linkPath, targetPath) {
  if (fs.existsSync(linkPath)) return;
  if (fs.existsSync(targetPath)) fs.symlinkSync(targetPath, linkPath, 'junction');
}

function parseManifest(text) {
  const lines = text.split(/\r?\n/);
  const parts = new Map();
  for (let i = 0; i < lines.length; i++) {
    const cols = lines[i].split('\t');
    if (cols[0] === 'part' && cols.length >= 5) {
      parts.set(cols[1], { line: i, offset: Number(cols[2]), size: Number(cols[3]), hash: cols[4] });
    }
  }
  return { lines, parts };
}

function patchRomdata(romdata, manifestText, ds, project) {
  const name = ds.known(project.base), stage = ds.stage(name);
  const ovName = `ov${String(8 + stage.number).padStart(3, '0')}`;
  const { lines, parts } = parseManifest(manifestText);
  const part = parts.get(ovName);
  const out = Buffer.from(romdata);
  if (!part) return { romdata: out, manifest: manifestText, patched: 0 };

  const ov = out.subarray(part.offset, part.offset + part.size);
  const items = new Map(ds.placed(name).map(o => [o.id, o]));
  let patched = 0;

  const makeKey = item => {
    const b = Buffer.alloc(8);
    b.writeUInt16LE(item.kind === 5 ? (item.object | item.args[0] << 9) : item.object, 0);
    b.writeInt16LE(s16(item.position[0]), 2);
    b.writeInt16LE(s16(item.position[1]), 4);
    b.writeInt16LE(s16(item.position[2]), 6);
    return b;
  };

  for (const [id, edit] of Object.entries(project.edits || {})) {
    if (id === `${name}|start|0` && edit.transform) {
      const st = ds.start(name);
      if (st && st.at !== null) {
        const key = Buffer.alloc(6);
        key.writeInt16LE(s16(st.position[0]), 0);
        key.writeInt16LE(s16(st.position[1]), 2);
        key.writeInt16LE(s16(st.position[2]), 4);
        const idx = ov.indexOf(key);
        if (idx >= 2 && idx + 12 <= ov.length) {
          ov.writeInt16LE(s16(edit.transform.position[0]), idx);
          ov.writeInt16LE(s16(edit.transform.position[1]), idx + 2);
          ov.writeInt16LE(s16(edit.transform.position[2]), idx + 4);
          ov.writeInt16LE(binary(edit.transform.rotation[1]), idx + 8);
          patched++;
        }
      }
      continue;
    }
    const item = items.get(id);
    if (!item) continue;
    const key = makeKey(item), idx = ov.indexOf(key);
    if (idx < 0 || idx + item.size > ov.length) continue;
    if (edit.removed) {
      ov.writeInt16LE(-30000, idx + 4); // drop below world bounds while keeping overlay size/pointers intact
      patched++;
      continue;
    }
    const { args } = ds.settled(item, edit.values);
    const t = edit.transform || { position: item.position, rotation: [0, item.yaw, 0] };
    if (item.kind === 5) {
      ov.writeUInt16LE(item.object | (args[0] << 9), idx);
    } else {
      ov.writeUInt16LE(item.object, idx);
      ov.writeInt16LE(args[1], idx + 8);
      ov.writeInt16LE(binary(t.rotation[1]), idx + 10);
      ov.writeInt16LE(args[2], idx + 12);
      ov.writeUInt16LE(args[0], idx + 14);
    }
    ov.writeInt16LE(s16(t.position[0]), idx + 2);
    ov.writeInt16LE(s16(t.position[1]), idx + 4);
    ov.writeInt16LE(s16(t.position[2]), idx + 6);
    patched++;
  }

  if (patched > 0) {
    // Update manifest hashes for total romdata.bin, the modified part, and any sym inside its byte range.
    lines[0] = `# romdata-manifest v1 ${sha256(out)} ${out.length}`;
    const pStart = part.offset, pEnd = part.offset + part.size;
    for (let i = 1; i < lines.length; i++) {
      const cols = lines[i].split('\t');
      if (cols[0] === 'part' && cols[1] === ovName) {
        cols[4] = sha256(out.subarray(pStart, pEnd));
        lines[i] = cols.join('\t');
      } else if (cols[0] === 'sym' && cols.length >= 6) {
        const sOff = Number(cols[3]), sLen = Number(cols[4]);
        if (sOff >= pStart && sOff + sLen <= pEnd) {
          cols[5] = sha256(out.subarray(sOff, sOff + sLen));
          lines[i] = cols.join('\t');
        }
      }
    }
  }
  return { romdata: out, manifest: lines.join('\n'), patched, stageNumber: stage.number };
}

async function playNative({ program, root, ds, project, star = 1, volume = 100 }) {
  const assetRoot = path.dirname(program);
  const srcAssets = path.join(assetRoot, 'build', 'assets');
  const srcRomdata = path.join(srcAssets, 'romdata.bin');
  const srcManifest = path.join(srcAssets, 'romdata.manifest');
  if (!fs.existsSync(srcRomdata) || !fs.existsSync(srcManifest)) {
    throw new Error(`Tango SM64DS PC port assets are not extracted in ${assetRoot}. Run extract_assets.ps1 with a European (ASMP) ROM first.`);
  }

  const dstAssets = path.join(root, 'build', 'assets');
  fs.mkdirSync(dstAssets, { recursive: true });
  for (const folder of ['extracted', 'hd_ui', 'music']) ensureJunction(path.join(root, folder), path.join(assetRoot, folder));
  for (const file of fs.readdirSync(srcAssets)) {
    if (file === 'romdata.bin' || file === 'romdata.manifest') continue;
    const dst = path.join(dstAssets, file);
    if (!fs.existsSync(dst)) fs.copyFileSync(path.join(srcAssets, file), dst);
  }

  const { romdata, manifest, patched, stageNumber } = patchRomdata(
    fs.readFileSync(srcRomdata),
    fs.readFileSync(srcManifest, 'utf8'),
    ds,
    project,
  );
  fs.writeFileSync(path.join(dstAssets, 'romdata.bin'), romdata);
  fs.writeFileSync(path.join(dstAssets, 'romdata.manifest'), manifest);

  const act = Number.isInteger(star) && star >= 1 && star <= 7 ? star : 1;
  const vol = Math.max(0, Math.min(100, Math.round(Number(volume) || 100)));
  const env = {
    ...process.env,
    SM64DS_ASSET_ROOT: root,
    SM64DS_LEVEL: String(stageNumber),
    SM64DS_STAR_FILTER: String(act),
    SM64DS_SKIP_MENU: '1',
    SM64DS_SKIP_INTRO: '1',
    SM64DS_VOLUME: String(vol),
    ...(project.unlockCaps ? { SM64DS_CAPS_SEED: '0x20000' } : {}),
  };
  const pid = await start(program, [], { name: 'walk_window.exe', setting: 'sm64dsPort', cwd: assetRoot, env, wait: 2000 });
  return { pid, message: `SM64 DS Native PC Port (Tango HD 60+ FPS) is opening your level${patched ? ` (${patched} edits applied)` : ''}.` };
}

module.exports = { playNative, patchRomdata, parseManifest };
