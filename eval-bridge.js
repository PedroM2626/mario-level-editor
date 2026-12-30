'use strict';
// Sim-to-real validation bridge between mario-level-editor and orbit-rl-lab.
// Enforces read-only telemetry during evaluation trials, maps Orbit's key vocabulary
// to virtual controller inputs, and computes Wilson 95% confidence intervals matching
// orbit-rl-lab/tools/dolphin_robustness.py.

// Luma input.inject button bits (from luma_input.h)
const GALAXY_BUTTONS = {
  a: 1 << 0, b: 1 << 1, '1': 1 << 2, '2': 1 << 3,
  plus: 1 << 4, minus: 1 << 5, home: 1 << 6,
  up: 1 << 7, down: 1 << 8, left: 1 << 9, right: 1 << 10,
  c: 1 << 11, z: 1 << 12,
  // Orbit key aliases
  space: 1 << 0,   // A: jump
  shift: 1 << 12,  // Z: crouch / ground pound
  q: 1 << 11,      // C: center camera
};

// SM64 N64 button bits (sm64coopdx m.controller.buttonDown)
const SM64_BUTTONS = {
  a: 0x8000, b: 0x4000, z: 0x2000, start: 0x1000,
  r: 0x0010, l: 0x0020,
  // Orbit key aliases
  space: 0x8000,   // A: jump
  shift: 0x2000,   // Z: crouch / ground pound
  e: 0x4000,       // B: punch / dive / action
  q: 0x4000,       // B: dive
};

// In a list of Orbit's keys these are directions, never the controller's buttons of the same name.
const DIRECTION_KEYS = new Set(['w', 'a', 's', 'd', 'up', 'down', 'left', 'right']);

const CHEAT_COMMANDS = new Set(['tp', 'lives', 'pace', 'sm64phys', 'dsphys', 'moveobj', 'number', 'luigi', 'stage']);

function parseGalaxyTelemetry(text) {
  const line = String(text || '').split(/\r?\n/).find(l => l.startsWith('T '));
  if (!line) return null;
  const p = line.trim().split(/\s+/);
  if (p.length < 33) return null;
  const num = i => Number(p[i]);
  const vals = p.slice(2).map(Number);
  if (!vals.every(Number.isFinite)) return null;
  return {
    game: 'galaxy',
    stage: p[1],
    scenario: num(2),
    frame: num(3),
    position: [num(4), num(5), num(6)],
    velocity: [num(7), num(8), num(9)],
    gravity: [num(10), num(11), num(12)],
    rotation: [num(13), num(14), num(15)],
    grounded: num(16) !== 0,
    health: null, // MR::getPlayerHealth is absent in smg_game.dll symbols; reported explicitly as null.
    lives: num(17),
    coins: num(18),
    dead: num(19) !== 0,
    complete: num(20) !== 0,
    camera: {
      pos: [num(21), num(22), num(23)],
      x: [num(24), num(25), num(26)],
      y: [num(27), num(28), num(29)],
      z: [num(30), num(31), num(32)],
    },
    readonly: true,
    transport: 'nebula-luma-fs',
  };
}

function parseSm64Telemetry(text) {
  const m = /^eval_state=(.+)$/m.exec(String(text || ''));
  const line = m ? m[1].trim() : String(text || '').split(/\r?\n/).find(l => l.startsWith('T '));
  if (!line) return null;
  const p = line.trim().split(/\s+/);
  if (p.length < 28) return null;
  const num = i => Number(p[i]);
  if (!p.slice(2).map(Number).every(Number.isFinite)) return null;
  return {
    game: 'sm64',
    stage: p[1],
    scenario: num(2),
    frame: num(3),
    position: [num(4), num(5), num(6)],
    velocity: [num(7), num(8), num(9)],
    gravity: [num(10), num(11), num(12)],
    rotation: [num(13), num(14), num(15)],
    grounded: num(16) !== 0,
    lives: num(17),
    coins: num(18),
    dead: num(19) !== 0,
    complete: num(20) !== 0,
    camera: {
      pos: [num(21), num(22), num(23)],
      dir: [num(24), num(25), num(26)],
    },
    health: num(27),
    readonly: true,
    transport: 'sm64coopdx-lua',
  };
}

function keysToController(action, game) {
  if (action && !Array.isArray(action) && typeof action === 'object') {
    const sx = Math.max(-1, Math.min(1, Number(action.stick?.[0] ?? action.stick_x ?? 0) || 0));
    const sy = Math.max(-1, Math.min(1, Number(action.stick?.[1] ?? action.stick_y ?? 0) || 0));
    const keys = Array.isArray(action.buttons) ? action.buttons : [];
    const table = game === 'sm64' ? SM64_BUTTONS : GALAXY_BUTTONS;
    let buttons = 0;
    for (const k of keys) buttons |= table[String(k).toLowerCase()] || 0;
    const shake = Boolean(action.shake || keys.some(k => String(k).toLowerCase() === 'e'));
    return { stickX: sx, stickY: sy, buttons, shake, frames: Math.max(1, Math.min(120, Math.round(Number(action.frames) || 6))) };
  }
  const keys = (Array.isArray(action) ? action : []).map(k => String(k).toLowerCase());
  let sx = (keys.includes('d') || keys.includes('right') ? 1 : 0) - (keys.includes('a') || keys.includes('left') ? 1 : 0);
  let sy = (keys.includes('w') || keys.includes('up') ? 1 : 0) - (keys.includes('s') || keys.includes('down') ? 1 : 0);
  const len = Math.hypot(sx, sy);
  if (len > 1) { sx /= len; sy /= len; }
  const table = game === 'sm64' ? SM64_BUTTONS : GALAXY_BUTTONS;
  let buttons = 0;
  for (const k of keys) if (!DIRECTION_KEYS.has(k)) buttons |= table[k] || 0;
  const shake = game === 'galaxy' && keys.includes('e');
  return { stickX: sx, stickY: sy, buttons, shake, frames: 6 };
}

