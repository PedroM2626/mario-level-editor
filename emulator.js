'use strict';
// Starts the player's emulator on an edited cartridge, away from the page: closing the editor leaves the game open.
const fs = require('fs'), path = require('path');
const { spawn } = require('child_process');

async function start(program, args, { name, setting, cwd = path.dirname(program), env = process.env, wait = 1500 }) {
  if (!program || !fs.existsSync(program)) throw new Error(`Set ${setting} in .local/settings.json to your ${name}.`);
  const game = spawn(program, args, { cwd, env, detached: true, stdio: 'ignore' });
  let failed = null;
  game.on('error', error => { failed = error; });
  game.unref();
  await new Promise(done => setTimeout(done, wait));
  if (failed) throw failed;
  if (game.exitCode !== null) throw new Error(`${name} closed at once (${game.exitCode}).`);
  return game.pid;
}

// Mupen64Plus, with settings and saves of its own under `root`.
async function playN64({ program, root, rom, volume = 100, resolution = '960x720' }) {
  const config = path.join(root, 'config'), saves = path.join(root, 'save'), file = path.join(root, 'level.z64');
  for (const dir of [config, saves]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, rom);
  const res = /^\d{3,4}x\d{3,4}$/.test(String(resolution)) ? String(resolution) : '960x720';
  const vol = Math.max(0, Math.min(100, Math.round(Number(volume) || 0)));
  const pid = await start(program, ['--windowed', '--resolution', res, '--configdir', config, '--set', `Core[SaveSRAMPath]=${saves}`, '--set', `Audio-SDL[VOLUME_DEFAULT]=${vol}`, file], { name: 'mupen64plus-ui-console.exe', setting: 'mupen64plus' });
  return { pid, message: 'Mupen64Plus is opening your level. On the keyboard: arrows walk, Shift jumps, Ctrl hits, Z crouches, Enter pauses, I J K L turn the camera.' };
}

