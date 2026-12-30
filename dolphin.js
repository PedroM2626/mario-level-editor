'use strict';
// Play for Sunshine and Galaxy 2 (at the end): Dolphin runs the player's own disc with the edited stage in place of the disc's, and goes straight
// to it. The disc is not changed; the emulator keeps a folder of its own, apart from the player's.
const fs = require('fs'), path = require('path');
const { spawn } = require('child_process');

const wait = ms => new Promise(done => setTimeout(done, ms));
const word = value => (value >>> 0).toString(16).padStart(8, '0').toUpperCase();

// The main program's sections: [{ at: address in memory, data }]
function sections(dol) {
  const out = [];
  for (let i = 0; i < 18; i++) {
    const from = dol.readUInt32BE(i * 4), at = dol.readUInt32BE(72 + i * 4), size = dol.readUInt32BE(144 + i * 4);
    if (size) out.push({ at, data: dol.subarray(from, from + size) });
  }
  return out;
}

// After its logos the game names the title as the next place and shows the opening. There it is told to make the stage at
// once. The code is found by its shape, so discs of other regions, whose addresses differ, do as well.
//   li r3,15 / li r0,0 / stb r3,18(r31) / stb r0,19(r31) / sth r0,20(r31)
const TITLE = [0x3860000f, 0x38000000, 0x987f0012, 0x981f0013, 0xb01f0014];
//   mr r3,r31 / bl isThereAMovie / clrlwi. r0,r3,24 / beq   : where the game makes a stage
function startPatch(dol, area, episode) {
  for (const { at, data } of sections(dol)) {
    const read = i => data.readUInt32BE(i * 4), words = data.length >> 2, found = [];
    for (let i = 2; i + 5 < words; i++) if (TITLE.every((v, k) => read(i + k) === v)) found.push(i - 2);
    if (found.length !== 1) continue;
    const here = found[0];
    let make = -1;
    for (let i = here - 1; i > here - 128 && i >= 0; i--) if (read(i) === 0x7fe3fb78 && (read(i + 1) & 0xfc000003) >>> 0 === 0x48000001 && read(i + 2) === 0x5460063f && read(i + 3) >>> 16 === 0x4182) { make = i; break; }
    if (make < 0) break;
    const code = [
      0x38600000 | area << 8 | episode,                      // li r3, area and episode
      0xb07f000e, 0xb07f0012,                                // sth r3,14(r31) / sth r3,18(r31): this place, and the next
      0x38000005, 0x981f0008,                                // li r0,5 / stb r0,8(r31): the game is in a stage
      (0x48000000 | (make - here - 5) * 4 & 0x3fffffc) >>> 0, // b: make it
    ];
    return code.map((value, k) => ({ at: at + (here + k) * 4, value, was: read(here + k) }));
  }
  throw new Error('This disc\'s program is not one this editor knows how to start in a stage.');
}

const escape = text => String(text).replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
// The disc as Dolphin is to see it: one file and a few words of memory changed.
function patchFile({ gameId, scene, patch }) {
  return `<wiidisc version="1">
<id game="${escape(gameId.slice(0, 4))}"/>
<options><section name="Level"><option name="Level" default="1"><choice name="On"><patch id="level"/></choice></option></section></options>
<patch id="level">
<file disc="/data/scene/${escape(scene)}.szs" external="/${escape(scene)}.szs"/>
${patch.map(p => `<memory offset="0x${word(p.at)}" value="${word(p.value)}" original="${word(p.was)}"/>`).join('\n')}
</patch>
</wiidisc>
`;
}

const ini = groups => Object.entries(groups).map(([name, values]) => `[${name}]\n${Object.entries(values).map(([k, v]) => `${k} = ${v}`).join('\n')}\n`).join('\n');

// 60 FPS Gecko codes (adjusting both VI pacing and delta-time so game speed stays normal).
const GECKO_60FPS = {
  GMSE01: ['044167B8 3F800000', '042FCB24 60000000', '04414904 3CA3D70A', 'C20066EC 00000002', 'C2C28028 EC2105B2', 'FEC00890 00000000'],
  GMSP01: ['0440DD10 3F800000', '042F4CB4 60000000', '0440BE54 3CA3D70A', 'C20066EC 00000002', 'C2C28028 EC2105B2', 'FEC00890 00000000'],
};

