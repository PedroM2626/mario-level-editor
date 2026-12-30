'use strict';
// The Galaxy side of the editor: it answers the same calls as the launcher's Sunshine library (levels, catalog,
// load, model) from extracted disc files, and turns a project into a Nebula mod of table patches.
const fs = require('fs'), path = require('path');
const { bcsv, writeBcsv, kcl, toWorld, toLocal, matrix, apply } = require('./formats');
const { Mesh } = require('./mesh');
const facts = require('./facts');
const { Second, PREFIX } = require('./galaxy2');
const { readPak } = require('./pak'), { readGalaxy } = require('./texts'), { changesOf } = require('./tables');

const CATEGORIES = [
  { id: 'buildings', label: 'Planets & terrain' }, { id: 'interactive', label: 'Map parts & switches' }, { id: 'enemies', label: 'Enemies' },
  { id: 'bosses', label: 'Bosses' }, { id: 'npcs', label: 'Characters' }, { id: 'items', label: 'Items' }, { id: 'vehicles', label: 'Rides' },
  { id: 'decorations', label: 'Scenery & sky' }, { id: 'nature', label: 'Gravity' }, { id: 'water', label: 'Areas & cameras' }, { id: 'effects', label: 'Sounds & effects' }, { id: 'markers', label: 'Starts, rails & points' },
];
// Only names the galaxy's own files make certain; the rest keep the game's internal name.
const TITLES = {
  AstroGalaxy: 'Comet Observatory', BeltConveyerExGalaxy: 'Sweet Sweet Galaxy', EggStarGalaxy: 'Good Egg Galaxy', HoneyBeeKingdomGalaxy: 'Honeyhive Galaxy',
  StarDustGalaxy: 'Space Junk Galaxy', BattleShipGalaxy: 'Battlerock Galaxy', CosmosGardenGalaxy: 'Gusty Garden Galaxy', IceVolcanoGalaxy: 'Freezeflame Galaxy', SandClockGalaxy: 'Dusty Dune Galaxy',
};
const AXES = ['x', 'y', 'z'];
const PLACED = /^jmp\/(placement|mapparts|childobj|start|generalpos)\/([^/]+)\/(\w+)$/;
const RAIL = /^jmp\/path\/commonpathpointinfo\.(\d+)$/;
// What ties a row to its own stage; a copy placed elsewhere starts without them.
const LINKS = /^(SW_|CommonPath_ID|ClippingGroupId|GroupId|DemoGroupId|ViewGroupId|CastId|MapParts_ID|Obj_ID|ParentID|ChildObjId|FollowId|CameraSetId|MessageId|AreaShapeNo$)/i;
const humanize = name => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
const pattern = glob => new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\//g, '(?:.*/)?').replace(/\*/g, '[^/]*')}$`);

// Songs, each by a stage that plays it.
const SONGS = [['EggStarGalaxy', 'Good Egg Galaxy'], ['HoneyBeeKingdomGalaxy', 'Honeyhive Galaxy'], ['HeavenlyBeachGalaxy', 'Beach Bowl Galaxy'], ['PhantomGalaxy', 'Ghostly Galaxy'], ['CosmosGardenGalaxy', 'Gusty Garden Galaxy'], ['BattleShipGalaxy', 'Battlerock Galaxy'],
  ['HellProminenceGalaxy', 'Melty Molten Galaxy'], ['SandClockGalaxy', 'Dusty Dune Galaxy'], ['FactoryGalaxy', 'Toy Time Galaxy'], ['OceanFloaterLandGalaxy', 'Buoy Base Galaxy'], ['SnowCapsuleGalaxy', 'Snow Cap Galaxy'], ['SkullSharkGalaxy', 'Bonefin Galaxy'], ['FishTunnelGalaxy', 'Drip Drop Galaxy'],
  ['HeavensDoorGalaxy', 'Gateway Galaxy'], ['BeltConveyerExGalaxy', 'Sweet Sweet Galaxy'], ['CocoonExGalaxy', 'Bubble Breeze and dark rooms'], ['BreakDownPlanetGalaxy', "Flipswitch and Hurry-Scurry"], ['KoopaJrShipLv1Galaxy', "Bowser Jr.'s fleet"], ['KoopaBattleVs1Galaxy', "Bowser's reactors"], ['KoopaBattleVs3Galaxy', "Bowser's Galaxy Reactor"],
  ['TriLegLv1Galaxy', 'Bosses'], ['LibraryRoom', 'Library'], ['PeachCastleGardenGalaxy', 'Prologue']];

class Galaxy {
  // launcher: the sms-launcher source; files: folder with StageData and ObjectData; cache: where facts are kept;
  // files2: the same two folders of Galaxy 2, whose stages then stand beside Galaxy 1's
  constructor({ launcher, files, files2, nebulaSource, nebulaInstall, nebulaPak, cache }) {
    this.pak = nebulaPak;
    this.archive = require(path.join(launcher, 'src/archive.js'));
    this.j3d = require(path.join(launcher, 'src/j3d.js'));
    this.levelModel = require(path.join(launcher, 'src/level-model.js'));
    const folder = kind => [path.join(files, kind), path.join(files, kind, 'DATA/files', kind)].find(dir => fs.existsSync(dir) && fs.readdirSync(dir).some(f => f.endsWith('.arc')));
    this.stageDir = folder('StageData'); this.objectDir = folder('ObjectData');
    if (!this.stageDir || !this.objectDir) throw new Error(`No extracted StageData and ObjectData in ${files}.`);
    this.gameId = 'RMGE01';
    this.names = fs.readdirSync(this.stageDir).filter(f => f.endsWith('.arc')).map(f => f.slice(0, -4)).sort();
    this.objectFiles = new Map(fs.readdirSync(this.objectDir).filter(f => f.endsWith('.arc')).map(f => [f.slice(0, -4).toLowerCase(), f.slice(0, -4)]));
    this.archives = new Map(); this.collisions = new Map();
    this.facts = this.readFacts(cache, nebulaSource, nebulaInstall);
    this.keyRules = this.facts.keys.map(([glob, key]) => [pattern(glob), key]);
    this.cache = cache;
    this.firstObjects = [...this.objectFiles.values()];
    this.own = new Set(this.objectFiles.keys());
    this.second = null;
    if (files2) {
      const planets = new Set(this.table(this.object('PlanetMapDataTable').get('planetmapdatatable.bcsv')).rows.map(r => r.PlanetName.toLowerCase()));
      this.second = new Second({ archive: this.archive, files: files2, first: { ...this.facts, planets } });
      this.facts = { ...this.facts, columns: this.second.columns };
      this.names = [...this.names, ...this.second.names];
      for (const [key, name] of this.second.objectFiles) if (!this.objectFiles.has(key)) this.objectFiles.set(key, name);
    }
  }
  isSecond(scene) { return Boolean(this.second) && this.second.names.includes(scene); }

  readFacts(cache, source, install) {
    const file = path.join(cache, 'facts.json');
    try { const saved = JSON.parse(fs.readFileSync(file, 'utf8')); if (saved.version === 3) return saved; } catch (_) { /* first run */ }
    const built = facts.build({ source, install, tables: this.everyTable(), stageNames: this.names });
    fs.mkdirSync(cache, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(built));
    return built;
  }
  *everyTable() {
    for (const scene of this.names) {
      for (const [file, data] of this.stage(scene)) if (/^jmp\/|\.(bcsv|bcam|tbl)$/.test(file)) yield data;
      for (const [file, data] of this.scenario(scene) || []) if (file.endsWith('.bcsv')) yield data;
    }
    for (const name of this.objectFiles.values()) for (const [file, data] of this.object(name)) if (this.isObjectTable(file)) yield data;
  }
  isObjectTable(file) { return /\.(bcsv|banmt|pa|tbl)$|^groupinfo$/.test(file); }

  read(file) {
    if (this.archives.has(file)) { const kept = this.archives.get(file); this.archives.delete(file); this.archives.set(file, kept); return kept; }
    return this.keep(file, this.archive.rarc(fs.readFileSync(file)));
  }
  keep(file, files) {
    this.archives.set(file, files);
    while (this.archives.size > 96) this.archives.delete(this.archives.keys().next().value);
    return files;
  }
  known(scene) { if (!this.names.includes(scene)) throw new Error(`There is no stage called ${scene}.`); return scene; }
  converted(scene, what) { const key = `${scene}|${what}`; return this.archives.get(key) || this.keep(key, this.second[what](scene)); }
  stage(scene) { if (this.isSecond(scene)) return this.converted(scene, 'stage'); return this.read(path.join(this.stageDir, `${this.known(scene)}.arc`)); }
  scenarioFile(scene) { if (this.isSecond(scene)) { const name = scene.slice(PREFIX.length); return path.join(this.second.stageDir, name, `${name}Scenario.arc`); } return path.join(this.stageDir, scene, `${scene}Scenario.arc`); }
  scenario(scene) { return fs.existsSync(this.scenarioFile(this.known(scene))) ? this.isSecond(scene) ? this.converted(scene, 'scenario') : this.read(this.scenarioFile(scene)) : null; }
  object(name) { const real = this.objectFiles.get(String(name).toLowerCase()); if (!real) return null; const own = path.join(this.objectDir, `${real}.arc`); return this.read(!this.second || fs.existsSync(own) ? own : this.second.objectPath(real)); }
  table(data) { return bcsv(data, this.facts.columns); }
  isGalaxy(scene) { return fs.existsSync(this.scenarioFile(scene)); }
  label(scene) { if (this.isSecond(scene)) return `${humanize(scene.slice(PREFIX.length))} (Galaxy 2)`; return TITLES[scene] ? `${TITLES[scene]} (${scene})` : humanize(scene); }

