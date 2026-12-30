'use strict';
// Multi-stage pack / campaign export across all 5 games.
// Merges multiple edited stage projects into a single Nebula mod, sm64coopdx Lua pack,
// patched ROM (best-effort per stage), or Sunshine .szs bundle.
const fs = require('fs'), path = require('path');
const { modId, withSettings, settingsOf } = require('./galaxy');
const { luaPack } = require('./sm64-coop');

const slug = name => String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'pack';

function writeRel(root, rel, data) {
  const at = path.join(root, rel);
  fs.mkdirSync(path.dirname(at), { recursive: true });
  fs.writeFileSync(at, data);
}

// Merge Galaxy projects' patches, files, physics, texts, music, and ownModels into one Nebula mod folder.
function exportGalaxyPack({ projects, lib, outDir, code, name }) {
  const packName = String(name || 'Level Pack').slice(0, 60);
  const id = modId(packName);
  const mergedPatches = {};
  const mergedFiles = new Map();
  const mergedLines = {};
  const classes = new Map();
  const conflicts = [];
  let combinedPhysics = {}, combinedPhysics2 = {};
  let hasCode = false;

  fs.mkdirSync(outDir, { recursive: true });
  const told = new Map();
  const tmpRoot = path.join(outDir, `.tmp-${Date.now()}`);
  try {
    for (const p of projects) {
      const sub = path.join(tmpRoot, slug(p.name || p.base));
      const built = lib.buildMod(p, sub, { code });
      const baseDir = path.join(sub, 'layers/base');

      // Merge luma.json pre_standard classes if present.
      try {
        const meta = JSON.parse(fs.readFileSync(path.join(sub, 'luma.json'), 'utf8'));
        for (const c of meta.pre_standard?.layers?.base?.object_classes || []) classes.set(c.name, c);
        if (meta.code) hasCode = true;
      } catch (_) {}

      // Merge patches
      const patchDir = path.join(baseDir, 'patches');
      if (fs.existsSync(patchDir)) {
        const walk = (d, rel = '') => {
          for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const full = path.join(d, e.name), r = rel ? `${rel}/${e.name}` : e.name;
            if (e.isDirectory()) walk(full, r);
            else if (e.name.endsWith('.json')) {
              const incoming = JSON.parse(fs.readFileSync(full, 'utf8'));
              if (!mergedPatches[r]) mergedPatches[r] = incoming;
              else {
                const cur = mergedPatches[r];
                conflicts.push({ stage: p.name || p.base, table: r });
                cur.set = [...(cur.set || []), ...(incoming.set || [])];
                cur.add = [...(cur.add || []), ...(incoming.add || [])];
                cur.remove = [...(cur.remove || []), ...(incoming.remove || [])];
                if (!cur.set.length) delete cur.set;
                if (!cur.add.length) delete cur.add;
                if (!cur.remove.length) delete cur.remove;
              }
            }
          }
        };
        walk(patchDir);
      }

      // Merge files
      const fileDir = path.join(baseDir, 'files');
      if (fs.existsSync(fileDir)) {
        const walk = (d, rel = '') => {
          for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const full = path.join(d, e.name), r = rel ? `${rel}/${e.name}` : e.name;
            if (e.isDirectory()) walk(full, r);
            else mergedFiles.set(r, fs.readFileSync(full));
          }
        };
        walk(fileDir);
      }

      // Merge messages
      const msgFile = path.join(baseDir, 'merge/MessageData/messages.json');
      if (fs.existsSync(msgFile)) {
        try { Object.assign(mergedLines, JSON.parse(fs.readFileSync(msgFile, 'utf8')).lines || {}); } catch (_) {}
      }

      if (p.physics) combinedPhysics = { ...combinedPhysics, ...p.physics };
      if (p.physics2) combinedPhysics2 = { ...combinedPhysics2, ...p.physics2 };
      if (built.numbers > 0) hasCode = true;
      // What the code is told (numbers of the player, music, lives, introductions); where two stages differ, the later one's holds.
      const dll = path.join(sub, 'code/windows-x64/mod.dll');
      if (fs.existsSync(dll)) for (const line of settingsOf(fs.readFileSync(dll)).split('\n').filter(Boolean)) { const [kind, ...rest] = line.split(' '); told.set(/^(number|luigi)$/.test(kind) ? `${kind} ${rest[0]} ${rest[1]}` : kind === 'skipintro' ? line : kind, line); }
    }

    writeRel(outDir, 'luma.json', JSON.stringify({
      format: '1.0',
      id,
      version: '1.0.0',
      name: packName,
      summary: `Pack of ${projects.length} stages exported from Mario level editor.`.slice(0, 120),
      authors: ['level-editor'],
      game: { id: 'RMG', regions: [lib.gameId || 'RMGE01'] },
      layers: [{ name: 'base' }],
      ...(classes.size ? { pre_standard: { layers: { base: { object_classes: [...classes.values()] } } } } : {}),
      ...(hasCode ? { code: { platforms: ['windows-x64'] } } : {}),
    }, null, 2));

    fs.mkdirSync(path.join(outDir, 'layers/base'), { recursive: true });
    for (const [r, patch] of Object.entries(mergedPatches)) writeRel(outDir, `layers/base/patches/${r}`, JSON.stringify(patch, null, 1));
    for (const [r, data] of mergedFiles) writeRel(outDir, `layers/base/files/${r}`, data);
    if (Object.keys(mergedLines).length) writeRel(outDir, 'layers/base/merge/MessageData/messages.json', JSON.stringify({ lines: mergedLines }, null, 1));
    if (hasCode && code && fs.existsSync(code)) writeRel(outDir, 'code/windows-x64/mod.dll', withSettings(fs.readFileSync(code), [...told.values(), ''].join('\n')));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
  return { folder: outDir, stages: projects.length, tables: Object.keys(mergedPatches).length, files: mergedFiles.size, conflicts };
}

