'use strict';
// Integrates the native Super Mario 64 DS PC Port (tangosdev/sm64ds-decomp, walk_window.exe)
// using its official LVLM stage-mod format (mods/level-editor/stage/level_XX.lvlm + SM64DS_ROMHACK=level-editor).
// Never modifies romdata.bin, so all 52 stages pass integrity checks and support moved, removed,
// and ADDED objects (standard + simple), start position, skybox, and Red Switch unlock at 60+ FPS HD.
const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');
const { start } = require('./emulator');

const s16 = v => Math.max(-32768, Math.min(32767, Math.round(v)));
const binary = deg => Math.round(((deg % 360 + 360) % 360) * 65536 / 360) << 16 >> 16;

function encodeObject(item, pos, yawDeg, args) {
  if (item.kind === 5) {
    const b = Buffer.alloc(8);
    b.writeUInt16LE((item.object & 0x1ff) | ((args[0] & 0x7f) << 9), 0);
    b.writeInt16LE(s16(pos[0]), 2);
    b.writeInt16LE(s16(pos[1]), 4);
    b.writeInt16LE(s16(pos[2]), 6);
    return b;
  }
  const b = Buffer.alloc(16);
  b.writeUInt16LE(item.object & 0xffff, 0);
  b.writeInt16LE(s16(pos[0]), 2);
  b.writeInt16LE(s16(pos[1]), 4);
  b.writeInt16LE(s16(pos[2]), 6);
  b.writeInt16LE(s16(args[1] || 0), 8);
  b.writeInt16LE(binary(yawDeg || 0), 10);
  b.writeInt16LE(s16(args[2] || 0), 12);
  b.writeUInt16LE((args[0] || 0) & 0xffff, 14);
  return b;
}

// Builds an official LVLM v1 level-edits binary for walk_window.exe.
function buildLvlm(ds, project) {
  const name = ds.known(project.base), stage = ds.stage(name);
  const placed = ds.placed(name), edits = project.edits || {}, added = project.added || [];
  // stage.tables[0] is the misc table (scope 255); stage.tables[1..] are areas 0..7.
  const scopeOf = tbl => { const i = stage.tables.indexOf(tbl); return i <= 0 ? 255 : i - 1; };
  const sections = []; // { scope, type, star, entries: Buffer[] }

  // Group all placed + added objects by (area, kind, star), applying edits/removals/additions.
  const groups = new Map(); // key "area|kind|star" -> { scope, type, star, entries: Buffer[], dirty: bool }
  const bucket = (scope, type, star) => {
    const k = `${scope}|${type}|${star}`;
    let g = groups.get(k);
    if (!g) groups.set(k, g = { scope, type, star, entries: [], dirty: false });
    return g;
  };

  for (const item of placed) {
    if (item.kind !== 0 && item.kind !== 5) continue;
    const area = scopeOf(item.table);
    const edit = edits[item.id];
    if (edit?.removed) { bucket(area, item.kind, item.star).dirty = true; continue; }
    if (edit) {
      const { args, star } = ds.settled(item, edit.values);
      const t = edit.transform || { position: item.position, rotation: [0, item.yaw, 0] };
      if (star !== item.star) bucket(area, item.kind, item.star).dirty = true;
      const g = bucket(area, item.kind, star);
      g.dirty = true;
      g.entries.push(encodeObject(item, t.position, t.rotation[1], args));
    } else {
      bucket(area, item.kind, item.star).entries.push(encodeObject(item, item.position, item.yaw, item.args));
    }
  }

  for (const add of added) {
    if (!add?.source?.id || String(add.source.id).includes('|spot|')) continue;
    try {
      const source = ds.item(add.source.id);
      if (source.kind !== 0 && source.kind !== 5) continue;
      const { args, star } = ds.settled(source, add.values);
      // Place in the nearest existing object's area (or area 0)
      let area = stage.tables.length > 1 ? 0 : 255, bestD = Infinity;
      for (const o of placed) {
        const d = Math.hypot(o.position[0] - add.transform.position[0], o.position[1] - add.transform.position[1], o.position[2] - add.transform.position[2]);
        if (d < bestD) { bestD = d; area = scopeOf(o.table); }
      }
      const g = bucket(area, source.kind, star);
      if (g.entries.length < 255) {
        g.dirty = true;
        g.entries.push(encodeObject(source, add.transform.position, add.transform.rotation[1], args));
      }
    } catch (_) { /* skip incompatible added object */ }
  }

  for (const g of groups.values()) {
    if (g.dirty && g.entries.length <= 255) sections.push(g);
  }

  // Player start / entrance edit (type 1, scope 255, star 0: 16 bytes per entrance record).
  const startEdit = edits[`${name}|start|0`]?.transform;
  if (startEdit && stage.records && stage.module?.data) {
    const entrances = stage.records.filter(r => r.kind === 1);
    if (entrances.length) {
      const d = stage.module.data;
      const entries = entrances.map((r, i) => {
        const rec = Buffer.from(d.subarray(r.at, r.at + 16));
        if (i === 0) {
          rec.writeInt16LE(s16(startEdit.position[0]), 2);
          rec.writeInt16LE(s16(startEdit.position[1]), 4);
          rec.writeInt16LE(s16(startEdit.position[2]), 6);
          rec.writeInt16LE(binary(startEdit.rotation[1] || 0), 10);
        }
        return rec;
      });
      sections.push({ scope: 255, type: 1, star: 0, entries });
    }
  }

  // Stage skybox property (type 240, scope 255, star 0; entry = [field=0, skyId, padLo=0, padHi=0]).
  if (project.sky !== undefined && project.sky !== '') {
    const sky = Number(project.sky);
    if (Number.isInteger(sky) && sky >= 0 && sky <= 10) {
      const prop = Buffer.from([0, sky, 0, 0]);
      sections.push({ scope: 255, type: 240, star: 0, entries: [prop] });
    }
  }

  if (!sections.length) return { data: null, sections: 0, stageNumber: stage.number };

  const chunks = [];
  const head = Buffer.alloc(8);
  head.write('LVLM', 0, 'ascii');
  head[4] = 1; // version 1
  head[5] = stage.number & 0xff;
  head.writeUInt16LE(sections.length, 6);
  chunks.push(head);

  for (const s of sections) {
    const sh = Buffer.alloc(6);
    sh[0] = s.scope & 0xff;
    sh[1] = s.type & 0xff;
    sh[2] = s.star & 0xff;
    sh[3] = 0; // reserved
    sh.writeUInt16LE(s.entries.length, 4);
    chunks.push(sh, ...s.entries);
  }

  return { data: Buffer.concat(chunks), sections: sections.length, stageNumber: stage.number };
}

