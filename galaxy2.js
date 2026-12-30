'use strict';
// Super Mario Galaxy 2, a game of its own: its stages, objects and numbers are read from its own disc files, kept in its
// own form, and played by its own engine in Dolphin (dolphin.js). It shares with galaxy.js what the two games' tables
// have in common. A stage here is several archives: <zone>Map, Design, Sound and Light. The tables of Map keep their
// names; those of the others have the archive's name before them, so every row goes back where it came from.
const fs = require('fs'), path = require('path');
const { bcsv, writeBcsv, hash, hex } = require('./formats');
const { Galaxy, patched, humanize } = require('./galaxy');

// Columns only Galaxy 2 has, found by their hashes.
const COLUMNS = ['AreaShapeNo', 'SW_AWAKE', 'SW_PARAM', 'ParamScale', 'ParentId', 'GeneratorID', 'ClassName', 'PowerStarType', 'CometLimitTimer', 'WorldNo'];
const PARTS = ['Map', 'Design', 'Sound', 'Light'];
const PART = /^(Design|Sound|Light)\/(.+)$/;
const TITLES = {
  IslandFleetGalaxy: 'Sky Station Galaxy', YosshiHomeGalaxy: 'Yoshi Star Galaxy', RedBlueExGalaxy: 'Flip-Swap Galaxy', MarioFaceShipGalaxy: 'Starship Mario',
  DigMineGalaxy: 'Spin-Dig Galaxy', FlowerHighlandGalaxy: 'Fluffy Bluff Galaxy', CloudGardenGalaxy: 'Cloudy Court Galaxy', WanwanFactoryGalaxy: 'Chompworks Galaxy',
  TropicalResortGalaxy: 'Starshine Beach Galaxy', HoneyBeeVillageGalaxy: 'Honeybloom Galaxy',
};