  levels() {
    const worlds = [{ id: 'galaxy', name: 'Galaxies', scenes: [] }, { id: 'zone', name: 'Zones', scenes: [] }, ...this.second ? [{ id: 'galaxy2', name: 'Galaxy 2: galaxies', scenes: [] }, { id: 'zone2', name: 'Galaxy 2: zones', scenes: [] }] : []], scenes = {};
    for (const scene of this.names) {
      const world = worlds[(this.isGalaxy(scene) ? 0 : 1) + (this.isSecond(scene) ? 2 : 0)];
      world.scenes.push(scene);
      scenes[scene] = { label: this.label(scene), world: world.id };
    }
    return { game: 'galaxy', disc: { gameId: this.gameId }, worlds, scenes, surfaces: [], groundTypes: [], cameraTypes: [], palette: [], paletteGroups: [], prefabs: [],
      worldNames: Object.fromEntries(worlds.map(w => [w.id, w.name])), defaultScene: this.names.includes('BeltConveyerExGalaxy') ? 'BeltConveyerExGalaxy' : worlds[0].scenes[0] };
  }

  // The zones a galaxy is made of, with their place: the galaxy itself has none.
  zones(scene) {
    const list = [{ name: scene, place: null, layer: null }];
    for (const [file, data] of this.stage(scene)) {
      const match = PLACED.exec(file);
      if (match?.[3] !== 'stageobjinfo') continue;
      for (const row of this.table(data).rows) if (this.names.includes(row.name)) list.push({ name: row.name, layer: match[2], place: { position: AXES.map(a => row[`pos_${a}`]), rotation: AXES.map(a => row[`dir_${a}`]) } });
    }
    return list;
  }
  scenarios(scene) {
    const data = this.scenario(scene)?.get('scenariodata.bcsv');
    if (!data) return [];
    const { columns, rows } = this.table(data), zones = columns.filter(c => this.names.includes(c.name)).map(c => c.name);
    return rows.map(row => ({ number: row.ScenarioNo, name: String(row.ScenarioName || ''), layers: Object.fromEntries(zones.map(zone => [zone, (row[zone] * 2) | 1])) })).sort((a, b) => a.number - b.number);
  }

  modelOf(name, row = {}) {
    if (!name) return null;
    const shaped = row.ShapeModelNo >= 0 ? `${name}${String(row.ShapeModelNo).padStart(2, '0')}` : null;
    for (const file of [shaped, name]) if (file && this.objectFiles.has(file.toLowerCase())) return `object|${this.objectFiles.get(file.toLowerCase())}`;
    return null;
  }
  category(table, name) {
    if (table === 'planetobjinfo') return /gravity/i.test(name) ? 'nature' : 'buildings';
    if (/^(areaobjinfo|cameracubeinfo|demoobjinfo)$/.test(table)) return 'water';
    if (table === 'soundinfo') return 'effects';
    if (/^(startinfo|generalposinfo|stageobjinfo)$/.test(table)) return 'markers';
    const fact = this.facts.objects[name.toLowerCase()];
    if (/sky|^VR/i.test(name) || fact?.folder === 'Map' && /Sky/.test(fact.class)) return 'decorations';
    if (/^(Coin|PurpleCoin|StarPiece|PowerStar|GrandStar|Kinoko|BlueChip|YellowChip)/.test(name)) return 'items';
    const folder = { Enemy: 'enemies', Boss: 'bosses', NPC: 'npcs', Ride: 'vehicles', Gravity: 'nature', AreaObj: 'water', Effect: 'effects' }[fact?.folder];
    return folder || (table === 'mappartsinfo' ? 'buildings' : /Simple|MapObjActor|Background|Astro/.test(fact?.class || '') ? 'decorations' : 'interactive');
  }

  // Every placed row of one stage file, in its own coordinates.
  placed(zone) {
    const out = [];
    for (const [file, data] of this.stage(zone)) {
      const rail = RAIL.exec(file), match = PLACED.exec(file);
      if (!rail && !match) continue;
      this.table(data).rows.forEach((row, index) => {
        const id = `${zone}|${file}|${index}`;
        if (rail) {
          out.push({ id, file, index, row, table: 'rail', layer: 'common', name: `Rail ${rail[1]}`, label: `Rail ${rail[1]} · point ${index}`, type: 'Rail point',
            local: { position: AXES.map(a => row[`pnt0_${a}`]), rotation: [0, 0, 0], scale: [1, 1, 1] } });
          return;
        }
        const [, , layer, table] = match, name = String(row.name ?? row.PosName ?? '') || table;
        const start = table === 'startinfo';
        out.push({ id, file, index, row, table, layer, name, label: start ? `Start ${row.MarioNo}` : humanize(name), type: start ? 'Start' : this.facts.objects[name.toLowerCase()]?.class || name,
          local: { position: AXES.map(a => row[`pos_${a}`] ?? 0), rotation: AXES.map(a => row[`dir_${a}`] ?? 0), scale: AXES.map(a => row[`scale_${a}`] ?? 1) } });
      });
    }
    return out;
  }

  load(scene) {
    const objects = [], zones = this.zones(scene), solid = { position: [], codes: [] };
    zones.forEach((zone, z) => {
      for (const item of this.placed(zone.name)) {
        const model = item.table === 'rail' ? null : item.table === 'startinfo' ? this.modelOf('Mario') : this.modelOf(item.name, item.row) || this.volumeOf(item), transform = toWorld(zone.place, item.local);
        const main = z === 0 && item.table === 'startinfo' && item.row.MarioNo === 0;
        // a zone placed twice shows twice; both are the same rows
        const again = zones.slice(0, z).filter(other => other.name === zone.name).length;
        objects.push({ id: again ? `${item.id}|${again}` : item.id, type: main ? 'Mario' : item.type, variant: `${zone.name} · ${item.layer} · ${item.table}`, name: '', label: main ? "Mario's start" : item.label,
          category: item.table === 'rail' ? 'markers' : this.category(item.table, item.name), key: `${item.table}:${item.name}`, transform, model, note: this.note(item),
          zone: z, zoneName: zone.name, layer: item.layer, table: item.table, fixed: /^(planetobjinfo|mappartsinfo)$/.test(item.table) || /sky|^VR/i.test(item.name) });
        if (model && !model.startsWith('vol|') && item.table !== 'startinfo') this.addSolid(solid, model.slice(7), transform);
      }
    });
    const start = objects.find(o => o.type === 'Mario') || objects.find(o => o.table === 'startinfo') || objects.find(o => o.model);
    return { game: 'galaxy', scene, label: this.label(scene), objects, stageModels: [], mario: this.modelOf('Mario'), sky: '#101a3a',
      start: { position: start?.transform.position || [0, 0, 0], rotation: start?.transform.rotation || [0, 0, 0] },
      collision: { position: Float32Array.from(solid.position), codes: Uint32Array.from(solid.codes), ground: null },
      zones, scenarios: this.scenarios(scene) };
  }
  note(item) {
    const made = this.support(item.table, item.name);
    if (made.how === 'none') return 'Only Galaxy 2 has this object: Galaxy 1\'s engine leaves it out when you play.';
    if (made.still) return `Galaxy 1's engine has no ${made.type}: it stands still there, as solid ground.`;
    if (item.row.CommonPath_ID >= 0 || item.row.MapParts_ID >= 0) return `Here it ${item.row.CommonPath_ID >= 0 ? 'follows a rail' : 'is fixed to a map part'}. A copy in another stage starts without one, and some kinds cannot do without.`;
    if (item.table === 'rail') return 'A point of a rail. Moving it moves its curve handles too.';
    if (/^(areaobjinfo|cameracubeinfo)$/.test(item.table)) return 'An area: its scale is its size.';
    if (item.table === 'stageobjinfo') return 'Places a whole zone. Its objects move with it once the level is loaded again.';
    return '';
  }

  solid(name) {
    if (!this.collisions.has(name)) {
      const files = this.object(name), data = files?.get(`${name.toLowerCase()}.kcl`);
      let mesh = null;
      try { mesh = data ? kcl(data) : null; } catch (_) { /* drawn, but not clickable as ground */ }
      this.collisions.set(name, mesh);
    }
    return this.collisions.get(name);
  }
  addSolid(out, name, { position, rotation, scale }) {
    const mesh = this.solid(name);
    if (!mesh) return;
    const m = matrix(rotation), p = mesh.position;
    for (let i = 0; i < p.length; i += 3) for (const [k, v] of apply(m, [p[i] * scale[0], p[i + 1] * scale[1], p[i + 2] * scale[2]]).entries()) out.position.push(v + position[k]);
    for (const code of mesh.codes) out.codes.push(code);
  }

  // Translucent 3D volume reference for invisible gravity fields, areas, and camera cubes (Whitehole-Neo style).
  volumeOf(item) {
    const role = item.table === 'planetobjinfo' && /gravity/i.test(item.name) || this.category(item.table, item.name) === 'nature' ? 'gravity'
      : item.table === 'cameracubeinfo' ? 'camera'
      : item.table === 'areaobjinfo' ? 'area' : null;
    if (!role) return null;
    const shapeNo = item.row?.AreaShapeNo;
    let shape = 'cube', centered = shapeNo === 1 || /CenterOrigin/i.test(item.name);
    if (shapeNo === 2 || /Sphere|PointGravity|DiskGravity|BarrelGravity/i.test(item.name)) { shape = 'sphere'; centered = true; }
    else if (shapeNo === 3 || /Cylinder|Cone|Torus|Segment|Wire/i.test(item.name)) { shape = 'cylinder'; }
    return `vol|${role}|${shape}|${centered ? 'c' : 'b'}`;
  }