// The emulator's own folder: the player's buttons and picture settings are copied once, the rest is ours.
function profile(folder, owner, gameId, { fps60 = true, volume = 100 } = {}) {
  const config = path.join(folder, 'Config');
  fs.mkdirSync(config, { recursive: true });
  for (const name of ['GCPadNew.ini', 'GFX.ini', 'Hotkeys.ini']) if (!fs.existsSync(path.join(config, name)) && owner && fs.existsSync(path.join(owner, 'Config', name))) fs.copyFileSync(path.join(owner, 'Config', name), path.join(config, name));
  const main = path.join(config, 'Dolphin.ini'), vol = Math.max(0, Math.min(100, Math.round(Number(volume) || 0)));
  if (!fs.existsSync(main)) fs.writeFileSync(main, ini({
    Interface: { ConfirmStop: 'False', UsePanicHandlers: 'True' }, Display: { RenderToMain: 'False', RenderWindowWidth: 1280, RenderWindowHeight: 960 },
    Core: { SkipIPL: 'True', SIDevice0: 6, SlotA: 8, SlotB: 255, EnableCheats: fps60 ? 'True' : 'False', PAL60: fps60 ? 'True' : 'False' },
    DSP: { Volume: String(vol) },
    Analytics: { Enabled: 'False', PermissionAsked: 'True' }, AutoUpdate: { UpdateTrack: '' } }));
  else {
    let text = fs.readFileSync(main, 'utf8')
      .replace(/^EnableCheats\s*=\s*\w+/m, `EnableCheats = ${fps60 ? 'True' : 'False'}`)
      .replace(/^PAL60\s*=\s*\w+/m, `PAL60 = ${fps60 ? 'True' : 'False'}`);
    if (!/^PAL60\s*=/m.test(text) && /^\[Core\]/m.test(text)) text = text.replace(/^\[Core\]/m, `[Core]\nPAL60 = ${fps60 ? 'True' : 'False'}`);
    if (/^Volume\s*=/m.test(text)) text = text.replace(/^Volume\s*=\s*\d+/m, `Volume = ${vol}`);
    else if (/^\[DSP\]/m.test(text)) text = text.replace(/^\[DSP\]/m, `[DSP]\nVolume = ${vol}`);
    else text += `\n[DSP]\nVolume = ${vol}\n`;
    fs.writeFileSync(main, text);
  }
  const code = GECKO_60FPS[gameId], games = path.join(folder, 'GameSettings'), file = path.join(games, `${gameId}.ini`);
  if (code) {
    fs.mkdirSync(games, { recursive: true });
    fs.writeFileSync(file, fps60 ? `[Gecko]\n$60FPS\n${code.join('\n')}\n\n[Gecko_Enabled]\n$60FPS\n` : `[Gecko]\n$60FPS\n${code.join('\n')}\n\n[Gecko_Enabled]\n`);
  }
}

// Starting lives patch: finds `bne +8 / li r5, 4 / lis r4, 4` (TFlagManager::setFlag(0x40000, 4)) across regions.
function livesPatch(dol, lives) {
  if (!Number.isInteger(lives) || lives < 1 || lives > 99) return [];
  for (const { at, data } of sections(dol)) {
    const read = i => data.readUInt32BE(i * 4), words = data.length >> 2;
    for (let i = 0; i + 2 < words; i++) if (read(i) === 0x40820008 && read(i + 1) === 0x38a00004 && read(i + 2) === 0x3c800004) return [{ at: at + (i + 1) * 4, value: (0x38a00000 | lives) >>> 0, was: 0x38a00004 }];
  }
  return [];
}

// Writes what Dolphin opens and returns its path. `dol`: the disc's program; `data`: the edited scene archive.
function write({ disc, gameId, scene, area, episode, lives, data, dol, root }) {
  const patch = [...startPatch(dol, area, episode), ...livesPatch(dol, lives)], files = path.join(root, 'level');
  fs.rmSync(files, { recursive: true, force: true });
  fs.mkdirSync(files, { recursive: true });
  fs.writeFileSync(path.join(files, `${scene}.szs`), data);
  fs.writeFileSync(path.join(files, 'level.xml'), patchFile({ gameId, scene, patch }));
  return descriptor(files, disc);
}
// What Dolphin opens: the disc with the patch beside it.
function descriptor(files, disc) {
  const start = path.join(files, 'level.json');
  fs.writeFileSync(start, JSON.stringify({ type: 'dolphin-game-mod-descriptor', version: 1, 'base-file': disc.replace(/\\/g, '/'), 'display-name': 'Level editor',
    riivolution: { patches: [{ xml: 'level.xml', root: '.', options: [{ 'section-name': 'Level', 'option-name': 'Level', choice: 1 }] }] } }, null, 1));
  return start;
}

