'use strict';
// Writes a saved level as the game's own files with the edits in them, for other programs that read those files.
//   node stage-data.js LEVEL.json FOLDER
// FOLDER/level.json says what is there: { game, base, name, files, stage, notes, changes, sources }. The files hold data of your own copy of
// the game: keep them to yourself.
const fs = require('fs'), path = require('path');
const { createLibrary, settings, checked } = require('./server');
const challenge = require('./challenge');

// { files: Map(name in the folder → data), stage: what tells the stage in the game's own terms, notes }
function stageData(lib, game, project) {
  if (/^galaxy/.test(game)) return lib.stageData(project);
  if (game === 'sunshine') return { files: new Map([[`${project.base}.szs`, lib.file(project, 'szs').data]]), stage: { scene: project.base }, notes: [] };
  if (game === 'sm64ds') { const number = Number(project.base.slice(6)); return { files: new Map([['stage.nds', lib.build(project)]]), stage: { number, overlay: 8 + number }, notes: [] }; }
  return { files: new Map(), stage: lib.stageRecords(project), notes: [] };
}

// What the level changes, in words other programs can match with what they read: { how, name, label }.
function changes(lib, game, project) {
  const objects = new Map(lib.load(project.base).objects.map(o => [o.id, o])), nameOf = o => /^galaxy/.test(game) ? String(o.key).split(':').pop() : o.type;
  const edited = Object.entries(project.edits || {}).map(([id, edit]) => { const o = objects.get(id); return { how: edit.removed ? 'removed' : 'changed', name: o ? nameOf(o) : id, label: o?.label || id }; });
  return [...edited, ...(project.added || []).map(add => ({ how: 'added', name: nameOf(add), label: add.label || add.type }))];
}

// Aggregate physics ratios (gravityScale, jumpScale, runScale) relative to vanilla defaults for simulators such as orbit-rl-lab.
function playerPhysicsSummary(lib, game, project) {
  const phys = project.physics || {};
  if (!Object.keys(phys).length) return {};
  const round4 = v => Math.round(v * 10000) / 10000;
  const mean = arr => arr.length ? round4(arr.reduce((a, b) => a + b, 0) / arr.length) : undefined;
  const out = {};
  if (/^galaxy/.test(game)) {
    const known = new Map((lib.facts?.physics || []).map(f => [f.name, f]));
    const ratio = name => {
      const f = known.get(name), edits = phys[name];
      if (!f || !edits) return null;
      const base = f.values?.[0], val = edits[0];
      return base && Number.isFinite(val) && val > 0 ? val / base : null;
    };
    const g = [ratio('mGravityJumping'), ratio('mGravity')].filter(v => v !== null);
    const j = [ratio('mJumpHeight')].filter(v => v !== null);
    const r = [ratio('mWalkSpeed'), ratio('mRunSpeed')].filter(v => v !== null);
    if (g.length) out.gravityScale = mean(g);
    if (j.length) out.jumpScale = mean(j);
    if (r.length) out.runScale = mean(r);
  } else if (game === 'sm64') {
    if (Number.isFinite(phys.gravity?.[0]) && phys.gravity[0] > 0) out.gravityScale = round4(phys.gravity[0] / 4);
    if (Number.isFinite(phys.jump?.[0]) && phys.jump[0] > 0) out.jumpScale = round4(phys.jump[0] / 42);
    if (Number.isFinite(phys.runSpeed?.[0]) && phys.runSpeed[0] > 0) out.runScale = round4(phys.runSpeed[0] / 32);
  } else if (game === 'sm64ds') {
    if (Number.isFinite(phys.gravity?.[0]) && phys.gravity[0] > 0) out.gravityScale = round4(phys.gravity[0]);
    if (Number.isFinite(phys.jump?.[0]) && phys.jump[0] > 0) out.jumpScale = round4(phys.jump[0] / 42);
    if (Number.isFinite(phys.runMario?.[0]) && phys.runMario[0] > 0) out.runScale = round4(phys.runMario[0] / 36);
  } else if (game === 'sunshine' && typeof lib.physics === 'function') {
    try {
      const fields = lib.physics(project.base, project), buckets = { gravity: [], jump: [], run: [] };
      for (const f of fields) {
        if (!f.kind || !buckets[f.kind] || !phys[f.name]?.[0] || !f.values?.[0]) continue;
        const v = phys[f.name][0] / f.values[0];
        if (Number.isFinite(v) && v > 0) buckets[f.kind].push(v);
      }
      if (buckets.gravity.length) out.gravityScale = mean(buckets.gravity);
      if (buckets.jump.length) out.jumpScale = mean(buckets.jump);
      if (buckets.run.length) out.runScale = mean(buckets.run);
    } catch (_) {}
  }
  return out;
}

function write(input, folder, config = settings()) {
  const game = input.game || 'sunshine', lib = createLibrary(config)(game), project = challenge.apply(checked(lib, game, input), lib).project, made = stageData(lib, game, project);
  const playerPhysics = playerPhysicsSummary(lib, game, project);
  fs.mkdirSync(folder, { recursive: true });
  for (const [name, data] of made.files) { const at = path.join(folder, name); fs.mkdirSync(path.dirname(at), { recursive: true }); fs.writeFileSync(at, data); }
  const notes = [...made.notes];
  if (Object.keys(playerPhysics).length) notes.push(`player physics scales exported: ${Object.entries(playerPhysics).map(([k, v]) => `${k}=${v}`).join(', ')}`);
  // Both Galaxy games are 'galaxy' to the programs that read this; stage.game tells which.
  const out = { format: 'level-editor-stage', version: 1, game: game === 'galaxy2' ? 'galaxy' : game, base: project.base, name: project.name, files: [...made.files.keys()], stage: made.stage, notes, changes: changes(lib, game, project),
    ...(Object.keys(playerPhysics).length && { playerPhysics }),
    sources: { galaxy: config.galaxyFiles, galaxy2: config.galaxy2Files, sunshine: config.sunshineDisc, sm64: config.sm64Source, sm64ds: config.sm64dsRom } };
  fs.writeFileSync(path.join(folder, 'level.json'), JSON.stringify(out, null, 1));
  return out;
}

if (require.main === module) {
  const [level, folder] = process.argv.slice(2);
  if (!level || !folder) { console.error('node stage-data.js LEVEL.json FOLDER'); process.exit(2); }
  try { write(JSON.parse(fs.readFileSync(level, 'utf8')), path.resolve(folder)); } catch (error) { console.error(error.message || String(error)); process.exit(1); }
}
module.exports = { write, stageData, changes, playerPhysicsSummary };