  model(ref) {
    const [kind, name, shape, origin] = String(ref).split('|');
    if (kind === 'vol') return volumeMesh(name, shape, origin === 'c');
    const files = kind === 'object' && this.object(name);
    if (!files) throw new Error('That model is not in the game files.');
    const models = [...files.keys()].filter(file => /^[^/]+\.b[dm][dl]$/.test(file));
    const file = models.find(f => f.replace(/\.\w+$/, '') === name.toLowerCase()) || models[0];
    if (!file) return null;
    return this.levelModel.bake(this.j3d.parseBmd(files.get(file)));
  }

  // Everything placed anywhere, once each, with the row a new copy starts from.
  catalog() {
    const file = path.join(this.cache, this.second ? 'catalog-both.json' : 'catalog.json'), version = 5;
    try { const saved = JSON.parse(fs.readFileSync(file, 'utf8')); if (saved.version === version) return saved; } catch (_) { /* first run */ }
    const items = new Map();
    for (const scene of this.names) for (const item of this.placed(scene)) {
      if (/^(rail|startinfo|stageobjinfo|childobjinfo)$/.test(item.table) || this.support(item.table, item.name).how === 'none') continue;
      const key = `${item.table}:${item.name}`, category = this.category(item.table, item.name);
      let entry = items.get(key);
      if (!entry) items.set(key, entry = { key, type: item.type, variant: '', label: item.label, category, worlds: [], scenes: [], count: 0, model: this.modelOf(item.name, item.row), source: { scene, id: item.id, fresh: true },
        scale: item.local.scale, note: this.note(item), search: `${item.label} ${item.name} ${item.type} ${item.table}`.toLowerCase() });
      entry.count++;
      const world = (this.isGalaxy(scene) ? 'galaxy' : 'zone') + (this.isSecond(scene) ? '2' : '');
      if (!entry.worlds.includes(world)) entry.worlds.push(world);
      if (!entry.scenes.includes(scene)) entry.scenes.push(scene);
    }
    const order = CATEGORIES.map(c => c.id), result = { version, categories: CATEGORIES, items: [...items.values()].sort((a, b) => order.indexOf(a.category) - order.indexOf(b.category) || a.label.localeCompare(b.label)) };
    fs.writeFileSync(file, JSON.stringify(result));
    return result;
  }

  // --- Properties and tables ---
  row(id) {
    const [scene, file, index] = String(id).split('|'), data = this.stage(scene).get(file);
    if (!data) throw new Error('That object is not in the game files.');
    const table = this.table(data), row = table.rows[Number(index)];
    if (!row) throw new Error('That object is not in the game files.');
    return { scene, file, index: Number(index), row, columns: table.columns, path: `StageData/${scene}.arc/${file}` };
  }
  properties(id) {
    const { row, columns, file, path: gamePath } = this.row(id), args = this.facts.objects[String(row.name || '').toLowerCase()]?.args || {}, key = this.keyOf(gamePath);
    return { path: gamePath, file, columns: columns.filter(c => !/^(pos|dir|scale|pnt\d)_[xyz]$/.test(c.name)).map(c => ({
      name: c.name, type: c.type, min: c.min, max: c.max, value: row[c.name], label: args[c.name]?.label || '', fixed: c.name.startsWith('#') || key.includes(c.name) || c.name === 'name' })) };
  }
  keyOf(gamePath) { const at = gamePath.toLowerCase().replace(/\.arc(?=\/)/g, ''); return this.keyRules.find(([test]) => test.test(at))?.[1] || ['#']; }

  // --- Texts, music and models of the player's own ---
  // What everybody says, in English: { group: [{ id, text }] }, by the first part of a message's name (often its galaxy).
  texts() {
    if (this.texts_) return this.texts_;
    const names = ['message.bmg', 'messageid.tbl'].map(f => `UsEnglish/MessageData/Message/${f}`), found = this.pak && fs.existsSync(this.pak) ? readPak(this.pak, names) : new Map(), out = new Map();
    if (found.size === 2) for (const line of readGalaxy(...names.map(n => found.get(n)))) if (line.id) { const group = line.id.split('_')[0]; (out.get(group) || out.set(group, []).get(group)).push(line); }
    return this.texts_ = out;
  }
  ownTable(gamePath) {
    const [, kind, name] = /^(Texts|Music)\/(\w+)$/.exec(String(gamePath)) || [], row = (columns, rows, key = ['#']) => ({ path: gamePath, key, columns, rows });
    if (kind === 'Texts' && this.texts().has(name)) return row([{ name: 'id', type: 'text', fixed: true }, { name: 'text', type: 'text', long: true }], this.texts().get(name), ['id']);
    if (kind === 'Music' && this.names.includes(name)) return row([{ name: 'song of', type: 'int', min: 0, max: SONGS.length, options: [[0, 'Its own'], ...SONGS.map(([, label], i) => [i + 1, label])] }], [{ 'song of': 0 }]);
    return null;
  }
  // The files a level puts in place of the game's: a model of the player's own (.glb), as what is seen or what is solid.
  ownModels(project) {
    return Object.entries(project.ownModels || {}).flatMap(([name, own]) => {
      const archive = this.objectFiles.get(name.toLowerCase()), files = archive && this.object(archive);
      if (!files) throw new Error(`The game has no model called ${name}.`);
      return Object.entries(own).map(([part, { data }]) => {
        const glb = Buffer.from(String(data), 'base64'), found = [...files.keys()].find(f => part === 'solid' ? f === `${name.toLowerCase()}.kcl` : f === `${name.toLowerCase()}.bdl` || f === `${name.toLowerCase()}.bmd`);
        if (!['look', 'solid'].includes(part) || glb.toString('latin1', 0, 4) !== 'glTF') throw new Error(`The model for ${name} is not a .glb file.`);
        if (!found) throw new Error(`${name} has ${part === 'solid' ? 'nothing solid' : 'no model'} of its own to replace.`);
        return [`ObjectData/${archive}.arc/${archive}${part === 'solid' ? '.kcl' : ''}.glb`, glb];
      });
    });
  }

