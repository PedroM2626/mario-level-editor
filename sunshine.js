'use strict';
// The Sunshine side: the launcher's own library and level builder, called the way its main process does.
const fs = require('fs'), path = require('path');
const numbers = require('./sunshine-code'), texts = require('./texts'), { changesOf } = require('./tables');

class Sunshine {
  constructor({ launcher, disc, cache }) {
    const from = name => require(path.join(launcher, 'src', name));
    this.world = from('world.js'); this.stage = from('world-stage.js'); this.scene = from('scene-bin.js'); this.disc = from('disc.js'); this.archive = from('archive.js'); this.pictures = () => from('texture-image.js');
    this.library = new this.world.Library(disc);
    this.cache = cache;
  }
  levels() {
    const { world, library, stage } = this, worlds = [], scenes = {}, all = library.scenes();
    for (const scene of all) {
      const owner = world.worldOf(scene);
      let entry = worlds.find(w => w.id === owner.id);
      if (!entry) worlds.push(entry = { id: owner.id, name: owner.name, scenes: [] });
      entry.scenes.push(scene);
      scenes[scene] = { label: world.sceneLabel(scene), world: owner.id };
    }
    const order = id => { const i = world.WORLDS.findIndex(w => w.id === id); return i < 0 ? world.WORLDS.length : i; };
    worlds.sort((a, b) => order(a.id) - order(b.id));
    return { game: 'sunshine', disc: { gameId: library.gameId }, worlds, scenes, surfaces: world.SURFACES, groundTypes: world.GROUND_TYPES, cameraTypes: world.CAMERA_TYPES, palette: stage.palette(library), paletteGroups: stage.PALETTE_GROUPS,
      prefabs: stage.prefabs(library), worldNames: Object.fromEntries(worlds.map(w => [w.id, w.name])), defaultScene: all.includes('dolpic0') ? 'dolpic0' : all[0] };
  }
  async catalog() {
    const file = path.join(this.cache, `sunshine-${this.library.gameId}-${this.library.stamp}-v${this.world.CATALOG_VERSION}.json`);
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { /* first run */ }
    const catalog = await this.world.buildCatalog(this.library);
    fs.writeFileSync(file, JSON.stringify(catalog));
    return catalog;
  }
  load(scene) { return this.world.loadLevel(this.library, String(scene)); }
  // --- Numbers: the player's, the stage's enemies' and its rails' (sunshine-code.js) ---
  sources(scene) { return { common: this.common ||= new Map([...this.archive.rarc(this.library.read('data/params.szs'))].map(([k, v]) => [k.toLowerCase(), v])), stage: this.library.files(scene) }; }
  physics(scene, project = {}) {
    if (!this.library.scenes().includes(scene)) throw new Error(`There is no stage ${scene}.`);
    const types = [...this.load(scene).objects, ...project.added || []].map(o => String(o.type || '').toLowerCase());
    return numbers.fields({ ...this.sources(scene), types: [...new Set(types)] });
  }
  knobs(project) {
    return this.physics(project.base, project).filter(f => f.kind && f.values[0]).map(f => ({ at: { physics: f.name, index: 0 }, column: f.name, kind: f.kind, value: project.physics?.[f.name]?.[0] ?? f.values[0], whole: f.whole, min: f.min, max: f.max, inverse: f.kind === 'shot',
      name: f.group, what: f.label.toLowerCase(), like: f.rail !== undefined ? f.group : f.kind === 'enemy' || f.kind === 'shot' ? `${f.group}|${f.kind}` : `player|${f.kind}` }));
  }
  // Rail speed & wait fields for a selected Sunshine object (matched by rail name inside its scene.bin node).
  movement(id, scene) {
    if (!scene || !this.library.scenes().includes(scene) || !/^\d+(?:\/\d+)*$/.test(String(id || ''))) return { fields: [], notes: [] };
    const rails = this.physics(scene).filter(f => f.name.startsWith('rail|'));
    if (!rails.length) return { fields: [], notes: [] };
    this.trees_ ||= new Map();
    if (!this.trees_.has(scene)) this.trees_.set(scene, this.scene.parse(this.library.files(scene).get('map/scene.bin')));
    let node = this.trees_.get(scene);
    for (const part of String(id).split('/')) { node = node?.children?.[Number(part)]; if (!node) return { fields: [], notes: [] }; }
    if (!node.data) return { fields: [], notes: [] };
    const text = node.data.toString('latin1'), matched = [...new Set(rails.map(f => f.name.split('|')[1]))].filter(rn => text.includes(rn));
    if (!matched.length) return { fields: [], notes: [] };
    const fields = rails.filter(f => matched.includes(f.name.split('|')[1])).map(f => ({ name: f.name, label: `${matched.length > 1 ? `${f.name.split('|')[1]} · ` : ''}${f.label}`, value: f.values[0], min: f.min, max: f.max, whole: true }));
    return { fields, notes: [`Rail: ${matched.join(', ')} (from map/scene.ral).`] };
  }
  // --- Tables: what the stage's characters and signs say, in each of the disc's languages ---
  tableList(scene) {
    const group = this.levels().scenes[scene]?.label || scene;
    return [...this.library.files(scene).keys()].filter(k => /^map\/message\w*\.bmg$/.test(k)).map(k => ({ group, path: `${scene}/${k}`, label: `Texts${{ en: ' in English', fr: ' in French', ge: ' in German', it: ' in Italian', sp: ' in Spanish' }[/_(\w\w)\.bmg$/.exec(k)?.[1]] || ''}` }));
  }
  gameTable(path) {
    const [, scene, file] = /^([^/]+)\/(map\/message\w*\.bmg)$/.exec(path) || [], data = scene && this.library.scenes().includes(scene) && this.library.files(scene).get(file);
    if (!data) throw new Error('That table is not in the game.');
    return { path, key: ['#'], columns: [{ name: 'text', type: 'text', long: true }], rows: texts.readBank(data).map(text => ({ text })) };
  }
  // The level's own files: what the launcher's builder puts into the stage last.
  extra(project) {
    const said = new Map(), base = project.base;
    for (const { path, row, value } of changesOf(project.tables, path => this.gameTable(path))) {
      if (!path.startsWith(`${base}/`)) throw new Error(`${path} is not part of this stage.`);
      const file = path.slice(base.length + 1);
      if (!said.has(file)) said.set(file, {});
      said.get(file)[row] = texts.bankLine(value);
    }
    if (!Object.keys(project.physics || {}).length && !said.size) return project;
    const from = this.sources(project.base), changed = numbers.files(project, this.physics(project.base, project), { ...from, rail: Object.keys(project.physics || {}).some(k => k.startsWith('rail|')) ? this.world.buildScene(this.library, project).rail : null });
    for (const [file, lines] of said) changed[file] = this.world.setMessages(from.stage.get(file), lines);
    return { ...project, files: Object.fromEntries(Object.entries(changed).map(([k, v]) => [k, v.toString('base64')])) };
  }
  model(ref) { if (String(ref).includes('..') || String(ref).startsWith('modmodel|')) throw new Error('That model is not on your disc.'); return this.library.model(String(ref)); }
  clean(input) {
    const project = this.world.cleanProject(input, this.library.scenes()), stamp = this.library.stageStamp(project.base);
    if (project.stamp && project.stamp !== stamp) throw new Error('This level was made with a different copy of its stage.');
    return { ...project, ...input.physics && Object.keys(input.physics).length ? { physics: input.physics } : {}, ...input.tables && Object.keys(input.tables).length ? { tables: input.tables } : {}, ...Number.isInteger(input.lives) && input.lives >= 1 && input.lives <= 99 ? { lives: input.lives } : {}, ...input.retry ? { retry: true } : {}, stamp };
  }
  budget(input, episode) { const p = this.clean(input); return this.world.levelBudget(this.library, { ...p, pieces: this.world.piecesInEpisode(p, Number.isInteger(episode) ? episode : 0) }); }
  textures(base, list) { return this.stage.setUserTextures(this.library, String(base || ''), list); }
  models(base, list) { return this.stage.setUserModels(this.library, String(base || ''), list); }
  retexturable(ref) { const { writePng } = this.pictures(); return this.world.retexturable(this.library, String(ref)).map(({ rgba, ...t }) => ({ ...t, png: writePng(t.width, t.height, rgba).toString('base64') })); }
  stagePlan(project) { const plan = this.world.stagePlan(project || {}); return { room: null, stages: plan.main.map((_, k) => ({ kind: 'episode', episode: k, name: plan.episodes[k]?.name || project.name })) }; }
  // { name, data } of an exported file
  file(input, kind) {
    const project = this.clean(input), { world, library } = this;
    if (kind === 'szs') return { name: `${project.base}.szs`, data: world.buildArchive(library, this.extra(project)).data };
    if (kind === 'scene-bin') return { name: 'scene.bin', data: this.scene.serialize(world.buildScene(library, project).tree) };
    if (kind === 'collision') return { name: 'map.col', data: world.buildCollision(library, project) };
    if (kind === 'model') return { name: 'map.bmd', data: world.buildModel(library, project) || library.files(project.base).get('map/map/map.bmd') };
    throw new Error('Install custom levels and play them from the launcher itself: here, export the stage archive or the level file.');
  }
  // What dolphin.js needs to start an edited stage; the disc's table names one area and episode for each.
  playable(input) {
    const project = this.clean(input), at = this.world.stageStart(this.library, project.base);
    if (!at) throw new Error(`The game's own table of stages does not name ${project.base}: it cannot be started.`);
    const { Disc } = this.disc, disc = new Disc(this.library.rom);
    try {
      const head = disc.read(0x420, 4).readUInt32BE(0), sizes = disc.read(head, 0x100);
      let end = 0x100;
      for (let i = 0; i < 18; i++) end = Math.max(end, sizes.readUInt32BE(i * 4) + sizes.readUInt32BE(144 + i * 4));
      return { disc: this.library.rom, gameId: this.library.gameId, scene: project.base, ...at, ...project.lives ? { lives: project.lives } : {}, dol: disc.read(head, end), data: this.world.buildArchive(this.library, this.extra(project)).data };
    } finally { disc.close(); }
  }
}
module.exports = { Sunshine };