async function play({ dolphin, owner, root, fps60 = true, volume = 100, ...level }) {
  if (!dolphin || !fs.existsSync(dolphin)) throw new Error('Set dolphin in .local/settings.json to your Dolphin.exe.');
  const start = write({ root, ...level }), user = path.join(root, 'user');
  profile(user, owner, level.gameId, { fps60, volume });
  return { pid: await open(dolphin, user, start, root), message: 'Dolphin is opening your level: it comes after the logos.' };
}
async function open(dolphin, user, start, root) {
  const game = spawn(dolphin, ['--batch', '--user', user, '--exec', start], { cwd: root, detached: true, stdio: 'ignore' });
  let failed = null;
  game.on('error', error => { failed = error; });
  game.unref();
  await wait(2500);
  if (failed) throw failed;
  if (game.exitCode !== null) throw new Error(`Dolphin closed at once (${game.exitCode}).`);
  return game.pid;
}

// --- Galaxy 2 ---
// files: Map(path on the disc → data), each put in the place of the disc's own; memory: see galaxy2-start.js.
function galaxy2Patch({ files, memory = [], folder = '', name = 'Level' }) {
  return `<wiidisc version="1">
<id game="SB4E"/>
<options><section name="${escape(name)}"><option name="${escape(name)}" default="1"><choice name="On"><patch id="level"/></choice></option></section></options>
<patch id="level">
${[...files.keys()].map(file => `<file disc="/${escape(file)}" external="${escape(`${folder}/${file}`)}"/>`).join('\n')}
${memory.map(m => `<memory offset="0x${word(m.at)}" value="${m.value}"${m.was ? ` original="${m.was}"` : ''}/>`).join('\n')}
</patch>
</wiidisc>
`;
}
function putFiles(folder, files) { for (const [name, data] of files) { const at = path.join(folder, name); fs.mkdirSync(path.dirname(at), { recursive: true }); fs.writeFileSync(at, data); } }
// As Riivolution wants it on a card: riivolution/<id>.xml, and the files in a folder of their own.
function exportRiivolution({ folder, id, name, files, memory }) {
  putFiles(path.join(folder, id), files);
  const patch = path.join(folder, 'riivolution', `${id}.xml`);
  fs.mkdirSync(path.dirname(patch), { recursive: true });
  fs.writeFileSync(patch, galaxy2Patch({ files, memory, folder: `/${id}`, name: name || 'Level' }));
  return patch;
}