// The players' numbers, in MarioConst.arc: the fields Galaxy 1's table has, one after the other without gaps. Up to
// STOP the two games' values agree, so the names are certain; past it Galaxy 2 has more swimming numbers.
const STOP = 'mSwimRingDashChargeTime', UNSURE = new Set(['mInertiaStop', 'mInertiaTurnSlip']), SIZE = 1929;
const BYTES = { f: 4, i: 4, h: 2, H: 2, B: 1 };
function playerFields(source) {
  const list = fs.readFileSync(path.join(source, 'native/petari/src/Game/Player/MarioConstFields.inc'), 'utf8'), out = [];
  let at = 0;
  for (const [, name, kind, count] of list.matchAll(/\{"(\w+)",[^']*'(\w)', (\d+)\}/g)) {
    if (name === STOP) return out;
    if (name === 'mInertiaStop') at += 4;  // one more number here
    if (!BYTES[kind]) return [];
    if (!UNSURE.has(name)) out.push({ name, kind, at, count: Number(count) });
    at += BYTES[kind] * count;
  }
  return [];
}
const readNumber = (data, kind, at) => kind === 'f' ? Number(data.readFloatBE(at).toPrecision(7)) : kind === 'i' ? data.readInt32BE(at) : kind === 'h' ? data.readInt16BE(at) : kind === 'H' ? data.readUInt16BE(at) : data[at];
const LIMITS = { i: [-2147483648, 2147483647], h: [-32768, 32767], H: [0, 65535], B: [0, 255] };
function writeNumber(data, { name, kind, at }, index, value) {
  const to = at + index * BYTES[kind], limits = LIMITS[kind];
  if (limits && (value < limits[0] || value > limits[1])) throw new Error(`${name} cannot be ${value}: from ${limits[0]} to ${limits[1]}.`);
  if (kind === 'f') data.writeFloatBE(value, to); else if (kind === 'i') data.writeInt32BE(value, to); else if (kind === 'h') data.writeInt16BE(value, to); else if (kind === 'H') data.writeUInt16BE(value, to); else data[to] = value;
}

// The button one pounds, for some seconds on. The game slows down what has its number in SW_PARAM, to ParamScale: only
// moving platforms and these kinds look at them (found in the program; the enemies among them have turns of their own).
const BUTTON = 'HipDropTimerSwitch';
const SLOWED = /^(WaterPressure|FirePressure|FirePressureRadiate|GCaptureTarget)$/, SLOWED_ENEMIES = /^(Birikyu|BirikyuWithFace|Dossun|Onimasu|OnimasuJump|OnimasuPivot|Peto|JumpBeamer|JumpEmitter)$/;
// Switches of a whole galaxy (1000 to 1127) that no stage of the disc has anywhere.
const UNUSED = [1126, 1123, 1122, 1118, 1117, 1116, 1113, 1109, 1104, 1098, 1097, 1095, 1094, 1093, 1091, 1089, 1086, 1084, 1083, 1082, 1081, 1078, 1076, 1074, 1073, 1069, 1068, 1064, 1059, 1057, 1056, 1054, 1053, 1049, 1048, 1047, 1046, 1045, 1043, 1038];
const LINK = /^SW_/;
// Its tail is a chain that flies apart, and stops the game, when it takes two turns in one frame.
const CHAINED = /^DinoPackun(Vs\d|Baby)$/;

class Galaxy2 extends Galaxy {
  get game() { return 'galaxy2'; }
  get discId() { return 'SB4E01'; }
  get firstShown() { return 'IslandFleetGalaxy'; }
  // a folder for each zone, with its archives
  stageNames() { return fs.readdirSync(this.stageDir).filter(name => fs.existsSync(path.join(this.stageDir, name, `${name}Map.arc`))).sort(); }
  label(scene) { return TITLES[scene] ? `${TITLES[scene]} (${scene})` : humanize(scene); }

  // What the first game's source tells of names holds here too; which class an object is comes from this disc.
  readFacts(cache, source, install) {
    const known = super.readFacts(cache, source, install), facts = { ...known, columns: { ...known.columns }, objects: { ...known.objects } };
    for (const name of [...COLUMNS, ...this.names]) facts.columns[hex(hash(name))] ||= name;
    this.facts = facts;
    const table = this.object('ProductMapObjDataTable')?.get('productmapobjdatatable.bcsv');
    for (const row of table ? bcsv(table, facts.columns).rows : []) {
      const type = row.ClassName, key = String(row.ModelName).toLowerCase(), like = type && Object.values(known.objects).find(o => o.class === type);
      if (type) facts.objects[key] = { name: row.ModelName, class: type, folder: like?.folder || 'MapObj', form: '', args: known.objects[key]?.class === type ? known.objects[key].args : {} };
    }
    facts.physics = this.playerNumbers(source);
    return facts;
  }
  playerNumbers(source) {
    const files = this.object('MarioConst'), mario = files?.get('marioconst.bin'), luigi = files?.get('luigiconst.bin');
    if (mario?.length !== SIZE || luigi?.length !== SIZE) return [];
    const read = (data, f) => Array.from({ length: f.count }, (_, i) => readNumber(data, f.kind, f.at + i * BYTES[f.kind]));
    return playerFields(source).map(f => ({ ...f, whole: f.kind !== 'f', values: read(mario, f), luigi: read(luigi, f) }));
  }

  partFile(zone, part) { return path.join(this.stageDir, zone, `${zone}${part}.arc`); }
  stage(scene) {
    const key = `stage|${this.known(scene)}`;
    if (this.archives.has(key)) return this.read(key);
    const out = new Map();
    for (const part of PARTS) {
      const file = this.partFile(scene, part);
      if (fs.existsSync(file)) for (const [name, data] of this.archive.rarc(fs.readFileSync(file))) if (part !== 'Light' || name.endsWith('.bcsv')) out.set(part === 'Map' ? name : `${part}/${name}`, data);
    }
    return this.keep(key, out);
  }
  scenarioFile(scene) { return this.partFile(scene, 'Scenario'); }
  // Every table is written whole, so a row is told by its place in it.
  keyOf() { return ['#']; }
  // Texts, songs and models of the player's own go through Nebula, which runs Galaxy 1 only.
  texts() { return new Map(); }
  ownTable() { return null; }

  // --- Slow motion ---
  slowed(row, table) {
    if (!('SW_PARAM' in row && 'ParamScale' in row)) return '';
    const type = this.facts.objects[String(row.name || '').toLowerCase()]?.class || row.name;
    return SLOWED_ENEMIES.test(type) ? 'enemy' : table === 'mappartsinfo' || SLOWED.test(type) ? 'thing' : '';
  }
  properties(id) {
    const out = super.properties(id), { row, file } = this.row(id), table = file.split('/').pop();
    const say = (name, label, help) => { const c = out.columns.find(c => c.name === name); if (c) Object.assign(c, { label, help, main: true }); };
    if (row.name === BUTTON) {
      out.button = true;
      say('Obj_arg0', 'Time it stays on', 'In frames: 60 are one second');
      say('Obj_arg1', 'Ticking sound', 'Which of its sounds; -1 is the usual one');
      say('Obj_arg2', 'Look of the screen', '2 is the grey of slow motion; -1 changes nothing');
      say('SW_A', 'Switch it turns on', 'Give this number to whatever should answer to the button. Below 1000 it holds in its zone, from 1000 on in the whole galaxy');
    } else if (this.slowed(row, table)) {
      say('SW_PARAM', 'Slow motion: switch', 'The number the button turns on ("Switch it turns on"). -1: never slowed');
      say('ParamScale', 'Slow motion: speed', 'Its speed while that switch is on: 0.2 is a fifth, 2 is twice as fast');
    }
    return out;
  }
  // The buttons that change the speed of the whole map, and what that asks of the level: null, or { number, speed, enemies (their speed), buttons }.
  // slot: which of the free switches, for several levels in one pack.
  tempo(project, slot = 0) {
    const { buttons = [], speed = 0.2 } = project.tempo || {}, added = new Map((project.added || []).map(a => [a.uid, a]));
    const there = [...new Set(buttons)].filter(id => added.has(id) ? this.row(added.get(id).source.id).row.name === BUTTON : this.zones(project.base).some(z => z.name === String(id).split('|')[0]) && !project.edits?.[id]?.removed && this.row(id).row.name === BUTTON);
    if (!there.length) return null;
    if (!Number.isFinite(speed) || speed < 0.05 || speed > 5) throw new Error('The speed of the map goes from 0.05 to 5.');
    const taken = new Set([...Object.values(project.edits || {}), ...(project.added || [])].flatMap(({ values }) => Object.entries(values || {}).filter(([name]) => LINK.test(name)).map(([, value]) => value)));
    const number = 1000 + (UNUSED.map(n => n - 1000).filter(n => !taken.has(n + 1000))[slot] ?? NaN);
    if (!number) throw new Error('No switch is left for the speed of the map.');
    const chained = speed > 1 && (this.zones(project.base).some(z => this.placed(z.name).some(o => CHAINED.test(o.row.name) && !project.edits?.[o.id]?.removed)) || [...added.values()].some(a => CHAINED.test(this.row(a.source.id).row.name)));
    return { number, speed, enemies: chained ? 1 : speed, buttons: there };
  }
  // The same level with the numbers written in: the button gets a switch of the whole galaxy, and what can be slowed follows it.
  // The stage's own slow motion joins in: what its buttons slowed, and those buttons. What was given a number by hand stays as it is.
  withTempo(project, slot) {
    const tempo = this.tempo(project, slot);
    if (!tempo) return project;
    const out = { ...project, edits: { ...project.edits }, added: (project.added || []).map(a => ({ ...a })) }, chosen = new Set(tempo.buttons), added = new Map(out.added.map(a => [a.uid, a]));
    const key = (zone, n) => n >= 1000 ? `|${n}` : `${zone}|${n}`, zoneOf = a => a.zone || project.base;
    const now = (a, row, name) => a.values?.[name] ?? (LINK.test(name) && this.isBare(a, zoneOf(a)) ? -1 : row[name]);
    const things = [];
    for (const zone of new Set(this.zones(project.base).map(z => z.name))) for (const item of this.placed(zone)) {
      const edit = out.edits[item.id];
      if (item.table === 'rail' || edit?.removed) continue;
      things.push({ id: item.id, zone, row: item.row, table: item.table, own: edit?.values || {}, now: name => edit?.values?.[name] ?? item.row[name], put: values => { out.edits[item.id] = { ...edit, values: { ...edit?.values, ...values } }; } });
    }
    for (const a of added.values()) { const { row, file } = this.row(a.source.id); things.push({ id: a.uid, zone: zoneOf(a), row, table: file.split('/').pop(), own: a.values || {}, now: name => now(a, row, name), put: values => { a.values = { ...a.values, ...values }; } }); }
    const kinds = new Map(things.filter(t => !('SW_PARAM' in t.own)).map(t => [t, this.slowed(t.row, t.table)]).filter(([, kind]) => kind));
    const before = new Set([...kinds.keys()].filter(t => t.now('SW_PARAM') >= 0).map(t => key(t.zone, t.now('SW_PARAM')))), old = new Set();
    for (const t of things) if (t.row.name === BUTTON && (chosen.has(t.id) || before.has(key(t.zone, t.now('SW_A'))))) {
      if (t.now('SW_A') >= 0) old.add(key(t.zone, t.now('SW_A')));
      t.put({ SW_A: tempo.number, ...!(t.now('Obj_arg2') >= 0) && !('Obj_arg2' in t.own) && { Obj_arg2: 2 } });
    }
    for (const [t, kind] of kinds) {
      const has = t.now('SW_PARAM');
      if (has >= 0 && !old.has(key(t.zone, has))) continue;  // it follows something that is not a button
      if (kind === 'enemy') { if (has >= 0) t.put({ SW_PARAM: -1 }); } else t.put({ SW_PARAM: tempo.number, ParamScale: t.own.ParamScale ?? tempo.speed });
    }
    return out;
  }
  patches(project) { return super.patches(this.withTempo(project, project.tempoSlot)); }
  // The words of memory a level needs besides its files, in the game or in an export.
  memory(projects) {
    const { tempoPatch, introPatch } = require('./galaxy2-start');
    return [...tempoPatch(projects.map(p => this.tempo(p, p.tempoSlot ?? 0)).filter(Boolean).map(t => ({ number: t.number, speed: t.enemies }))), ...introPatch(projects.filter(p => p.skipIntro).map(p => p.base))];
  }

  // --- Export ---
  stageName(base) { return { galaxy: base, game: 2 }; }
  // An archive of the disc with some of its tables changed; everything else in it stays as it was.
  changed(file, changes, extras = new Map()) {
    const tree = this.archive.readTree(fs.readFileSync(file)), put = (name, data) => this.archive.treePut(tree, name, data);
    for (const [name, patch] of Object.entries(changes)) {
      const found = this.archive.treeFile(tree, name);
      if (!found) throw new Error(`${path.basename(file)} has no ${name}.`);
      put(name, writeBcsv(patched(this.table(found.file.data), patch)));
    }
    for (const [name, data] of extras) put(name, data);
    return this.archive.writeTree(tree);
  }
  archivesWith(scene, stars, changes, extras) {
    if (stars) return [[`StageData/${scene}Scenario.arc`, this.changed(this.scenarioFile(scene), changes, extras)]];
    const parts = new Map(), of = part => parts.get(part) || parts.set(part, { changes: {}, extras: new Map() }).get(part), split = file => PART.exec(file)?.slice(1) || ['Map', file];
    for (const [file, patch] of Object.entries(changes)) { const [part, name] = split(file); of(part).changes[name] = patch; }
    for (const [file, data] of extras) { const [part, name] = split(file); of(part).extras.set(name, data); }
    return [...parts].map(([part, made]) => [`StageData/${scene}${part}.arc`, this.changed(this.partFile(scene, part), made.changes, made.extras)]);
  }
  // Everything a level changes, as the disc has it: Map(path on the disc → data).
  discFiles(project) {
    if (Object.keys(project.ownModels || {}).length) throw new Error('Models of your own are not supported in Galaxy 2.');
    const out = new Map(), { patches } = this.changesWithRails(project), objects = {};
    for (const [name, data] of this.stageData(project).files) {
      const archive = path.basename(name, '.arc'), zone = archive.replace(/(Map|Design|Sound|Light|Scenario)$/, '');
      out.set(`StageData/${zone}/${archive}.arc`, data);
    }
    for (const [gamePath, patch] of Object.entries(patches)) { const [, archive, file] = /^ObjectData\/(.+?)\.arc\/(.+)$/.exec(gamePath) || []; if (archive) (objects[archive] ||= {})[file] = patch; }
    const extras = this.playerFiles(project);
    if (extras.size) objects.MarioConst ||= {};
    for (const [archive, changes] of Object.entries(objects)) out.set(`ObjectData/${archive}.arc`, this.changed(path.join(this.objectDir, `${archive}.arc`), changes, archive === 'MarioConst' ? extras : undefined));
    return out;
  }
  playerFiles(project) {
    const out = new Map();
    for (const who of [0, 1]) {
      const changes = this.physics(project, who), name = who ? 'luigiconst.bin' : 'marioconst.bin';
      if (!changes.length) continue;
      const data = Buffer.from(this.object('MarioConst').get(name));
      for (const [field, index, value] of changes) writeNumber(data, this.facts.physics.find(f => f.name === field), index, value);
      out.set(name, data);
    }
    return out;
  }
  buildMod() { throw new Error('Galaxy 2 has no Nebula mods: export it for Dolphin.'); }
}
module.exports = { Galaxy2, playerFields, writeNumber };
