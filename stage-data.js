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
  if (game === 'galaxy') return lib.stageData(project);
  if (game === 'sunshine') return { files: new Map([[`${project.base}.szs`, lib.file(project, 'szs').data]]), stage: { scene: project.base }, notes: [] };
  if (game === 'sm64ds') { const number = Number(project.base.slice(6)); return { files: new Map([['stage.nds', lib.build(project)]]), stage: { number, overlay: 8 + number }, notes: [] }; }
  return { files: new Map(), stage: lib.stageRecords(project), notes: [] };
}

// What the level changes, in words other programs can match with what they read: { how, name, label }.
function changes(lib, game, project) {
  const objects = new Map(lib.load(project.base).objects.map(o => [o.id, o])), nameOf = o => game === 'galaxy' ? String(o.key).split(':').pop() : o.type;
  const edited = Object.entries(project.edits || {}).map(([id, edit]) => { const o = objects.get(id); return { how: edit.removed ? 'removed' : 'changed', name: o ? nameOf(o) : id, label: o?.label || id }; });
  return [...edited, ...(project.added || []).map(add => ({ how: 'added', name: nameOf(add), label: add.label || add.type }))];
}

function write(input, folder, config = settings()) {
  const game = input.game || 'sunshine', lib = createLibrary(config)(game), project = challenge.apply(checked(lib, game, input), lib).project, made = stageData(lib, game, project);
  fs.mkdirSync(folder, { recursive: true });
  for (const [name, data] of made.files) { const at = path.join(folder, name); fs.mkdirSync(path.dirname(at), { recursive: true }); fs.writeFileSync(at, data); }
  const out = { format: 'level-editor-stage', version: 1, game, base: project.base, name: project.name, files: [...made.files.keys()], stage: made.stage, notes: made.notes, changes: changes(lib, game, project),
    sources: { galaxy: config.galaxyFiles, galaxy2: config.galaxy2Files, sunshine: config.sunshineDisc, sm64: config.sm64Source, sm64ds: config.sm64dsRom } };
  fs.writeFileSync(path.join(folder, 'level.json'), JSON.stringify(out, null, 1));
  return out;
}

if (require.main === module) {
  const [level, folder] = process.argv.slice(2);
  if (!level || !folder) { console.error('node stage-data.js LEVEL.json FOLDER'); process.exit(2); }
  try { write(JSON.parse(fs.readFileSync(level, 'utf8')), path.resolve(folder)); } catch (error) { console.error(error.message || String(error)); process.exit(1); }
}
module.exports = { write, stageData, changes };