function wilson(successes, count, z = 1.96) {
  if (!count || count <= 0) return [0, 0];
  const p = successes / count, z2 = z * z;
  const denom = 1 + z2 / count;
  const center = (p + z2 / (2 * count)) / denom;
  const half = (z * Math.sqrt((p * (1 - p) + z2 / (4 * count)) / count)) / denom;
  return [Math.max(0, Math.round((center - half) * 10000) / 10000), Math.min(1, Math.round((center + half) * 10000) / 10000)];
}

function createEvalBridge(live) {
  let evalActive = false;
  let activeGame = '';

  const capabilities = game => {
    if (game === 'galaxy') return { fullTelemetry: true, inputInject: true, reset: true, transport: 'nebula-luma-fs' };
    if (game === 'sm64') return { fullTelemetry: true, inputInject: true, reset: true, transport: 'sm64coopdx-lua' };
    if (game === 'sm64ds') return { fullTelemetry: false, inputInject: false, reset: false, transport: 'melonds-gdb-readonly' };
    if (game === 'sunshine') return { fullTelemetry: false, inputInject: false, reset: false, transport: 'sms-mem-readonly' };
    return { fullTelemetry: false, inputInject: false, reset: false, transport: 'none' };
  };

  function isCheatCommand(cmd) {
    const first = String(cmd || '').trim().split(/\s+/)[0].toLowerCase();
    return CHEAT_COMMANDS.has(first);
  }

  // Why the running game cannot take our input, or null when it can (or when that cannot be told from here).
  const refusal = game => game === 'galaxy' && live.galaxyInputAllowed?.() === false
    ? { ok: false, refused: true, active: evalActive, game, capabilities: { ...capabilities(game), inputInject: false }, note: 'This stage was started without Eval mode, so Nebula will not take virtual input. Tick "Eval" next to Play as, and press Play in game again.' }
    : null;

  async function setMode(active, game = '') {
    const refused = active ? refusal(game || activeGame || 'galaxy') : null;
    if (refused) return refused;
    evalActive = Boolean(active);
    activeGame = game || activeGame;
    if (!activeGame || activeGame === 'galaxy') {
      await live.sendEvalCommand('galaxy', `eval ${evalActive ? 1 : 0}`);
    }
    return { active: evalActive, game: activeGame, capabilities: capabilities(activeGame) };
  }

  async function getState(game = 'galaxy') {
    const g = game || 'galaxy';
    await live.watch?.(g); // the game is read while someone asks, with or without the editor's Live on
    const tele = live.getTelemetry?.(g);
    if (tele) return { ...tele, evalActive, capabilities: capabilities(g) };
    const pose = live.getState?.(g);
    if (!pose) return null;
    return {
      game: g,
      stage: pose.stage || g,
      scenario: null,
      frame: null,
      position: pose.position,
      velocity: null,
      gravity: null,
      rotation: pose.rotation || [0, 0, 0],
      grounded: null,
      health: null,
      lives: null,
      coins: null,
      dead: null,
      complete: null,
      camera: null,
      readonly: true,
      evalActive,
      transport: pose.transport || capabilities(g).transport,
      capabilities: capabilities(g),
    };
  }

  async function sendAction(game, action) {
    const g = game || 'galaxy';
    const ctrl = keysToController(action, g);
    if (g === 'galaxy') {
      const refused = refusal(g);
      if (refused) return { ...refused, controller: ctrl };
      if (!evalActive) {
        evalActive = true;
        activeGame = 'galaxy';
        await live.sendEvalCommand('galaxy', 'eval 1');
      }
      const cmd = `inp ${ctrl.stickX.toFixed(3)} ${ctrl.stickY.toFixed(3)} ${ctrl.buttons} ${ctrl.shake ? 1 : 0} ${ctrl.frames}`;
      const res = await live.sendEvalCommand('galaxy', cmd);
      return { ...res, controller: ctrl };
    }
    if (g === 'sm64') {
      const sx = Math.round(ctrl.stickX * 64);
      const sy = Math.round(ctrl.stickY * 64);
      const res = await live.sendEvalCommand('sm64', `evalinp ${sx} ${sy} ${ctrl.buttons}`);
      return { ...res, controller: ctrl };
    }
    return { ok: false, note: `Virtual input injection is not yet supported for ${g} (read-only telemetry only).` };
  }

  async function resetStage(game, { stage = '', scenario = 1 } = {}) {
    const g = game || 'galaxy';
    if (g === 'galaxy') {
      const target = stage || (await getState('galaxy'))?.stage || '';
      if (!target) return { ok: false, note: 'No active Galaxy stage to reset.' };
      return live.sendEvalCommand('galaxy', `reset ${target} ${Number(scenario) || 1}`);
    }
    if (g === 'sm64') return live.sendEvalCommand('sm64', 'evalreset');
    return { ok: false, note: `Programmatic reset is not yet supported for ${g}.` };
  }

  return {
    getState,
    sendAction,
    resetStage,
    setMode,
    isEvalActive: () => evalActive,
    isCheatCommand,
    capabilities,
  };
}

module.exports = { parseGalaxyTelemetry, parseSm64Telemetry, keysToController, wilson, createEvalBridge, GALAXY_BUTTONS, SM64_BUTTONS };