// The emulator's folder for Galaxy 2: the player's Wii Remote and picture settings are copied once, the rest is ours.
function wiiProfile(folder, owner, volume) {
  const config = path.join(folder, 'Config'), main = path.join(config, 'Dolphin.ini'), vol = Math.max(0, Math.min(100, Math.round(Number(volume) || 0)));
  fs.mkdirSync(config, { recursive: true });
  for (const name of ['WiimoteNew.ini', 'GCPadNew.ini', 'GFX.ini', 'Hotkeys.ini']) if (!fs.existsSync(path.join(config, name)) && owner && fs.existsSync(path.join(owner, 'Config', name))) fs.copyFileSync(path.join(owner, 'Config', name), path.join(config, name));
  if (!fs.existsSync(main)) fs.writeFileSync(main, ini({ Interface: { ConfirmStop: 'False', UsePanicHandlers: 'True' }, Display: { RenderToMain: 'False', RenderWindowWidth: 1280, RenderWindowHeight: 720 },
    Core: { EnableCheats: 'False' }, DSP: { Volume: vol }, Analytics: { Enabled: 'False', PermissionAsked: 'True' }, AutoUpdate: { UpdateTrack: '' } }));
  else {
    const text = fs.readFileSync(main, 'utf8');
    fs.writeFileSync(main, /^Volume\s*=/m.test(text) ? text.replace(/^Volume\s*=.*$/m, `Volume = ${vol}`) : /^\[DSP\]/m.test(text) ? text.replace(/^\[DSP\]/m, `[DSP]\nVolume = ${vol}`) : `${text}\n[DSP]\nVolume = ${vol}\n`);
  }
}
function writeGalaxy2({ root, disc, files, stage, scenario, lives, memory = [] }) {
  const { startPatch, discId } = require('./galaxy2-start'), folder = path.join(root, 'level');
  if (!disc || !fs.existsSync(disc)) throw new Error('Set galaxy2Disc in .local/settings.json to your own Super Mario Galaxy 2 disc image (USA).');
  const id = discId(disc);
  if (id !== 'SB4E01') throw new Error(`Play needs the American Super Mario Galaxy 2 (SB4E01); ${path.basename(disc)} is ${/^\w{6}$/.test(id) ? id : 'not a disc image this editor knows'}.`);
  try { fs.rmSync(folder, { recursive: true, force: true }); } catch (_) { throw new Error('The game is still open. Close Dolphin, then play again.'); }
  fs.mkdirSync(folder, { recursive: true });
  putFiles(folder, files);
  fs.writeFileSync(path.join(folder, 'level.xml'), galaxy2Patch({ files, memory: [...startPatch({ stage, scenario, lives }), ...memory] }));
  return descriptor(folder, disc);
}
async function playGalaxy2({ dolphin, owner, root, volume = 100, ...level }) {
  if (!dolphin || !fs.existsSync(dolphin)) throw new Error('Set dolphin in .local/settings.json to your Dolphin.exe: Galaxy 2 is played there.');
  const start = writeGalaxy2({ root, ...level }), user = path.join(root, 'user');
  wiiProfile(user, owner, volume);
  return { pid: await open(dolphin, user, start, root), message: 'Dolphin is opening your level in Galaxy 2: it comes after the logos and the file screen, in about 20 seconds.' };
}

// Native Super Mario Sunshine PC port (sms.exe from sms-pc-port): 60/120 FPS, widescreen, HD, direct warp into stage.
async function playNative({ program, disc, root, scene, area, episode, data, frameRate = 60, volume = 100 }) {
  if (!program || !fs.existsSync(program)) throw new Error('Set sunshinePort in .local/settings.json to your sms.exe.');
  if (!disc || !fs.existsSync(disc)) throw new Error('Set sunshinePortDisc in .local/settings.json to your North American Super Mario Sunshine ISO (GMSE01).');
  const modDir = path.join(root, 'mod'), card = path.join(root, 'card');
  fs.rmSync(modDir, { recursive: true, force: true });
  const sceneFile = path.join(modDir, 'files', 'data', 'scene', `${scene}.szs`);
  fs.mkdirSync(path.dirname(sceneFile), { recursive: true });
  fs.mkdirSync(card, { recursive: true });
  fs.writeFileSync(sceneFile, data);
  const fps = [30, 60, 120].includes(Number(frameRate)) ? Number(frameRate) : 60;
  const vol = Math.max(0, Math.min(100, Math.round(Number(volume) || 0)));
  const env = {
    ...process.env,
    SMS_DISC_IMAGE: disc, SMS_MOD: modDir, SMS_WARP: `${area},${episode}`, SMS_WARP_DIRECT: '1', SMS_SAVE_DIR: card,
    SMS_SKIP_INTRO: '1', SMS_SKIP_MOVIES: '1', SMS_FRAME_RATE: String(fps), SMS_VOLUME: String(vol),
    SMS_WIDESCREEN: '16:9', SMS_WIDESCREEN_HUD: 'edges', SMS_GX_SCALE: '4', SMS_GX_BACKEND: 'opengl', SMS_STANDALONE: '0',
  };
  const portRoot = fs.existsSync(path.join(path.dirname(program), 'assets')) ? path.dirname(program) : path.resolve(path.dirname(program), '../..');
  const game = spawn(program, [], { cwd: portRoot, env, detached: true, stdio: 'ignore' });
  let failed = null;
  game.on('error', error => { failed = error; });
  game.unref();
  await wait(2500);
  if (failed) throw failed;
  if (game.exitCode !== null) throw new Error(`sms.exe closed at once (${game.exitCode}).`);
  return { pid: game.pid, message: `Super Mario Sunshine native PC port (${fps} FPS) is opening your level.` };
}

module.exports = { play, playNative, playGalaxy2, writeGalaxy2, wiiProfile, galaxy2Patch, exportRiivolution, write, startPatch, livesPatch, patchFile, sections, profile, GECKO_60FPS };