const CHARACTERS = ['Mario', 'Luigi', 'Wario', 'Yoshi'];

// Patch player jump/run/strength tables directly in walk_window.exe RAM via live_mem.exe.
function applyRamPhysics(liveMem, physics) {
  if (!liveMem || !fs.existsSync(liveMem) || !physics || !Object.keys(physics).length) return { applied: 0, unsupported: [] };
  const cmds = [];
  let applied = 0;
  const unsupported = [];

  // 1. Jump combo words: [42*4096, 52*4096, 69*4096]
  if (physics.jump || physics.doubleJump || physics.tripleJump) {
    cmds.push('scan walk_window.exe 00a002000040030000500400');
    const b = Buffer.alloc(12);
    b.writeInt32LE(Math.round((physics.jump?.[0] ?? 42) * 4096), 0);
    b.writeInt32LE(Math.round((physics.doubleJump?.[0] ?? 52) * 4096), 4);
    b.writeInt32LE(Math.round((physics.tripleJump?.[0] ?? 69) * 4096), 8);
    cmds.push(`swrite walk_window.exe 0 ${b.toString('hex')}`);
    applied++;
  }
  // 2. Run speed halfwords (LEGS): [0x0e66, 0x0ccc, 0x0c00, 0x0ccc] (factor of 40)
  const runKeys = ['runMario', 'runLuigi', 'runWario', 'runYoshi'];
  if (runKeys.some(k => physics[k])) {
    const def = [0x0e66, 0x0ccc, 0x0c00, 0x0ccc];
    cmds.push('scan walk_window.exe 660ecc0c000ccc0c');
    const b = Buffer.alloc(8);
    runKeys.forEach((k, i) => b.writeUInt16LE(physics[k]?.[0] !== undefined ? Math.max(1, Math.min(65535, Math.round(physics[k][0] / 40 * 4096))) : def[i], i * 2));
    cmds.push(`swrite walk_window.exe 0 ${b.toString('hex')}`);
    applied++;
  }
  // 3. Jump strength halfwords (STRENGTH): [0x1000, 0x1000, 0x0d1e, 0x0e66]
  const strKeys = ['strengthMario', 'strengthLuigi', 'strengthWario', 'strengthYoshi'];
  if (strKeys.some(k => physics[k])) {
    const def = [0x1000, 0x1000, 0x0d1e, 0x0e66];
    cmds.push('scan walk_window.exe 001000101e0d660e');
    const b = Buffer.alloc(8);
    strKeys.forEach((k, i) => b.writeUInt16LE(physics[k]?.[0] !== undefined ? Math.max(1, Math.min(65535, Math.round(physics[k][0] * 4096))) : def[i], i * 2));
    cmds.push(`swrite walk_window.exe 0 ${b.toString('hex')}`);
    applied++;
  }
  for (const k of ['groundPace', 'enemyPace', 'gravity']) if (physics[k]?.[0] !== undefined && physics[k][0] !== 1) unsupported.push(k);
  if (!cmds.length) return { applied: 0, unsupported };
  cmds.push('quit');
  const res = spawnSync(liveMem, [], { input: `${cmds.join('\n')}\n`, encoding: 'utf8', timeout: 3000, windowsHide: true });
  const okCount = (res.stdout || '').split(/\r?\n/).filter(l => l.trim() === 'OK').length;
  return { applied: okCount, unsupported };
}

