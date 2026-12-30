'use strict';
// Serves the editor to this computer only. See README.md for the folders it reads.
const http = require('http'), fs = require('fs'), path = require('path');
const { createLiveBridge } = require('./live');
const { createEvalBridge } = require('./eval-bridge');
const { encode } = require('./public/wire.js');
const { page, editorScript } = require('./page');
const { Galaxy, modId } = require('./galaxy');
const { play } = require('./play');
const challenge = require('./challenge'), { Own } = require('./own');
const dolphin = require('./dolphin'), emulator = require('./emulator');
const prefabsMod = require('./prefabs'), { validateStage } = require('./validator'), { exportPack } = require('./pack'), { generateBatch } = require('./batch');

const LOCAL = path.join(__dirname, '.local');
function settings() {
  const home = LOCAL, file = path.join(home, 'settings.json');
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw new Error(`${file}: ${error.message}`); }
  return { home, port: 8770, orbitPath: '', launcher: path.join(LOCAL, 'sms-launcher-src'), galaxyFiles: '', galaxy2Files: '', galaxy2Disc: '', library: path.join(home, 'library'), sunshineDisc: '', sunshinePort: '', sunshinePortDisc: '', dolphin: '', dolphinFolder: path.join(process.env.APPDATA || home, 'Dolphin Emulator'), sm64Rom: '', sm64Source: '', mupen64plus: '', sm64coopdx: '', sm64dsRom: '', sm64dsPort: '', melonds: '', desmume: '', nebulaSource: path.join(LOCAL, 'nebula-release-src'),
    nebulaInstall: path.join(LOCAL, 'nebula-portable/versions/2.0.0'), nebulaPak: path.join(LOCAL, 'nebula-portable/content/game.pak'), ...saved };
}

const { spawnSync } = require('child_process');
function findOrbit(config) {
  const candidates = [config.orbitPath, process.env.ORBIT_RL_LAB, 'D:\\3D-obstacles-env', path.resolve(__dirname, '..', 'orbit-rl-lab')].filter(Boolean);
  return candidates.find(dir => fs.existsSync(path.join(dir, 'tools', 'edited_levels.py'))) || null;
}