// melonDS or DeSmuME: the level's cartridge has a name of its own, so no game of yours is touched.
async function playDs({ program, root, rom, volume = 100, overclock = 300, renderer = 0, scale = 3, betterPolygons = false, screenFilter = false }) {
  const file = path.join(root, 'level-editor.nds'), melon = /melon/i.test(path.basename(String(program || '')));
  fs.mkdirSync(root, { recursive: true });
  try { fs.writeFileSync(file, rom); } catch (error) { throw new Error(error.code === 'EBUSY' || error.code === 'EPERM' ? `Close the ${melon ? 'melonDS' : 'DeSmuME'} that is playing a level first.` : error.message); }
  if (melon) {
    const r = [0, 1, 2].includes(Number(renderer)) ? Number(renderer) : 0;
    const sc = Math.max(1, Math.min(8, Math.round(Number(scale) || 3)));
    const toml = path.join(path.dirname(program), 'melonDS.toml');
    if (fs.existsSync(toml)) {
      let text = fs.readFileSync(toml, 'utf8');
      text = text.replace(/(\[JIT\][\s\S]*?\bEnable\s*=\s*)false/, '$1true');
      text = text.replace(/(\[Screen\][\s\S]*?\bUseGL\s*=\s*)(true|false)/, `$1${r > 0 ? 'true' : 'false'}`);
      text = text.replace(/(\[Screen\][\s\S]*?\bVSync\s*=\s*)(true|false)/, '$1false');
      text = text.replace(/(\[3D\][\s\S]*?\bRenderer\s*=\s*)\d+/, `$1${r}`);
      text = text.replace(/(\[3D\.GL\][\s\S]*?\bScaleFactor\s*=\s*)\d+/, `$1${sc}`);
      text = text.replace(/(\[3D\.GL\][\s\S]*?\bHiresCoordinates\s*=\s*)(true|false)/, '$1false');
      text = text.replace(/(\[3D\.GL\][\s\S]*?\bBetterPolygons\s*=\s*)(true|false)/, `$1${betterPolygons ? 'true' : 'false'}`);
      text = text.replace(/(\[3D\.Soft\][\s\S]*?\bThreaded\s*=\s*)false/, '$1true');
      text = text.replace(/(\bScreenFilter\s*=\s*)(true|false)/g, `$1${screenFilter ? 'true' : 'false'}`);
      if (Number.isFinite(Number(overclock))) {
        const oc = Math.max(100, Math.min(1000, Math.round(Number(overclock) / 10) * 10));
        text = text.replace(/(\[Emu\][\s\S]*?\bCPUOverclock\s*=\s*)\d+/, `$1${oc}`);
      }
      if (Number.isFinite(Number(volume))) {
        const vol = Math.max(0, Math.min(256, Math.round(Number(volume) * 256 / 100)));
        text = text.replace(/(\[Instance0\.Audio\][\s\S]*?\bVolume\s*=\s*)\d+/, `$1${vol}`);
      }
      // Enable ARM9 GDB stub (non-blocking) for Live Sync position tracking & teleport.
      text = text.replace(/(\[Instance0\.Gdb\][\s\S]*?\bEnabled\s*=\s*)false/, '$1true');
      text = text.replace(/(\[Instance0\.Gdb\.ARM9\][\s\S]*?\bBreakOnStartup\s*=\s*)true/, '$1false');
      text = text.replace(/(\[Instance0\.Gdb\.ARM9\][\s\S]*?\bPort\s*=\s*)\d+/, '$13333');
      fs.writeFileSync(toml, text);
    }
    const pid = await start(program, [file], { name: 'melonDS.exe', setting: 'melonds' });
    const modeName = r === 2 ? `OpenGL Compute ${sc}x` : r === 1 ? `OpenGL ${sc}x` : 'Software Threaded';
    return { pid, message: `melonDS is opening your level (JIT + ${modeName} + ARM9 overclock enabled). Set controls in Config → Input and hotkeys.` };
  }
  const ini = path.join(path.dirname(program), 'desmume.ini');
  if (fs.existsSync(ini) && Number.isFinite(Number(volume))) {
    const vol = Math.max(0, Math.min(100, Math.round(Number(volume))));
    let text = fs.readFileSync(ini, 'utf8');
    if (/^Volume\s*=/m.test(text)) { text = text.replace(/^Volume\s*=\s*\d+/m, `Volume=${vol}`); fs.writeFileSync(ini, text); }
  }
  const pid = await start(program, [file], { name: 'DeSmuME.exe', setting: 'desmume' });
  return { pid, message: 'DeSmuME is opening your level. It uses your own keys: Config, Control Config shows them.' };
}

// sm64coopdx (native 60+ FPS PC port) with an isolated savepath and dynamically generated level-editor.lua mod.
async function playCoop({ program, root, lua, volume = 100, resolution = '960x720' }) {
  const mods = path.join(root, 'mods');
  fs.mkdirSync(mods, { recursive: true });
  fs.writeFileSync(path.join(mods, 'level-editor.lua'), lua);
  const cfgFile = path.join(root, 'sm64config.txt');
  const vol = Math.max(0, Math.min(127, Math.round((Number(volume) || 0) * 127 / 100)));
  if (fs.existsSync(cfgFile)) {
    let text = fs.readFileSync(cfgFile, 'utf8');
    if (/^master_volume\s+/m.test(text)) text = text.replace(/^master_volume\s+\d+/m, `master_volume ${vol}`);
    else text += `\nmaster_volume ${vol}\n`;
    fs.writeFileSync(cfgFile, text);
  }
  const [w, h] = (/^(\d{3,4})x(\d{3,4})$/.exec(String(resolution)) || [, '960', '720']).slice(1);
  const args = ['--savepath', root, '--windowed', '--width', w, '--height', h, '--skip-intro', '--hide-loading-screen', '--skip-update-check', '--no-discord', '--server', '7777', '--playercount', '1', '--disable-mods', '--enable-mod', 'level-editor.lua'];
  const pid = await start(program, args, { name: 'sm64coopdx.exe', setting: 'sm64coopdx', wait: 2500 });
  return { pid, message: 'sm64coopdx (60+ FPS PC port) is opening your level.' };
}

module.exports = { start, playN64, playDs, playCoop };