async function playNative({ program, liveMem = '', ds, project, star = 1, character = 'Mario', volume = 100 }) {
  const assetRoot = path.dirname(program);
  const srcRomdata = path.join(assetRoot, 'build', 'assets', 'romdata.bin');
  if (!fs.existsSync(srcRomdata)) {
    throw new Error(`Tango SM64DS PC port assets are not extracted in ${assetRoot}. Run extract_assets.ps1 with a European (ASMP) ROM first.`);
  }

  const { data, sections, stageNumber } = buildLvlm(ds, project);
  const modDir = path.join(assetRoot, 'mods', 'level-editor');
  const stageDir = path.join(modDir, 'stage');
  fs.rmSync(stageDir, { recursive: true, force: true });
  if (data) {
    fs.mkdirSync(stageDir, { recursive: true });
    fs.writeFileSync(path.join(modDir, 'mod.json'), JSON.stringify({
      id: 'level-editor', name: 'Mario Level Editor', version: '1.0.0', kind: 'files', type: 'romhack', game: 'sm64ds', api: 1,
    }, null, 2));
    fs.writeFileSync(path.join(stageDir, `level_${String(stageNumber).padStart(2, '0')}.lvlm`), data);
  }

  const act = Number.isInteger(star) && star >= 1 && star <= 7 ? star : 1;
  const vol = Math.max(0, Math.min(100, Math.round(Number(volume) || 100)));
  const charIdx = Math.max(0, CHARACTERS.indexOf(character));
  const lives = Number.isInteger(project.lives) && project.lives >= 1 && project.lives <= 99 ? project.lives : 0;
  const env = {
    ...process.env,
    SM64DS_ASSET_ROOT: assetRoot,
    SM64DS_LEVEL: String(stageNumber),
    SM64DS_STAR_FILTER: String(act),
    SM64DS_SKIP_MENU: '1',
    SM64DS_SKIP_INTRO: '1',
    SM64DS_SMOOTH_MOTION: '1',
    SM64DS_FRAME_RATE: '120',
    SM64DS_VSYNC: '1',
    SM64DS_SMOOTH_MODELS: '1',
    SM64DS_HD_TEXTURES: '1',
    SM64DS_TEXTURE_FILTER: '1',
    SM64DS_ANTI_ALIASING: '1',
    SM64DS_WIDE_DRAWING: '1',
    SM64DS_CHARS_FROM_START: '1',
    SM64DS_CHARACTER: String(charIdx),
    SM64DS_FORCE_CHAR: String(charIdx),
    SM64DS_VOLUME: String(vol),
    ...(lives ? { SM64DS_LIVES_POKE: String(lives) } : {}),
    ...(project.retry ? { SM64DS_KEEP_LIVES: '1' } : {}),
    ...(data ? { SM64DS_ROMHACK: 'level-editor' } : {}),
    ...(project.unlockCaps ? { SM64DS_CAPS_SEED: '0x20000' } : {}),
  };
  const pid = await start(program, [], { name: 'walk_window.exe', setting: 'sm64dsPort', cwd: assetRoot, env, wait: 2200 });
  const phys = applyRamPhysics(liveMem, project.physics);
  const notes = [];
  if (sections) notes.push(`${sections} LVLM section${sections === 1 ? '' : 's'}`);
  if (phys.applied) notes.push(`${phys.applied} speed/jump table${phys.applied === 1 ? '' : 's'} patched in RAM`);
  const warn = phys.unsupported.length ? ` (Note: ${phys.unsupported.join('/')} require melonDS)` : '';
  return { pid, message: `SM64 DS Native PC Port (Tango HD 120 FPS) opened${notes.length ? `: ${notes.join(', ')}` : ''}.${warn}` };
}

module.exports = { playNative, buildLvlm };