  // Available skyboxes for the stage sky switcher.
  skies() {
    const seen = new Map();
    for (const item of this.catalog().items) if (item.key.startsWith('objinfo:') && /Sky$|^VR/.test(item.type) && !seen.has(item.type)) seen.set(item.type, { id: item.type, label: item.label, source: item.source });
    return [...seen.values()].sort((a, b) => a.label.localeCompare(b.label));
  }
  tableList(scene) {
    const list = [], add = (group, gamePath) => list.push({ group, path: gamePath, label: gamePath.split('/').slice(2).join('/') });
    if (this.isGalaxy(scene)) list.push({ group: this.label(scene), path: `Music/${scene}`, label: 'Music' });
    const own = [...new Set(this.zones(scene).map(z => z.name))].filter(name => this.texts().has(name));
    for (const name of own) list.push({ group: this.label(scene), path: `Texts/${name}`, label: `Texts${own.length > 1 ? `: ${this.label(name)}` : ''}` });
    if (this.scenario(scene)) for (const file of this.scenario(scene).keys()) if (file.endsWith('.bcsv')) list.push({ group: 'Stars and zones', path: `StageData/${scene}Scenario.arc/${file}`, label: file });
    for (const zone of new Set(this.zones(scene).map(z => z.name))) {
      for (const [file, data] of this.stage(zone)) if (/^jmp\/|\.(bcam|tbl|bcsv)$/.test(file) && data.readUInt32BE(0)) add(this.label(zone), `StageData/${zone}.arc/${file}`);
      const light = `light${zone.toLowerCase()}.bcsv`;
      if (this.object('LightData')?.has(light)) list.push({ group: this.label(zone), path: `ObjectData/LightData.arc/${light}`, label: 'Lights by area' });
    }
    list.push({ group: 'Whole game', path: 'ObjectData/LightData.arc/lightdata.bcsv', label: 'Light presets' });
    for (const name of this.firstObjects) if (name !== 'LightData') for (const [file, data] of this.object(name)) if (/\.(bcsv|banmt|pa)$/.test(file) && data.length >= 16 && data.readUInt32BE(0)) list.push({ group: 'Whole game', path: `ObjectData/${name}.arc/${file}`, label: `${name} · ${file}` });
    for (const [name, lines] of this.texts()) if (!own.includes(name)) list.push({ group: 'Texts of the whole game', path: `Texts/${name}`, label: `${name} (${lines.length})` });
    return list.filter(entry => /^(Texts|Music)\//.test(entry.path) || this.tableData(entry.path));
  }
  tableData(gamePath) {
    const match = /^(StageData|ObjectData)\/(.+?)\.arc\/(.+)$/.exec(String(gamePath));
    if (!match) return null;
    const [, kind, archive, file] = match;
    if (kind === 'ObjectData') return this.object(archive)?.get(file) || null;
    if (this.names.includes(archive)) return this.stage(archive).get(file) || null;
    const scene = archive.replace(/Scenario$/, '');  // a galaxy's own archive of stars, beside the stage's
    return this.names.includes(scene) ? this.scenario(scene)?.get(file) || null : null;
  }
  gameTable(gamePath) {
    const own = this.ownTable(gamePath);
    if (own) return own;
    const data = this.tableData(gamePath);
    if (!data) throw new Error('That table is not in the game files.');
    return { path: gamePath, key: this.keyOf(gamePath), ...this.table(data) };
  }

  // What the engine makes of an object (see galaxy2.js); Galaxy 1's own are all its own.
  support(table, name) { return this.second && /^(objinfo|mappartsinfo|areaobjinfo|cameracubeinfo|planetobjinfo|soundinfo|demoobjinfo)$/.test(table) ? this.second.support(table, name) : { how: 'same' }; }

  // --- Movement ---
  // The rails of a stage file by their number: { id of their row, row, points: [{ id, row }] }.
  rails(scene) {
    const key = `rails|${scene}`, stage = this.stage(scene);
    if (this.railsOf?.get(key)?.stage === stage) return this.railsOf.get(key).rails;
    const info = 'jmp/path/commonpathinfo', rails = new Map();
    if (stage.has(info)) this.table(stage.get(info)).rows.forEach((row, index) => {
      const file = `jmp/path/commonpathpointinfo.${row.no}`;
      if (stage.has(file)) rails.set(row.l_id, { id: `${scene}|${info}|${index}`, row, file, points: this.table(stage.get(file)).rows.map((point, i) => ({ id: `${scene}|${file}|${i}`, row: point })) });
    });
    (this.railsOf ||= new Map()).set(key, { stage, rails });
    return rails;
  }
  // What of an object is its movement, in words: each field names the rows (`ids`) and the column it is kept in.
  movement(id) {
    const { scene, row, file } = this.row(id), table = PLACED.exec(file)?.[3], fields = [], notes = [];
    const rail = table && row.CommonPath_ID >= 0 ? this.rails(scene).get(row.CommonPath_ID) : null;
    if (rail) {
      const ids = rail.points.map(p => p.id), at = (column, label, more = {}) => fields.push({ label, ids, column, type: 'int', min: 0, max: 100000, values: rail.points.map(p => p.row[column]), ...more });
      const sharing = this.placed(scene).filter(o => o.table !== 'rail' && o.row.CommonPath_ID === row.CommonPath_ID).length;
      if (table === 'mappartsinfo') {
        const timed = rail.points.some(p => p.row.point_arg7 === 1);
        at('point_arg0', timed ? 'Frames to the next point' : 'Speed on the rail');
        at('point_arg5', 'Wait at each point (frames)');
        at('point_arg1', 'Frames to reach full speed');
      }
      fields.push({ label: 'Direction', ids: [rail.id], column: '@direction', type: 'choice', values: [1], options: [[1, 'As made'], [-1, 'The other way']] });
      if (table === 'mappartsinfo') fields.push({ label: 'At the end of the rail', ids: [rail.id], column: 'path_arg1', type: 'choice', values: [rail.row.path_arg1], options: [[-1, 'Turns back (usual)'], [0, 'Stops'], [1, 'Turns back'], [2, 'Starts again'], [3, 'Vanishes']] });
      if (sharing > 1) notes.push(`${sharing} objects follow this rail: all of them change.`);
    } else if (table === 'mappartsinfo') notes.push('It follows no rail: it can turn in its place.');
    if (table === 'mappartsinfo' && 'RotateSpeed' in row) {
      const timed = row.RotateAccelType === 2, add = (column, label, more) => fields.push({ label, ids: [id], column, type: 'int', min: -100000, max: 100000, values: [row[column]], ...more });
      add('RotateSpeed', timed ? 'Frames for one turn' : 'Turning speed (hundredths of a degree a frame)', { view: 'size', min: 0 });
      add('RotateSpeed', 'Turning direction', { view: 'way', type: 'choice', options: [[1, 'Forward'], [-1, 'Backward']] });
      add('RotateAxis', 'Turns about its own', { type: 'choice', options: [[-1, 'X (usual)'], [0, 'X'], [1, 'Y'], [2, 'Z']] });
      add('RotateAngle', 'Degrees of a turn (0: never stops)', { min: -1 });
      add('RotateStopTime', 'Wait after a turn (frames)', { min: -1 });
      add('RotateType', 'After a turn', { type: 'choice', options: [[-1, 'Turns back (usual)'], [0, 'Stops'], [1, 'Turns back'], [2, 'Goes on']] });
      add('MoveConditionType', 'Moves', { type: 'choice', options: [[-1, 'Always (usual)'], [0, 'Always'], [1, 'Once someone stands on it']] });
    }
    return { fields, notes };
  }

  // Every number of a level a mode or the randomizer can work on (see challenge.js).
  knobs(project) {
    const out = [], base = this.known(project.base), edits = project.edits || {}, num = v => typeof v === 'number';
    const take = (at, row, name, was, more) => { for (const [column, kind, what, extra = {}] of more) { const value = was?.[column] ?? row[column]; if (num(value) && value !== 0 && (value !== -1 || extra.negative)) out.push({ at, column, kind, value, whole: true, min: -1e9, max: 1e9, unset: true, name, what, ...extra }); } };
    const ofObject = (at, table, row, was, name, id) => {
      const now = { ...row, ...was };
      if (table === 'mappartsinfo') take(at, row, name, was, [['RotateSpeed', 'spin', 'turning speed', { signed: true, inverse: now.RotateAccelType === 2 }], ['RotateStopTime', 'wait', 'wait after a turn']]);
      const fact = this.facts.objects[String(row.name || '').toLowerCase()];
      for (const [column, { label }] of Object.entries(fact?.args || {})) {
        if (!/^Obj_arg\d$/.test(column) || /^(StarPiece|Coin)/.test(row.name)) continue;
        const foe = /^(Enemy|Boss)$/.test(fact.folder);
        const kind = /camera|jump|flight|valid|^is[A-Z]|type|sheet/i.test(label) ? null : /(bullet|fire_?ball|ball|beam|rock|shot).*speed/i.test(label) ? ['shot'] : /shot_?interval|interval_?step|attack_?time/i.test(label) ? ['shot', { inverse: true }] : /time_?limit|life_?time|time_?to_?break/i.test(label) ? ['time'] : /speed/i.test(label) ? [foe ? 'enemy' : /rotat|angular/i.test(label) ? 'spin' : 'platform', { signed: /rotat|angular/i.test(label) }] : null;
        if (kind) take(at, row, name, was, [[column, kind[0], label, kind[1]]]);
      }
    };
    for (const scene of new Set(this.zones(base).map(z => z.name))) {
      const users = new Map();
      for (const item of this.placed(scene)) {
        if (item.table === 'rail') continue;
        const edit = edits[item.id];
        if (edit?.removed) continue;
        ofObject({ edit: item.id }, item.table, item.row, edit?.values, item.label, item.id);
        const rail = item.row.CommonPath_ID;
        if (rail >= 0) { if (!users.has(rail)) users.set(rail, []); users.get(rail).push(item); }
      }
      for (const [number, items] of users) {
        const rail = this.rails(scene).get(number), parts = items.filter(o => o.table === 'mappartsinfo');
        if (!rail || !parts.length) continue;
        const owners = parts.map(o => o.id), name = `${parts[0].label}${parts.length > 1 ? ` and ${parts.length - 1} more` : ''}, rail ${number}`;
        // every point of a rail rolls as its first: a platform keeps its pace unless the points themselves differ
        for (const p of rail.points) { const was = edits[p.id]?.values, timed = (was?.point_arg7 ?? p.row.point_arg7) === 1;
          take({ edit: p.id }, p.row, name, was, [['point_arg0', 'platform', timed ? 'time to the next point' : 'speed', { inverse: timed, owners, like: rail.id }], ['point_arg5', 'wait', 'wait at a point', { owners, like: rail.id }]]); }
        out.push({ at: { edit: rail.id }, column: '@direction', kind: 'direction', value: edits[rail.id]?.values?.['@direction'] ?? 1, owners, name, what: 'direction' });
      }
    }
    for (const add of project.added || []) { const source = this.row(add.source.id); ofObject({ added: add.uid }, PLACED.exec(source.file)?.[3], source.row, add.values, add.label || add.type, add.uid); }
    const player = { gravity: ['mGravityJumping'], jump: ['mJumpHeight'], run: ['mWalkSpeed', 'mJumpFrontSpeed'] };
    for (const who of [0, 1]) for (const [kind, names] of Object.entries(player)) for (const name of names) {
      const field = this.facts.physics.find(f => f.name === name), own = who ? field?.luigi : field?.values, was = project[who ? 'physics2' : 'physics']?.[name];
      own?.forEach((v, index) => out.push({ at: { physics: name, index, who }, column: name, kind, value: was?.[index] ?? v, whole: field.whole, name: who ? 'Luigi' : 'Mario', what: name.slice(1), like: `player|${kind}` }));
    }
    return out;
  }
  single(id) { return String(id).split('|').length === 3; }
  sceneOf(id) { return String(id).split('|')[0]; }
  platform(o) { return o.table === 'mappartsinfo' && !/sky|^VR/i.test(o.key || '') && this.moves(o.id); }
  moves(id) { if (!this.single(id)) return false; const { row } = this.row(id); return row.CommonPath_ID >= 0 || Boolean(row.RotateSpeed > 0 || row.RotateSpeed < -1); }
  // Free to be moved, copied or taken out: nothing else in the stage waits for it.
  free(o) {
    if (o.source) return true;
    const { row } = this.row(o.id);
    return !['CommonPath_ID', 'SW_DEAD', 'SW_A', 'SW_B', 'SW_APPEAR', 'SW_SLEEP', 'GroupId', 'ClippingGroupId', 'MapParts_ID', 'DemoGroupId', 'CastId', 'FollowId'].some(name => row[name] >= 0);
  }
  alike(a, b) { return a.table === b.table; }

  // --- Export ---
  // The project's changes as patches: { "game path": { patch, key, set, add, remove } }, and Mario's numbers.
  patches(project) {
    const base = this.known(project.base), zones = this.zones(base), out = {};
    const patchOf = gamePath => out[gamePath] ||= { key: this.keyOf(gamePath), set: new Map(), remove: [], add: [] };
    const where = (gamePath, table, index) => {
      const key = this.keyOf(gamePath);
      if (key[0] === '#') return { '#': index };
      const row = table.rows[index], result = Object.fromEntries(key.map(name => [name, row[name]]));
      if (table.rows.filter(other => key.every(name => other[name] === row[name])).length > 1) throw new Error(`${gamePath} has more than one row called ${Object.values(result).join(', ')}; the game cannot tell them apart.`);
      return result;
    };
    const set = (gamePath, table, index, values) => {
      const patch = patchOf(gamePath), known = new Map(table.columns.map(c => [c.name, c]));
      for (const [name, value] of Object.entries(values)) {
        if (!known.has(name) || name.startsWith('#')) throw new Error(`${gamePath} has no column called ${name}.`);
        const { type, min, max } = known.get(name);
        if (type === 'text' ? typeof value !== 'string' : !Number.isFinite(value) || type === 'int' && (!Number.isInteger(value) || value < min || value > max)) throw new Error(`${name} in ${gamePath} cannot be ${JSON.stringify(value)}.`);
      }
      const entry = patch.set.get(index) || { where: where(gamePath, table, index), values: {} };
      Object.assign(entry.values, values);
      patch.set.set(index, entry);
    };
    const placeValues = (row, t, before) => {
      const values = {};
      for (const [field, list, old] of [['pos', t.position, before?.position], ['dir', t.rotation, before?.rotation], ['scale', t.scale, before?.scale]])
        // a turn is written whole: the same turn has several sets of angles, which must not be mixed
        AXES.forEach((axis, i) => { if (`${field}_${axis}` in row && (!old || (field === 'dir' ? list.some((v, k) => Math.abs(v - old[k]) > 5e-4) : Math.abs(list[i] - old[i]) > 5e-4))) values[`${field}_${axis}`] = Math.round(list[i] * 1e4) / 1e4; });
      return values;
    };

    const backwards = [];
    for (const [id, edit] of Object.entries(project.edits || {})) {
      if (/\|jmp\/path\/commonpathinfo\|\d+$/.test(id)) {
        const { '@direction': way, ...values } = edit.values || {}, found = this.row(id);
        if (!zones.some(z => z.name === found.scene)) throw new Error(`${id} is not part of ${base}.`);
        if (Object.keys(values).length) set(found.path, this.table(this.stage(found.scene).get(found.file)), found.index, values);
        if (way === -1) backwards.push(found);
        continue;
      }
      const copy = Number(String(id).split('|')[3] || 0), found = this.row(id), table = this.table(this.stage(found.scene).get(found.file));
      const zone = zones.filter(z => z.name === found.scene)[copy];
      if (!zone) throw new Error(`${id} is not part of ${base}.`);
      const item = this.placed(found.scene).find(p => p.file === found.file && p.index === found.index);
      if (edit.removed) {
        if (this.keyOf(found.path)[0] === '#') throw new Error('A rail point cannot be removed: later points would change places.');
        patchOf(found.path).remove.push(where(found.path, table, found.index));
        continue;
      }
      const values = { ...edit.values };
      if (edit.transform) {
        const local = toLocal(zone.place, edit.transform);
        if (item.table === 'rail') { local.position.forEach((v, i) => { const by = v - item.local.position[i]; if (Math.abs(by) > 5e-4) for (const k of [0, 1, 2]) values[`pnt${k}_${AXES[i]}`] = Math.round((found.row[`pnt${k}_${AXES[i]}`] + by) * 1e4) / 1e4; }); }
        else {
          // the zone's turn makes tiny differences; only what moved is written
          const before = toLocal(zone.place, toWorld(zone.place, item.local)), same = before.rotation.every((v, i) => Math.abs(v - local.rotation[i]) < 5e-3);
          Object.assign(values, placeValues(found.row, same ? { ...local, rotation: before.rotation } : local, before));
        }
      }
      if (Object.keys(values).length) set(found.path, table, found.index, values);
    }

    // A rail the other way: its points in turned order. A point's place, turn and wait go with it; the speed of a stretch
    // is kept by the point it begins at, which is now the one at its other end.
    for (const { scene, row } of backwards) {
      const file = `jmp/path/commonpathpointinfo.${row.no}`, gamePath = `StageData/${scene}.arc/${file}`, table = this.table(this.stage(scene).get(file)), n = table.rows.length;
      const now = table.rows.map((point, i) => ({ ...point, ...out[gamePath]?.set.get(i)?.values }));
      table.rows.forEach((point, j) => {
        const from = now[n - 1 - j], stretch = now[j === n - 1 ? row.closed === 'CLOSE' ? n - 1 : 0 : n - 2 - j], values = {};
        for (const column of Object.keys(point)) if (column !== 'id' && !column.startsWith('#')) {
          const value = /^point_arg[017]$/.test(column) ? stretch[column] : from[column.replace(/^pnt([12])/, (_, k) => `pnt${3 - k}`)];
          if (value !== now[j][column] || value !== point[column]) values[column] = value;
        }
        if (Object.keys(values).length) set(gamePath, table, j, values);
      });
    }

    const used = new Map();
    for (const added of project.added || []) {
      const source = this.row(added.source.id), [, folder, , name] = /^jmp\/(\w+)\/(\w+)\/(\w+)$/.exec(source.file) || [];
      const layer = /^(common|layer[a-p])$/.test(added.layer || '') ? added.layer : 'common', file = `jmp/${folder}/${layer}/${name}`;
      if (!folder || /^(start|generalpos)$/.test(folder)) throw new Error(`${added.label} cannot be added as a new object.`);
      const zone = zones.find(z => z.name === (added.zone || base));
      if (!zone) throw new Error(`${added.zone} is not part of ${base}.`);
      const data = this.stage(zone.name).get(file);
      if (!data) throw new Error(`${zone.name} has no ${layer} layer for ${added.label}.`);
      const target = this.table(data), gamePath = `StageData/${zone.name}.arc/${file}`, group = `${zone.name}/${folder}/${name}`;
      if (!used.has(group)) used.set(group, Math.max(-1, ...[...this.stage(zone.name)].flatMap(([other, bytes]) => { const m = PLACED.exec(other); return m && m[1] === folder ? this.table(bytes).rows.map(r => r.l_id ?? -1) : []; })));
      const id = used.get(group) + 1;
      used.set(group, id);
      const row = { ...source.row };
      if (added.source.fresh || source.scene !== zone.name) for (const column of Object.keys(row)) if (LINKS.test(column) && typeof row[column] === 'number') row[column] = -1;
      Object.assign(row, added.values, placeValues(row, toLocal(zone.place, added.transform)), { l_id: id });
      const allowed = target.columns.length ? new Set(target.columns.map(c => c.name)) : null;
      patchOf(gamePath).add.push(Object.fromEntries(Object.entries(row).filter(([column]) => !column.startsWith('#') && (!allowed || allowed.has(column)))));
    }

    // Stage skybox swap: replace the existing sky object's name, or add one if none exists.
    if (project.sky) {
      const choice = this.skies().find(s => s.id === project.sky);
      if (!choice) throw new Error(`There is no sky called ${project.sky}.`);
      const existing = zones.flatMap(z => this.placed(z.name)).find(item => item.table === 'objinfo' && /Sky$|^VR/.test(item.name));
      if (existing) {
        if (existing.name !== choice.id) {
          const found = this.row(existing.id), table = this.table(this.stage(found.scene).get(found.file));
          set(found.path, table, found.index, { name: choice.id });
        }
      } else {
        const file = 'jmp/placement/common/objinfo', data = this.stage(base).get(file);
        if (data) {
          const source = this.row(choice.source.id), target = this.table(data), gamePath = `StageData/${base}.arc/${file}`;
          const row = { ...source.row, name: choice.id, pos_x: 0, pos_y: 0, pos_z: 0, dir_x: 0, dir_y: 0, dir_z: 0, scale_x: 1, scale_y: 1, scale_z: 1, l_id: 9999 };
          const allowed = target.columns.length ? new Set(target.columns.map(c => c.name)) : null;
          patchOf(gamePath).add.push(Object.fromEntries(Object.entries(row).filter(([c]) => !c.startsWith('#') && (!allowed || allowed.has(c)))));
        }
      }
    }

    for (const [gamePath, rows] of Object.entries(project.tables || {})) {
      if (/^(Texts|Music)\//.test(gamePath)) continue;
      const table = this.gameTable(gamePath);
      for (const [index, values] of Object.entries(rows)) if (Object.keys(values).length) { if (!table.rows[index]) throw new Error(`${gamePath} has no row ${index}.`); set(gamePath, table, Number(index), values); }
    }
    return Object.fromEntries(Object.entries(out).map(([gamePath, { key, set: sets, remove, add }]) => {
      const gone = new Set(remove.map(w => JSON.stringify(w)));  // a removed row takes no other change
      const changed = [...sets.values()].filter(entry => !gone.has(JSON.stringify(entry.where)));
      return [gamePath, { patch: 1, key, ...changed.length && { set: changed }, ...add.length && { add }, ...remove.length && { remove } }];
    }));
  }

  physics(project, who = 0) {
    const known = new Map(this.facts.physics.map(f => [f.name, f])), out = [];
    for (const [name, values] of Object.entries(project[who ? 'physics2' : 'physics'] || {})) for (const [index, value] of Object.entries(values)) {
      const field = known.get(name);
      if (!field || !(Number(index) in field.values) || !Number.isFinite(value) || field.whole && !Number.isInteger(value)) throw new Error(`${who ? 'Luigi' : 'Mario'}'s ${name} cannot be ${value}.`);
      if (Math.fround(value) !== Math.fround((who && field.luigi || field.values)[index])) out.push([name, Number(index), value]);
    }
    return out;
  }

  // Visual 3D lines for switch links (SW_APPEAR/SW_DEAD/SW_A/SW_B/SW_AWAKE/SW_PARAM) and rails, plus next free switch ID per zone.
  links(scene, project = {}) {
    const base = this.known(scene), zones = this.zones(base), edits = project.edits || {}, added = project.added || [];
    const lines = [], nextFreeSwitch = {};
    const SW_COLS = ['SW_APPEAR', 'SW_DEAD', 'SW_A', 'SW_B', 'SW_AWAKE', 'SW_PARAM'];
    const SW_WRITERS = new Set(['SW_DEAD', 'SW_A', 'SW_B']);
    const SW_COLORS = { SW_APPEAR: 0x4ade80, SW_DEAD: 0xf87171, SW_A: 0xfacc15, SW_B: 0xf59e0b, SW_AWAKE: 0x60a5fa, SW_PARAM: 0xc084fc };
    const byZone = new Map();
    const register = (zName, id, pos, vals) => {
      if (!byZone.has(zName)) byZone.set(zName, { maxSw: -1, groups: new Map(), railRefs: [] });
      const zd = byZone.get(zName);
      for (const col of SW_COLS) {
        const v = vals[col];
        if (typeof v !== 'number' || v < 0) continue;
        if (v > zd.maxSw) zd.maxSw = v;
        if (!zd.groups.has(v)) zd.groups.set(v, { writers: [], readers: [] });
        const g = zd.groups.get(v);
        (SW_WRITERS.has(col) ? g.writers : g.readers).push({ id, pos, col });
      }
      if (typeof vals.CommonPath_ID === 'number' && vals.CommonPath_ID >= 0) zd.railRefs.push({ pos, railId: vals.CommonPath_ID });
    };
    const railPointsWorld = new Map();
    for (let z = 0; z < zones.length; z++) {
      const zone = zones[z], again = zones.slice(0, z).filter(o => o.name === zone.name).length;
      if (!byZone.has(zone.name)) byZone.set(zone.name, { maxSw: -1, groups: new Map(), railRefs: [] });
      const railMap = new Map();
      for (const item of this.placed(zone.name)) {
        const fullId = again ? `${item.id}|${again}` : item.id;
        if (edits[fullId]?.removed) continue;
        const transform = edits[fullId]?.transform || toWorld(zone.place, item.local);
        if (item.table === 'rail') {
          if (!railMap.has(item.file)) railMap.set(item.file, []);
          railMap.get(item.file).push({ index: item.index, pos: transform.position });
          continue;
        }
        register(zone.name, fullId, transform.position, { ...item.row, ...(edits[fullId]?.values || {}) });
      }
      for (const [rFile, pts] of railMap) {
        pts.sort((a, b) => a.index - b.index);
        const ins = (project.railInsertions || []).filter(x => (x.zone || base) === zone.name && x.railFile === rFile);
        let finalPts = pts.map(p => p.pos);
        for (const x of [...ins].sort((a, b) => (b.afterIndex ?? 0) - (a.afterIndex ?? 0))) {
          const at = Math.max(0, Math.min(finalPts.length, (x.afterIndex ?? finalPts.length - 1) + 1));
          finalPts.splice(at, 0, x.position);
        }
        if (finalPts.length >= 2) lines.push({ color: 0x38bdf8, mode: 'strip', opacity: 0.9, points: finalPts });
        railPointsWorld.set(`${zone.name}|${rFile}`, finalPts);
      }
      // Map CommonPath_ID -> first point of that rail for connector lines
      try {
        for (const [lid, r] of this.rails(zone.name)) {
          const pts = railPointsWorld.get(`${zone.name}|${r.file}`);
          if (pts?.length) railPointsWorld.set(`${zone.name}#${lid}`, pts[0]);
        }
      } catch (_) {}
    }
    for (const add of added) {
      const zName = add.zone || base;
      let srcRow = {};
      try { srcRow = this.row(add.source.id)?.row || {}; } catch (_) {}
      register(zName, add.uid, add.transform.position, { ...srcRow, ...(add.values || {}) });
    }
    for (const nr of project.newRails || []) {
      const zName = nr.zone || base;
      if (Array.isArray(nr.points) && nr.points.length >= 2) {
        lines.push({ color: 0x22d3ee, mode: 'strip', opacity: 1.0, points: nr.points });
        if (Number.isInteger(nr.l_id)) railPointsWorld.set(`${zName}#${nr.l_id}`, nr.points[0]);
      }
    }
    let switchGroups = 0;
    const segByColor = new Map();
    const pushSeg = (color, a, b) => {
      if (!segByColor.has(color)) segByColor.set(color, []);
      segByColor.get(color).push(a, b);
    };
    for (const [zName, zd] of byZone) {
      nextFreeSwitch[zName] = zd.maxSw + 1;
      for (const [, g] of zd.groups) {
        if (g.writers.length + g.readers.length < 2) continue;
        switchGroups++;
        if (g.writers.length && g.readers.length) {
          for (const w of g.writers) for (const r of g.readers) pushSeg(SW_COLORS[r.col] || 0xfacc15, w.pos, r.pos);
        } else {
          const all = [...g.writers, ...g.readers];
          for (let i = 1; i < all.length; i++) pushSeg(SW_COLORS[all[i].col] || 0xfacc15, all[0].pos, all[i].pos);
        }
      }
      for (const ref of zd.railRefs) {
        const target = railPointsWorld.get(`${zName}#${ref.railId}`);
        if (target) pushSeg(0x38bdf8, ref.pos, target);
      }
    }
    for (const [color, points] of segByColor) lines.push({ color, mode: 'segments', opacity: 0.85, points });
    return { lines, nextFreeSwitch, stats: { switchGroups, railCount: railPointsWorld.size } };
  }

  // Standard fallback column schema for newly created commonpathpointinfo.* BCSVs when a stage has no template.
  railPointSchema(zone) {
    const st = this.stage(zone);
    for (const [file, data] of st) if (file.startsWith('jmp/path/commonpathpointinfo')) return this.table(data).columns;
    const intCol = (name, off) => ({ name, hash: '00000000', type: 'int', min: -2147483648, max: 2147483647, raw: { kind: 0, mask: 0xffffffff, offset: off, shift: 0 } });
    const fltCol = (name, off) => ({ name, hash: '00000000', type: 'float', raw: { kind: 2, mask: 0xffffffff, offset: off, shift: 0 } });
    const hash = name => { let h = 0; for (const c of Buffer.from(name)) h = (Math.imul(h, 31) + c) | 0; return (h >>> 0).toString(16).padStart(8, '0'); };
    const cols = [];
    let off = 0;
    for (let i = 0; i < 8; i++) { const c = intCol(`point_arg${i}`, off); c.hash = hash(c.name); cols.push(c); off += 4; }
    for (let p = 0; p < 3; p++) for (const a of AXES) { const c = fltCol(`pnt${p}_${a}`, off); c.hash = hash(c.name); cols.push(c); off += 4; }
    const idc = intCol('id', off); idc.hash = hash('id'); cols.push(idc);
    return cols;
  }

  // Generates extra BCSV files for project.newRails and project.railInsertions (placed in layers/base/files/...).
  newRailFiles(project) {
    const base = this.known(project.base), zones = this.zones(base), files = new Map(), pathAdds = {};
    const newRails = Array.isArray(project.newRails) ? project.newRails : [];
    const insertions = Array.isArray(project.railInsertions) ? project.railInsertions : [];
    if (!newRails.length && !insertions.length) return { files, pathAdds };

    const usedNo = new Map(), usedId = new Map();
    const initZone = zName => {
      if (usedNo.has(zName)) return;
      const st = this.stage(zName), infoFile = 'jmp/path/commonpathinfo';
      const rows = st.has(infoFile) ? this.table(st.get(infoFile)).rows : [];
      usedNo.set(zName, Math.max(-1, ...rows.map(r => r.no ?? -1)));
      usedId.set(zName, Math.max(-1, ...rows.map(r => r.l_id ?? -1)));
    };

    for (const nr of newRails) {
      const zName = nr.zone || base;
      const zone = zones.find(z => z.name === zName);
      if (!zone) continue;
      initZone(zName);
      const nextNo = nr.no ?? (usedNo.get(zName) + 1);
      const nextId = nr.l_id ?? (usedId.get(zName) + 1);
      usedNo.set(zName, Math.max(usedNo.get(zName), nextNo));
      usedId.set(zName, Math.max(usedId.get(zName), nextId));
      const columns = this.railPointSchema(zName);
      const rows = (nr.points || []).map((pt, idx) => {
        const local = toLocal(zone.place, { position: pt, rotation: [0, 0, 0], scale: [1, 1, 1] }).position;
        return {
          point_arg0: nr.speed ?? 10, point_arg1: -1, point_arg2: -1, point_arg3: -1,
          point_arg4: -1, point_arg5: nr.wait ?? 0, point_arg6: -1, point_arg7: -1,
          pnt0_x: local[0], pnt0_y: local[1], pnt0_z: local[2],
          pnt1_x: local[0], pnt1_y: local[1], pnt1_z: local[2],
          pnt2_x: local[0], pnt2_y: local[1], pnt2_z: local[2],
          id: idx,
        };
      });
      const rFile = `jmp/path/commonpathpointinfo.${nextNo}`;
      files.set(`StageData/${zName}.arc/${rFile}`, writeBcsv({ columns, rows }));
      const infoPath = `StageData/${zName}.arc/jmp/path/commonpathinfo`;
      (pathAdds[infoPath] ||= []).push({
        name: nr.name || `Rail${nextId}`, type: 'Linear', closed: nr.closed ? 'CLOSE' : 'OPEN',
        num_pnt: rows.length, l_id: nextId,
        path_arg0: -1, path_arg1: 2, path_arg2: -1, path_arg3: -1, path_arg4: -1,
        usage: 'General', no: nextNo, Path_ID: -1,
      });
    }

    // Group insertions by zone + railFile and rewrite each BCSV with contiguous point IDs.
    const insGroups = new Map();
    for (const ins of insertions) {
      const zName = ins.zone || base, k = `${zName}|${ins.railFile}`;
      if (!insGroups.has(k)) insGroups.set(k, { zName, railFile: ins.railFile, list: [] });
      insGroups.get(k).list.push(ins);
    }
    for (const { zName, railFile, list } of insGroups.values()) {
      const zone = zones.find(z => z.name === zName), st = this.stage(zName);
      if (!zone || !st.has(railFile)) continue;
      const tbl = this.table(st.get(railFile)), rows = tbl.rows.map(r => ({ ...r }));
      for (const ins of [...list].sort((a, b) => (b.afterIndex ?? 0) - (a.afterIndex ?? 0))) {
        const at = Math.max(0, Math.min(rows.length, (ins.afterIndex ?? rows.length - 1) + 1));
        const baseRow = rows[Math.max(0, at - 1)] || rows[0] || {};
        const local = toLocal(zone.place, { position: ins.position, rotation: [0, 0, 0], scale: [1, 1, 1] }).position;
        rows.splice(at, 0, {
          ...baseRow,
          point_arg0: ins.speed ?? baseRow.point_arg0 ?? 10,
          point_arg5: ins.wait ?? baseRow.point_arg5 ?? 0,
          pnt0_x: local[0], pnt0_y: local[1], pnt0_z: local[2],
          pnt1_x: local[0], pnt1_y: local[1], pnt1_z: local[2],
          pnt2_x: local[0], pnt2_y: local[1], pnt2_z: local[2],
        });
      }
      rows.forEach((r, i) => { r.id = i; });
      files.set(`StageData/${zName}.arc/${railFile}`, writeBcsv({ columns: tbl.columns, rows }));
    }
    return { files, pathAdds };
  }

  // Writes the mod to `folder` (made new). `play`: { stage, scenario, character } starts the game in the stage.
  buildMod(project, folder, { code, play = null, evalMode = false } = {}) {
    const patches = this.patches(project), extraRails = this.newRailFiles(project), numbers = this.physics(project), luigi = this.physics(project, 1), id = modId(project.name), models = this.ownModels(project), lines = {}, songs = [];
    for (const [infoPath, addRows] of Object.entries(extraRails.pathAdds)) {
      const st = this.stage(infoPath.split('/')[1].replace(/\.arc$/, '')), infoTbl = st.has('jmp/path/commonpathinfo') ? this.table(st.get('jmp/path/commonpathinfo')) : null;
      const allowed = infoTbl?.columns?.length ? new Set(infoTbl.columns.map(c => c.name)) : null;
      const filtered = addRows.map(r => Object.fromEntries(Object.entries(r).filter(([c]) => !allowed || allowed.has(c))));
      if (!patches[infoPath]) patches[infoPath] = { patch: 1, key: this.keyOf(infoPath), add: filtered };
      else patches[infoPath] = { ...patches[infoPath], add: [...(patches[infoPath].add || []), ...filtered] };
    }
    for (const { path: at, table, row, value } of changesOf(Object.fromEntries(Object.entries(project.tables || {}).filter(([k]) => /^(Texts|Music)\//.test(k))), at => this.ownTable(at) || this.gameTable(at)))
      if (at.startsWith('Texts/')) lines[table.rows[row].id] = value; else if (value) songs.push(`music ${at.slice(6)} ${SONGS[value - 1][0]}`);
    if (fs.existsSync(folder)) throw new Error(`${folder} is already there.`);
    const made = this.converts(project.base, patches);
    const write = (file, data) => { const at = path.join(folder, file); fs.mkdirSync(path.dirname(at), { recursive: true }); fs.writeFileSync(at, data); };
    const lives = Number.isInteger(project.lives) && project.lives >= 1 && project.lives <= 99 ? project.lives : 0;
    const retry = Boolean(project.retry);
    const needsCode = Boolean(numbers.length || luigi.length || songs.length || play || lives || retry);
    if (needsCode && !fs.existsSync(code)) throw new Error('Mario\'s physics, music and Play need the editor\'s game code: run build-mod.bat once.');
    write('luma.json', JSON.stringify({ format: '1.0', id, version: '1.0.0', name: project.name, summary: `Changes to ${this.label(project.base)} made in the level editor.`.slice(0, 120), authors: ['level-editor'],
      game: { id: 'RMG', regions: [this.gameId] }, layers: [{ name: 'base' }], ...evalMode && { permissions: [{ name: 'input.inject', why: 'Lets a program on this computer play the level, to evaluate it.' }, { name: 'net.local', why: 'Talks to the level editor on this computer.' }] }, ...made.classes.length && { pre_standard: { layers: { base: { object_classes: made.classes } } } }, ...needsCode && { code: { platforms: ['windows-x64'] } } }, null, 2));
    fs.mkdirSync(path.join(folder, 'layers/base'), { recursive: true });
    for (const [gamePath, data] of made.files) write(`layers/base/files/${gamePath}`, typeof data === 'string' ? fs.readFileSync(data) : data);
    for (const [gamePath, patch] of Object.entries(made.patches)) write(`layers/base/patches/${gamePath}.json`, JSON.stringify(patch, null, 1));
    for (const [file, data] of extraRails.files) write(`layers/base/files/${file}`, data);
    for (const [file, data] of models) write(`layers/base/files/${file}`, data);
    if (Object.keys(lines).length) write('layers/base/merge/MessageData/messages.json', JSON.stringify({ lines }, null, 1));
    if (needsCode) {
      fs.mkdirSync(path.join(folder, 'code/windows-x64'), { recursive: true });
      write('code/windows-x64/mod.dll', withSettings(fs.readFileSync(code), [...play ? [`stage ${play.stage} ${play.scenario}${play.character === 'Luigi' ? ' Luigi' : ''}`] : [], ...lives ? [`lives ${lives}`] : [], ...retry ? ['retry 1'] : [], ...songs, ...numbers.map(([name, index, value]) => `number ${name} ${index} ${value.toFixed(6)}`), ...luigi.map(([name, index, value]) => `luigi ${name} ${index} ${value.toFixed(6)}`), ''].join('\n')));
    }
    return { id, folder, tables: Object.keys(patches).length, numbers: numbers.length + luigi.length, left: made.left, brought: made.files.size };
  }

  // The archives an object needs that Galaxy 1 lacks: its own, those of its parts, and the models its shadows are cast by.
  archivesOf(name) {
    const wanted = ['', 'Low', 'Middle', 'Bloom', 'Water', 'Indirect'].map(end => name + end);
    if (this.second.has2(name)) for (const [file, data] of this.second.object(name)) if (/^actorinfo\/shadow.*\.bcsv$/.test(file)) for (const row of this.table(data).rows) if (row.Model) wanted.push(row.Model);
    return [...new Set(wanted.map(n => n.toLowerCase()))].filter(key => this.second.has2(key) && !this.own.has(key)).map(key => this.second.objectFiles.get(key));
  }

  // The switches Galaxy 1's own stages give to objects of each class. A class that never has one there may have no state
  // to go to when it turns: a switch A that Galaxy 2 gave such an object closes the game.
  switchesOf(kind) {
    if (!this.switches) {
      this.switches = new Map();
      for (const scene of this.names) if (!this.isSecond(scene)) for (const [file, data] of this.stage(scene)) {
        if (!/^(objinfo|mappartsinfo)$/.test(PLACED.exec(file)?.[3])) continue;
        for (const row of this.table(data).rows) for (const key of ['SW_A', 'SW_B']) if (row[key] >= 0) {
          const type = this.facts.objects[row.name.toLowerCase()]?.class || row.name;
          this.switches.set(type, (this.switches.get(type) || new Set()).add(key));
        }
      }
    }
    return this.switches.get(kind) || new Set();
  }
  fitting(table, row) {
    if (!/^(objinfo|mappartsinfo)$/.test(table)) return row;
    const made = this.support(table, row.name), known = this.switchesOf(this.facts.objects[(made.like || row.name).toLowerCase()]?.class || row.name), out = { ...row };
    for (const key of ['SW_A', 'SW_B']) if (out[key] >= 0 && !known.has(key)) out[key] = -1;
    // one that stands still takes no rail or number of its own either: they would mean something else to its new class
    if (made.still) for (const key of Object.keys(out)) if (/^(SW_[AB]|Obj_arg\d|CommonPath_ID)$/.test(key)) out[key] = -1;
    return out;
  }

  // Splits an export in what is patched and what is new: a Galaxy 2 stage is written whole, in Galaxy 1's form, with the
  // archives of the objects it brings, and how Galaxy 1 is to make each.
  converts(base, patches) {
    const out = { files: new Map(), classes: [], patches: {}, left: [] };
    if (!this.second) return { ...out, patches };
    const seen = new Set(), planets = [], left = new Map();
    const use = (table, name) => {
      const made = this.support(table, name), key = name.toLowerCase();
      if (made.how === 'none') { left.set(name, (left.get(name) || 0) + 1); return false; }
      if (!seen.has(key)) {
        seen.add(key);
        if (/^(objinfo|mappartsinfo|planetobjinfo)$/.test(table)) for (const file of this.archivesOf(name)) out.files.set(`ObjectData/${file}.arc`, this.second.objectPath(file));
        if (made.how === 'like') out.classes.push({ name: this.second.objectFiles.get(key), like: made.like });
        if (made.how === 'planet') planets.push(Object.fromEntries(Object.entries(this.second.planets.get(key)).map(([k, v]) => [k, k.startsWith('ForceLow') ? '' : v])));
      }
      return true;
    };
    const whole = new Set(this.zones(base).map(z => z.name).filter(name => this.isSecond(name)));
    for (const [gamePath, patch] of Object.entries(patches)) {
      const scene = /^StageData\/(.+?)\.arc\//.exec(gamePath)?.[1] || '';
      if (this.isSecond(scene) || this.isSecond(scene.replace(/Scenario$/, ''))) continue;
      out.patches[gamePath] = patch;
      const table = PLACED.exec(gamePath.split('.arc/')[1] || '')?.[3];
      if (table && patch.add) out.patches[gamePath] = { ...patch, add: patch.add.filter(row => use(table, row.name)).map(row => this.fitting(table, row)) };
    }
    for (const scene of whole) {
      const files = new Map(this.stage(scene));
      for (const [file, data] of files) {
        const patch = patches[`StageData/${scene}.arc/${file}`], table = PLACED.exec(file)?.[3];
        if (!patch && !table) continue;
        const read = patched(this.table(data), patch);
        if (table && !/^(startinfo|generalposinfo|stageobjinfo|childobjinfo)$/.test(table)) read.rows = read.rows.filter(row => use(table, row.name)).map(row => this.fitting(table, row));
        files.set(file, writeBcsv(read));
      }
      out.files.set(`StageData/${scene}.arc`, this.pack(files, scene));
      const stars = this.scenario(scene);
      if (stars) out.files.set(`StageData/${scene}Scenario.arc`, this.pack(new Map([...stars].map(([file, data]) => [file, writeBcsv(patched(this.table(data), patches[`StageData/${scene}Scenario.arc/${file}`]))])), scene));
    }
    if (planets.length) { const at = 'ObjectData/PlanetMapDataTable.arc/planetmapdatatable.bcsv', was = out.patches[at]; out.patches[at] = { patch: 1, key: this.keyOf(at), ...was, add: [...was?.add || [], ...planets] }; }
    out.left = [...left].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count }));
    return out;
  }
  // The level as the archives of its own game with the edits in them. A Galaxy 2 stage keeps Galaxy 2's form: what was
  // changed is carried back to the rows its converted tables were made of.
  stageData(project) {
    const base = this.known(project.base), patches = { ...this.patches(project) }, extraRails = this.newRailFiles(project), second = this.isSecond(base), files = new Map(), notes = [];
    for (const [infoPath, addRows] of Object.entries(extraRails.pathAdds)) {
      const sceneName = infoPath.split('/')[1].replace(/\.arc$/, ''), st = this.stage(sceneName);
      const infoTbl = st.has('jmp/path/commonpathinfo') ? this.table(st.get('jmp/path/commonpathinfo')) : null;
      const allowed = infoTbl?.columns?.length ? new Set(infoTbl.columns.map(c => c.name)) : null;
      const filtered = addRows.map(r => Object.fromEntries(Object.entries(r).filter(([c]) => !allowed || allowed.has(c))));
      if (!patches[infoPath]) patches[infoPath] = { patch: 1, key: this.keyOf(infoPath), add: filtered };
      else patches[infoPath] = { ...patches[infoPath], add: [...(patches[infoPath].add || []), ...filtered] };
    }
    const extraByArchive = new Map();
    for (const [gamePath, data] of extraRails.files) {
      const [, archive, file] = /^StageData\/(.+?)\.arc\/(.+)$/.exec(gamePath) || [];
      if (archive) {
        if (!extraByArchive.has(archive)) extraByArchive.set(archive, new Map());
        extraByArchive.get(archive).set(file, data);
      }
    }
    const byArchive = new Map();
    for (const [gamePath, patch] of Object.entries(patches)) {
      const [, archive, file] = /^StageData\/(.+?)\.arc\/(.+)$/.exec(gamePath) || [];
      if (archive) byArchive.set(archive, { ...byArchive.get(archive), [file]: patch }); else notes.push(`${gamePath} is not part of the stage: its changes are left out`);
    }
    for (const archive of extraByArchive.keys()) if (!byArchive.has(archive)) byArchive.set(archive, {});
    for (const [archive, changes] of byArchive) {
      const scene = this.names.includes(archive) ? archive : archive.replace(/Scenario$/, ''), stars = scene !== archive;
      const extras = extraByArchive.get(archive);
      if (this.isSecond(scene)) {
        const made = this.second.edited(scene, stars, changes, patched);
        notes.push(...made.notes);
        for (const [name, data] of made.files) {
          const merged = new Map(data);
          if (extras && name === archive) for (const [f, bytes] of extras) merged.set(f, bytes);
          files.set(`StageData/${name}.arc`, this.pack(merged, scene));
        }
        continue;
      }
      const read = stars ? this.scenario(scene) : this.stage(scene);
      const merged = new Map([...read].map(([file, data]) => [file, changes[file] ? writeBcsv(patched(this.table(data), changes[file])) : data]));
      if (extras) for (const [f, bytes] of extras) merged.set(f, bytes);
      files.set(`StageData/${archive}.arc`, this.pack(merged, scene));
    }
    return { files, stage: { galaxy: second ? base.slice(PREFIX.length) : base, game: second ? 2 : 1 }, notes };
  }
  pack(files, name) {
    const root = { name: name.toLowerCase(), entries: [] }, tree = { root };
    for (const [file, data] of files) {
      const parts = file.split('/'), last = parts.pop();
      let dir = root;
      for (const part of parts) { let next = dir.entries.find(e => e.dir?.name === part); if (!next) dir.entries.push(next = { dir: { name: part, entries: [] } }); dir = next.dir; }
      dir.entries.push({ file: { name: last, flags: 0x11, id: 0, data } });
    }
    return this.archive.writeTree(tree);
  }
}
// A table with a patch of `patches` applied, as the game itself would.
function patched(table, patch) {
  if (!patch) return table;
  const is = where => (row, i) => Object.entries(where).every(([name, value]) => (name === '#' ? i : row[name]) === value), rows = table.rows.map(row => ({ ...row }));
  for (const { where, values } of patch.set || []) Object.assign(rows.find(is(where)) || {}, values);
  const gone = new Set((patch.remove || []).map(where => rows.findIndex(is(where))));
  return { ...table, rows: [...rows.filter((_, i) => !gone.has(i)), ...(patch.add || [])] };
}
// The settings go in the space native/editor_mod.c keeps for them.
function withSettings(library, text) {
  const start = library.indexOf('@LEVEL-SETTINGS\0'), end = library.indexOf('@SETTINGS-END\0'), room = start < 0 || end < start ? 0 : end - start - 16;
  const bytes = Buffer.from(text, 'ascii');
  if (bytes.length >= room) throw new Error(room ? 'Too many changed numbers for one mod.' : 'The editor\'s game code is out of date: run build-mod.bat again.');
  bytes.copy(library, start + 16);
  return library;
}
const modId = name => `level-${String(name).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'edit'}`;

// Builds a translucent 3D primitive mesh (unit extent 1000, scaled by object transform) for gravity/area/camera volumes.
function volumeMesh(role, shape = 'cube', centered = false) {
  const colors = { gravity: [0.15, 0.85, 0.30, 0.24], area: [0.20, 0.55, 1.0, 0.22], camera: [0.95, 0.25, 0.25, 0.22] };
  const c = colors[role] || colors.area, m = new Mesh(), opts = { translucent: true, doubleSided: true };
  const v = p => ({ p, c }), quad = (a, b, d, e) => { m.triangle(opts, [v(a), v(b), v(d)]); m.triangle(opts, [v(a), v(d), v(e)]); };
  const r = 500, y0 = centered ? -r : 0, y1 = centered ? r : 2 * r;
  if (shape === 'sphere') {
    const lat = 10, lon = 16;
    const pt = (i, j) => {
      const th = Math.PI * i / lat, ph = 2 * Math.PI * j / lon, s = Math.sin(th);
      return [r * s * Math.cos(ph), r * Math.cos(th), r * s * Math.sin(ph)];
    };
    for (let i = 0; i < lat; i++) for (let j = 0; j < lon; j++) quad(pt(i, j), pt(i + 1, j), pt(i + 1, j + 1), pt(i, j + 1));
  } else if (shape === 'cylinder') {
    const segs = 18;
    for (let i = 0; i < segs; i++) {
      const a0 = 2 * Math.PI * i / segs, a1 = 2 * Math.PI * (i + 1) / segs;
      const x0 = r * Math.cos(a0), z0 = r * Math.sin(a0), x1 = r * Math.cos(a1), z1 = r * Math.sin(a1);
      quad([x0, y0, z0], [x1, y0, z1], [x1, y1, z1], [x0, y1, z0]);
      m.triangle(opts, [v([0, y1, 0]), v([x0, y1, z0]), v([x1, y1, z1])]);
      m.triangle(opts, [v([0, y0, 0]), v([x1, y0, z1]), v([x0, y0, z0])]);
    }
  } else {
    const p = [[-r, y0, -r], [r, y0, -r], [r, y0, r], [-r, y0, r], [-r, y1, -r], [r, y1, -r], [r, y1, r], [-r, y1, r]];
    quad(p[0], p[1], p[2], p[3]); quad(p[4], p[7], p[6], p[5]);
    quad(p[0], p[4], p[5], p[1]); quad(p[2], p[6], p[7], p[3]);
    quad(p[1], p[5], p[6], p[2]); quad(p[3], p[7], p[4], p[0]);
  }
  return m.build();
}

module.exports = { Galaxy, modId, patched, volumeMesh };
