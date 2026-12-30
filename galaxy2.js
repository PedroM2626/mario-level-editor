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