function exportPack({ game, projects, lib, outDir, code, name, kind = 'default' }) {
  if (!Array.isArray(projects) || !projects.length) throw new Error('Select at least one stage to export in the pack.');
  const packName = String(name || `${game}-pack`).slice(0, 60);
  if (game === 'galaxy') {
    const res = exportGalaxyPack({ projects, lib, outDir, code, name: packName });
    return { ...res, message: `Exported Galaxy pack ${outDir} (${res.stages} stages, ${res.tables} tables${res.conflicts.length ? `, ${res.conflicts.length} merged table overlap(s)` : ''}).` };
  }
  if (game === 'galaxy2') {
    // Whole files of the disc: where two stages change the same one, the later stage's stays.
    const files = new Map(), conflicts = [];
    projects = projects.map((project, i) => ({ ...project, tempoSlot: i }));  // each its own switch: the speeds differ
    for (const project of projects) for (const [at, data] of lib.discFiles(project)) { if (files.has(at) && !files.get(at).equals(data)) conflicts.push(at); files.set(at, data); }
    if (!files.size) throw new Error('These levels change nothing yet.');
    require('./dolphin').exportRiivolution({ folder: outDir, id: path.basename(outDir), name: packName, files, memory: lib.memory(projects) });
    return { folder: outDir, stages: projects.length, files: files.size, conflicts, message: `Exported Galaxy 2 pack ${outDir} (${projects.length} stages, ${files.size} files). It holds files of your disc: keep it to yourself.${conflicts.length ? ` More than one stage changes ${[...new Set(conflicts)].join(', ')}: the last one's is in the pack.` : ''}` };
  }
  fs.mkdirSync(outDir, { recursive: true });
  if (game === 'sm64' && kind !== 'rom') {
    const lua = luaPack(lib, projects, { name: packName });
    const file = path.join(outDir, `${slug(packName)}.lua`);
    fs.writeFileSync(file, lua);
    return { folder: outDir, file, stages: projects.length, message: `Exported sm64coopdx Lua pack ${file} (${projects.length} stages).` };
  }
  if (game === 'sm64' || game === 'sm64ds') {
    // Patch a single ROM sequentially across projects by swapping lib.rom/cart base in memory safely.
    const ext = game === 'sm64' ? 'z64' : 'nds';
    const file = path.join(outDir, `${slug(packName)}.${ext}`);
    let currentRom = null;
    const origRom = lib.rom;
    const origCartData = lib.cart?.data;
    try {
      for (const p of projects) {
        if (currentRom && game === 'sm64') lib.rom = currentRom;
        if (currentRom && game === 'sm64ds' && lib.cart) lib.cart.data = currentRom;
        currentRom = lib.build(p);
      }
    } finally {
      if (game === 'sm64') lib.rom = origRom;
      if (game === 'sm64ds' && lib.cart && origCartData) lib.cart.data = origCartData;
    }
    fs.writeFileSync(file, currentRom);
    return { folder: outDir, file, stages: projects.length, message: `Exported ${game.toUpperCase()} pack ROM ${file} (${projects.length} stages).` };
  }
  if (game === 'sunshine') {
    const manifest = { format: 'mle-sunshine-pack', version: 1, name: packName, stages: [] };
    for (const p of projects) {
      const { name: fname, data } = lib.file(p, 'szs');
      fs.writeFileSync(path.join(outDir, fname), data);
      manifest.stages.push({ base: p.base, name: p.name, file: fname });
    }
    fs.writeFileSync(path.join(outDir, 'pack.json'), JSON.stringify(manifest, null, 2));
    return { folder: outDir, stages: projects.length, message: `Exported Sunshine pack ${outDir} (${projects.length} .szs archives + pack.json).` };
  }
  throw new Error(`Unsupported game for pack export: ${game}.`);
}

module.exports = { exportPack, exportGalaxyPack };