const slug = name => String(name || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'level';
const free = make => { for (let n = 1; ; n++) { const at = make(n > 1 ? `-${n}` : ''); if (!fs.existsSync(at)) return at; } };

// The added objects a level goes without, in one sentence.
const leftOut = list => list?.length ? ` Left out, for the game closes when they are added: ${list.reduce((n, o) => n + o.count, 0)} object(s) of ${list.length} kind(s) (${list.slice(0, 4).map(o => o.name).join(', ')}${list.length > 4 ? '…' : ''}).` : '';

// The games' libraries, each opened when it is first asked for.
function createLibrary(config) {
  const games = {}, cache = path.join(config.home, 'cache'), own = new Own({ folder: path.join(config.home, 'own'), launcher: config.launcher });
  const open = {
    galaxy: () => { if (!config.galaxyFiles) throw new Error('Set galaxyFiles in .local/settings.json to the folder with the extracted StageData and ObjectData.'); return new Galaxy({ launcher: config.launcher, files: config.galaxyFiles, nebulaSource: config.nebulaSource, nebulaInstall: config.nebulaInstall, nebulaPak: config.nebulaPak, cache }); },
    galaxy2: () => { if (!config.galaxy2Files) throw new Error('Set galaxy2Files in .local/settings.json to the folder with the extracted StageData and ObjectData of Galaxy 2.'); const { Galaxy2 } = require('./galaxy2'); return new Galaxy2({ launcher: config.launcher, files: config.galaxy2Files, nebulaSource: config.nebulaSource, nebulaInstall: config.nebulaInstall, cache: path.join(cache, 'galaxy2') }); },
    sunshine: () => { if (!config.sunshineDisc) throw new Error('Set sunshineDisc in .local/settings.json to your Super Mario Sunshine disc image.'); const { Sunshine } = require('./sunshine'); fs.mkdirSync(cache, { recursive: true }); return new Sunshine({ launcher: config.launcher, disc: config.sunshineDisc, cache }); },
    sm64: () => { if (!config.sm64Rom) throw new Error('Set sm64Rom in .local/settings.json to your own Super Mario 64 ROM.'); const { Sm64 } = require('./sm64'); return new Sm64({ rom: config.sm64Rom, source: config.sm64Source, own }); },
    sm64ds: () => { if (!config.sm64dsRom) throw new Error('Set sm64dsRom in .local/settings.json to your own Super Mario 64 DS ROM.'); const { Sm64ds } = require('./sm64ds'); return new Sm64ds({ rom: config.sm64dsRom }); },
  };
  return Object.assign(game => games[game] ||= open[game](), { open, own });
}
function checked(lib, game, input) {
  if (!input || input.format !== 'sms-world') throw new Error('This is not a level of this editor.');
  if ((input.game || 'sunshine') !== game) throw new Error(`This level is for Super Mario ${{ galaxy: 'Galaxy', galaxy2: 'Galaxy 2', sm64: '64', sm64ds: '64 DS' }[input.game] || 'Sunshine'}.`);
  const kept = challenge.clean(input.challenge), { challenge: _, ...rest } = input;
  if (game === 'sunshine') return { ...lib.clean(rest), ...kept && { challenge: kept } };
  lib.known(input.base);
  return { ...rest, ...kept && { challenge: kept }, name: String(input.name || 'My level').slice(0, 60) };
}

function createApp(config) {
  const lib = createLibrary(config), { open, own } = lib, exports = path.join(config.home, 'exports');
  const code = path.join(config.home, 'editor_mod.dll');
  const levelsDir = game => path.join(config.home, 'levels', game);
  const levelFile = (game, file) => { const at = path.resolve(String(file || '')); if (path.dirname(at) !== path.resolve(levelsDir(game)) || !at.endsWith('.json')) throw new Error('That level is not in the editor\'s folder.'); return at; };
  const check = (game, input) => checked(lib(game), game, input);
  const DEFAULT_PREFS = { retryDefault: false, galaxy2: { volume: 100 }, lives: { galaxy: 4, galaxy2: 4, sunshine: 4, sm64: 4, sm64ds: 4 }, sunshine: { engine: 'native', frameRate: 60, fps60: true, volume: 100 }, sm64: { engine: 'coopdx', volume: 100, resolution: '960x720' }, sm64ds: { engine: 'melonds', volume: 100, overclock: 300, renderer: 0, scale: 3, betterPolygons: false, screenFilter: false, logic60: false } };
  const loadPrefs = () => {
    const p = config.prefs || {};
    return {
      retryDefault: Boolean(p.retryDefault),
      lives: { ...DEFAULT_PREFS.lives, ...p.lives },
      galaxy2: { ...DEFAULT_PREFS.galaxy2, ...p.galaxy2 },
      sunshine: { ...DEFAULT_PREFS.sunshine, ...p.sunshine },
      sm64: { ...DEFAULT_PREFS.sm64, ...p.sm64 },
      sm64ds: { ...DEFAULT_PREFS.sm64ds, ...p.sm64ds },
    };
  };
  const savePrefs = next => {
    const file = path.join(config.home, 'settings.json');
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) {}
    const cleanNum = (v, min, max, fallback) => Number.isFinite(Number(v)) ? Math.max(min, Math.min(max, Math.round(Number(v)))) : fallback;
    const clean = {
      retryDefault: Boolean(next?.retryDefault),
      lives: Object.fromEntries(['galaxy', 'galaxy2', 'sunshine', 'sm64', 'sm64ds'].map(g => [g, cleanNum(next?.lives?.[g], 1, 99, 4)])),
      galaxy2: { volume: cleanNum(next?.galaxy2?.volume, 0, 100, 100) },
      sunshine: { engine: next?.sunshine?.engine === 'dolphin' ? 'dolphin' : 'native', frameRate: [30, 60, 120].includes(Number(next?.sunshine?.frameRate)) ? Number(next.sunshine.frameRate) : 60, fps60: next?.sunshine?.fps60 !== false, volume: cleanNum(next?.sunshine?.volume, 0, 100, 100) },
      sm64: { engine: next?.sm64?.engine === 'mupen64plus' ? 'mupen64plus' : 'coopdx', volume: cleanNum(next?.sm64?.volume, 0, 100, 100), resolution: /^\d{3,4}x\d{3,4}$/.test(String(next?.sm64?.resolution || '')) ? String(next.sm64.resolution) : '960x720' },
      sm64ds: {
        engine: next?.sm64ds?.engine === 'native' ? 'native' : 'melonds',
        volume: cleanNum(next?.sm64ds?.volume, 0, 100, 100),
        overclock: cleanNum(next?.sm64ds?.overclock, 100, 1000, 300),
        renderer: [0, 1, 2].includes(Number(next?.sm64ds?.renderer)) ? Number(next.sm64ds.renderer) : 0,
        scale: cleanNum(next?.sm64ds?.scale, 1, 8, 3),
        betterPolygons: Boolean(next?.sm64ds?.betterPolygons),
        screenFilter: Boolean(next?.sm64ds?.screenFilter),
        logic60: Boolean(next?.sm64ds?.logic60),
      },
    };
    config.prefs = clean;
    fs.mkdirSync(config.home, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ ...saved, prefs: clean }, null, 1));
    return clean;
  };
  const withDefaults = (game, project) => {
    const prefs = loadPrefs();
    const out = { ...project };
    if (!out.lives && prefs.lives[game] && prefs.lives[game] !== 4) out.lives = prefs.lives[game];
    if (out.retry === undefined && prefs.retryDefault) out.retry = true;
    return out;
  };
  const worked = (game, input) => withDefaults(game, challenge.apply(check(game, input), lib(game)).project);  // with its modes and randomizer in it

  // What the page may ask for, by game: the launcher's own calls, and Galaxy's tables and physics.
  const calls = {
    games: () => ({ galaxy: Boolean(config.galaxyFiles), galaxy2: Boolean(config.galaxy2Files), sunshine: Boolean(config.sunshineDisc), sm64: Boolean(config.sm64Rom), sm64ds: Boolean(config.sm64dsRom) }),
    levels: g => lib(g).levels(), catalog: g => lib(g).catalog(), load: (g, scene) => lib(g).load(scene), model: (g, ref) => lib(g).model(ref),
    budget: (g, p, episode) => g !== 'sunshine' ? {} : lib(g).budget(p, episode),
    textures: (g, base, list) => g !== 'sunshine' ? [] : lib(g).textures(base, list), models: (g, base, list) => g !== 'sunshine' ? [] : lib(g).models(base, list),
    retexturable: (g, ref) => g !== 'sunshine' ? [] : lib(g).retexturable(ref), stagePlan: (g, p) => g !== 'sunshine' ? { room: null, stages: [] } : lib(g).stagePlan(p),
    movement: (g, id, scene) => lib(g).movement?.(id, scene) || { fields: [], notes: [] },
    offers: (g, input) => challenge.offers(check(g, input), lib(g)),
    challenge: (g, input) => challenge.apply(check(g, input), lib(g)),
    code: (g, input) => challenge.toCode(g, input.base, input.challenge),
    fromCode: (g, text) => challenge.fromCode(text),
    properties: (g, id) => lib(g).properties(id), tableList: (g, scene) => lib(g).tableList(scene), table: (g, at) => lib(g).gameTable(at), physics: (g, project) => /^galaxy/.test(g) ? lib(g).facts.physics : lib(g).physics(project?.base, project),
    skies: g => lib(g).skies?.() || [],
    links: (g, input) => (input?.base && lib(g).links) ? lib(g).links(input.base, input) : { lines: [], nextFreeSwitch: {}, stats: {} },
    validate: (g, input) => validateStage(g, lib(g), check(g, input)),
    prefabs: g => prefabsMod.listPrefabs(path.join(config.home, 'prefabs'), g),
    savePrefab: (g, name, items) => prefabsMod.savePrefab(path.join(config.home, 'prefabs'), g, name, items),
    deletePrefab: (g, file) => prefabsMod.deletePrefab(path.join(config.home, 'prefabs'), g, file),
    exportPack(g, files, name, kind = 'default') {
      const projects = (Array.isArray(files) ? files : []).map(f => worked(g, own.unpack(JSON.parse(fs.readFileSync(levelFile(g, f), 'utf8')))));
      fs.mkdirSync(exports, { recursive: true });
      const outDir = free(n => path.join(exports, `${slug(name || `${g}-pack`)}${n}`));
      return exportPack({ game: g, projects, lib: lib(g), outDir, code, name: name || `${g}-pack`, kind });
    },
    batchExport(g, input, opts = {}) {
      const project = check(g, input);
      fs.mkdirSync(exports, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const outDir = free(n => path.join(exports, `batch-${slug(project.name)}-${stamp}${n}`));
      return generateBatch({ input: project, outDir, ...opts, lib: lib(g), config, exportStageFiles: Boolean(opts.exportStageFiles) });
    },
    orbitStatus() {
      const dir = findOrbit(config);
      return { found: Boolean(dir), path: dir || '', url: 'http://127.0.0.1:8765' };
    },
    sendToOrbit(g, input) {
      const orbitDir = findOrbit(config);
      if (!orbitDir) throw new Error('orbit-rl-lab not found. Set orbitPath in .local/settings.json or ORBIT_RL_LAB.');
      const saved = calls.save(g, input);
      const rel = `${g}/${path.basename(saved.file)}`;
      const venvPy = path.join(orbitDir, '.venv', 'Scripts', 'python.exe');
      const py = fs.existsSync(venvPy) ? venvPy : 'python';
      // Its reader takes the levels of the folders it knows; a Galaxy 2 one is given by its path.
      const known = g !== 'galaxy2', script = "import sys; from pathlib import Path; sys.path.insert(0, 'tools'); import edited_levels as e; made, notes = e.convert(Path('levels'), sys.argv[1], project_path=sys.argv[2]); print(made); [print(n) for n in notes]";
      const run = spawnSync(py, known ? [path.join(orbitDir, 'tools', 'edited_levels.py'), rel] : ['-c', script, rel, saved.file], {
        cwd: orbitDir,
        encoding: 'utf8',
        env: { ...process.env, MARIO_LEVEL_EDITOR: __dirname },
        timeout: 300000,
      });
      if (run.error) throw new Error(`Could not run Python for Orbit: ${run.error.message}`);
      if (run.status !== 0) throw new Error((run.stderr || run.stdout || `edited_levels.py exited with ${run.status}`).trim());
      const lines = (run.stdout || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      return { ok: true, file: saved.file, rel, orbitLevel: lines[0] || '', notes: lines.slice(1), orbitUrl: 'http://127.0.0.1:8765' };
    },
    prefs: g => ({ ...loadPrefs(), dsFps60: g === 'sm64ds' && config.sm64dsRom ? lib('sm64ds').word(lib('sm64ds').main, 0x2010bc8) !== 0xe590109c : null }),
    savePrefs: (_g, next) => savePrefs(next),
    ownPictures: (_g, text, name) => own.pictures(text, name),
    ownImport: (_g, text, name, pictures) => { const model = own.read(text, name, pictures), id = own.put(Buffer.from(JSON.stringify(model))); return { id, model }; },
    save(g, input) {
      const { file: _, ...project } = check(g, input);
      fs.mkdirSync(levelsDir(g), { recursive: true });
      let file = null;
      try { file = input.file && levelFile(g, input.file); } catch (_) { /* saved elsewhere: a new file here */ }
      file ||= free(n => path.join(levelsDir(g), `${slug(project.name)}${n}.json`));
      fs.writeFileSync(`${file}.new`, JSON.stringify({ ...project, savedAt: new Date().toISOString() }, null, 1));
      fs.renameSync(`${file}.new`, file);
      return { file };
    },
    projects(g) {
      if (!fs.existsSync(levelsDir(g))) return [];
      return fs.readdirSync(levelsDir(g)).filter(name => name.endsWith('.json')).flatMap(name => {
        const file = path.join(levelsDir(g), name);
        try { const p = JSON.parse(fs.readFileSync(file, 'utf8')); return [{ file, name: p.name, base: p.base, savedAt: p.savedAt }]; } catch (_) { return []; }
      }).sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt)));
    },
    open: (g, file) => { const at = levelFile(g, file); return { ...check(g, own.unpack(JSON.parse(fs.readFileSync(at, 'utf8')))), file: at }; },
    import: (g, project) => { const { file: _, ...rest } = check(g, own.unpack(project)); return rest; },
    delete: (g, file) => { fs.rmSync(levelFile(g, file), { force: true }); },
    export(g, input, kind) {
      const { file: _, ...project } = check(g, input);
      fs.mkdirSync(exports, { recursive: true });
      if (kind === 'project') { const at = free(n => path.join(exports, `${slug(project.name)}${n}.json`)); fs.writeFileSync(at, JSON.stringify(own.pack(project), null, 1)); return { file: at, message: `Exported ${at}` }; }
      const made = worked(g, project);
      if (g === 'galaxy') {
        const built = lib(g).buildMod(made, free(n => path.join(exports, `${modId(project.name)}${n}`)), { code });
        return { file: built.folder, message: `Exported ${built.folder} (${built.tables} tables, ${built.numbers} of the player's numbers). Copy it to Nebula's mods folder and turn it on.${leftOut(built.left)}` };
      }
      if (g === 'galaxy2') {
        const files = lib(g).discFiles(made);
        if (!files.size && !lib(g).memory([made]).length) throw new Error('This level changes nothing yet.');
        const at = free(n => path.join(exports, `${modId(project.name)}${n}`)), patch = dolphin.exportRiivolution({ folder: at, id: path.basename(at), name: project.name, files, memory: lib(g).memory([made]) });
        return { file: at, message: `Exported ${at} (${files.size} files). Copy what is in it to Load/Riivolution in Dolphin's folder, then right-click the game > Start with Riivolution Patches (${path.basename(patch)}). It holds files of your disc: keep it to yourself.${leftOut(lib(g).leftOut(made))}` };
      }
      const { name, data } = lib(g).file(made, kind), dir = free(n => path.join(exports, `${slug(project.name)}${n}`));
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, name), data);
      return { file: path.join(dir, name), message: `Exported ${path.join(dir, name)}` };
    },
    async play(g, input, scenario, character, evalMode = false) {
      const prefs = loadPrefs();
      if (g === 'sunshine') {
        const level = lib(g).playable(worked(g, input));
        if (prefs.sunshine.engine !== 'dolphin' && config.sunshinePort && fs.existsSync(config.sunshinePort)) {
          return dolphin.playNative({ program: config.sunshinePort, disc: config.sunshinePortDisc || config.sunshineDisc, root: path.join(config.home, 'play-sunshine-native'), frameRate: prefs.sunshine.frameRate, volume: prefs.sunshine.volume, ...level });
        }
        return dolphin.play({ dolphin: config.dolphin, owner: config.dolphinFolder, root: path.join(config.home, 'play-sunshine'), fps60: prefs.sunshine.fps60, volume: prefs.sunshine.volume, ...level });
      }
      if (g === 'sm64' && prefs.sm64.engine !== 'mupen64plus' && config.sm64coopdx && fs.existsSync(config.sm64coopdx)) {
        const { luaMod } = require('./sm64-coop');
        const lua = luaMod(lib(g), worked(g, input), { star: scenario });
        return emulator.playCoop({ program: config.sm64coopdx, root: path.join(config.home, 'play-sm64coopdx'), lua, volume: prefs.sm64.volume, resolution: prefs.sm64.resolution });
      }
      if (g === 'sm64ds' && prefs.sm64ds.engine === 'native' && config.sm64dsPort && fs.existsSync(config.sm64dsPort)) {
        const sm64dsPort = require('./sm64ds-port');
        return sm64dsPort.playNative({ program: config.sm64dsPort, liveMem: path.join(config.home, 'live_mem.exe'), ds: lib(g), project: worked(g, input), star: scenario, character, volume: prefs.sm64ds.volume, logic60: prefs.sm64ds.logic60 });
      }
      if (g === 'sm64' || g === 'sm64ds') {
        const program = g === 'sm64' ? config.mupen64plus : (config.melonds && fs.existsSync(config.melonds) ? config.melonds : config.desmume), rom = lib(g).build(worked(g, input), { play: { star: scenario, character } });
        const opts = g === 'sm64' ? { volume: prefs.sm64.volume, resolution: prefs.sm64.resolution }
          : { volume: prefs.sm64ds.volume, overclock: prefs.sm64ds.overclock, renderer: prefs.sm64ds.renderer, scale: prefs.sm64ds.scale, betterPolygons: prefs.sm64ds.betterPolygons, screenFilter: prefs.sm64ds.screenFilter };
        return emulator[g === 'sm64' ? 'playN64' : 'playDs']({ program, root: path.join(config.home, `play-${g}`), rom, ...opts });
      }
      const project = worked(g, input), galaxy = lib(g), star = Number.isInteger(scenario) && scenario > 0 ? scenario : 1;
      if (!galaxy.isGalaxy(project.base)) throw new Error('A zone is part of a galaxy: open the galaxy it is in to play it.');
      if (g === 'galaxy2') {
        if (/^(FileSelect|WorldMap08Galaxy)$/.test(project.base)) throw new Error(`${project.base} cannot be played: ${project.base === 'FileSelect' ? 'it is the file screen, not a galaxy' : 'it is a leftover the game never opens, and closes in it'}.`);
        const started = await dolphin.playGalaxy2({ dolphin: config.dolphin, owner: config.dolphinFolder, root: path.join(config.home, 'play-galaxy2'), disc: config.galaxy2Disc, volume: prefs.galaxy2.volume, stage: project.base, scenario: star, lives: project.lives, files: galaxy.discFiles(project), memory: galaxy.memory([project]) });
        return { ...started, message: started.message + leftOut(galaxy.leftOut(project)) };
      }
      const started = await play({ id: modId(project.name), install: config.nebulaInstall, pak: config.nebulaPak, importer: path.join(config.home, 'importer.exe'), library: config.library, root: path.join(config.home, 'play'), build: folder => galaxy.buildMod(project, folder, { code, evalMode: Boolean(evalMode), play: { stage: project.base, scenario: star, character } }) });
      return { ...started, message: started.message + leftOut(started.left) };
    },
  };

  const TYPES = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
  const three = [path.join(config.launcher, 'node_modules/three/build'), path.join(config.home, 'three')];
  function asset(url) {
    const within = (dir, name) => { const at = path.resolve(dir, `.${path.sep}${name}`); return at.startsWith(path.resolve(dir) + path.sep) && fs.existsSync(at) && fs.statSync(at).isFile() ? at : null; };
    if (url.startsWith('/public/')) return within(path.join(__dirname, 'public'), url.slice(8));
    if (url.startsWith('/src/')) return within(path.join(config.launcher, 'src'), url.slice(5));
    if (url.startsWith('/node_modules/three/build/')) return three.map(dir => within(dir, url.slice(26))).find(Boolean) || null;
    return null;
  }

  const live = createLiveBridge(config);
  const evalBridge = createEvalBridge(live);

  const server = http.createServer(async (request, response) => {
    const send = (status, type, body) => { response.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'" }); response.end(body); };
    try {
      // only pages of this server: another site cannot name this host or send this header
      if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(request.headers.host || '')) return send(403, 'text/plain', 'Only on this computer.');
      const parsed = new URL(request.url, 'http://localhost'), url = decodeURIComponent(parsed.pathname);
      if (request.method === 'GET' && url === '/api/live/stream') return live.attachStream(request, response, parsed.searchParams.get('game') || '');
      if (request.method === 'GET' && url === '/api/eval/state') {
        const g = parsed.searchParams.get('game') || 'galaxy';
        const state = await evalBridge.getState(g);
        return send(200, 'application/json', JSON.stringify(state || { ok: false, game: g, note: 'No live telemetry yet.', capabilities: evalBridge.capabilities(g) }));
      }
      if (request.method === 'POST' && url.startsWith('/api/eval/')) {
        if (request.headers['x-level-editor'] !== '1') return send(403, 'text/plain', 'Only from the editor.');
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        const answer = result => send(result.refused ? 409 : 200, 'application/json', JSON.stringify(result));
        if (url === '/api/eval/mode') return answer(await evalBridge.setMode(body.active, body.game || ''));
        if (url === '/api/eval/action') return answer(await evalBridge.sendAction(body.game || 'galaxy', body.action ?? body.keys ?? []));
        if (url === '/api/eval/reset') return send(200, 'application/json', JSON.stringify(await evalBridge.resetStage(body.game || 'galaxy', body)));
        return send(404, 'application/json', JSON.stringify({ ok: false, note: 'Unknown eval endpoint.' }));
      }
      if (request.method === 'POST' && url === '/api/live/cmd') {
        if (request.headers['x-level-editor'] !== '1') return send(403, 'text/plain', 'Only from the editor.');
        const chunks = [];
        for await (const chunk of request) chunks.push(chunk);
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if (evalBridge.isEvalActive() && evalBridge.isCheatCommand(body.cmd)) {
          return send(403, 'application/json', JSON.stringify({ ok: false, note: 'Blocked during pure read-only eval mode.' }));
        }
        return send(200, 'application/json', JSON.stringify(await live.sendCommand(body.game || '', body.cmd)));
      }
      if (request.method === 'POST' && url.startsWith('/api/')) {
        if (request.headers['x-level-editor'] !== '1') return send(403, 'text/plain', 'Only from the editor.');
        const [game, name] = url.slice(5).split('/'), chunks = [];
        let size = 0;
        for await (const chunk of request) { size += chunk.length; if (size > 256e6) return send(413, 'text/plain', 'Too big.'); chunks.push(chunk); }
        if (!Object.hasOwn(open, game) || !Object.hasOwn(calls, name)) return send(404, 'text/plain', 'No such call.');
        try { return send(200, 'application/octet-stream', Buffer.from(encode(await calls[name](game, ...JSON.parse(Buffer.concat(chunks).toString('utf8') || '[]')) ?? null))); }
        catch (error) { console.error(`${game} ${name}: ${error.stack || error}`); return send(400, 'text/plain; charset=utf-8', error.message || String(error)); }
      }
      if (request.method !== 'GET') return send(405, 'text/plain', 'No.');
      if (url === '/') return send(200, 'text/html; charset=utf-8', page(config.launcher));
      if (url === '/src/world-editor.js') return send(200, TYPES['.js'], editorScript(fs.readFileSync(path.join(config.launcher, 'src/world-editor.js'), 'utf8')));
      if (url === '/src/world-gizmo.js') return send(200, TYPES['.js'], fs.readFileSync(path.join(__dirname, 'public/world-gizmo.js')));
      const file = asset(url);
      return file ? send(200, TYPES[path.extname(file)] || 'application/octet-stream', fs.readFileSync(file)) : send(404, 'text/plain', 'Not found.');
    } catch (error) { console.error(error); if (!response.headersSent) send(500, 'text/plain; charset=utf-8', error.message || String(error)); }
  });
  server.on('close', () => live.close());
  return server;
}

if (require.main === module) {
  const config = settings();
  createApp(config).listen(config.port, '127.0.0.1', () => console.log(`Level editor: http://127.0.0.1:${config.port}`));
}
module.exports = { createApp, createLibrary, checked, settings };
