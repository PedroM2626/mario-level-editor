'use strict';
// Prototype: real 60 Hz game logic for the Tango SM64 DS PC port (walk_window.exe v1.3.9), in the running game's memory only.
// The courses tick at 30 Hz because the game waits two vertical blanks per tick. One blank gives 60 ticks a second at double
// speed, so the helpers every actor calls once per tick take half a step instead: gravity and movement, ApproachLinear and
// ApproachAngle, countdown timers (every other tick) and animations. That is enough for Mario, the camera and the objects in
// SMOOTH. The others count and move by numbers of their own in many places, so they run every other tick with whole steps: exactly
// the speed they have at 30 Hz, and 30 positions a second. So does Mario outside of FAST_STATES (swimming, flying, a shell, hurt...).
// Every byte is checked before any is changed.
// The rule for whose turn it is also serves the paces of moving ground and enemies, at 30 Hz too (pace.logic60: false).
const { spawnSync } = require('child_process');

const EXE = 'walk_window.exe', BASE = 0x10000000;
const DIV = 0x11e8ff78, TICK = 0x11e1bd84, VEC_ADD = 0x1096a000;
const PACK_HOOK = 0x11e29bf8, COLLIDER = 0x109f3544, TRANSFORM = 0x109311e0; // dBgW_KcMbg: its table and Transform()
const LISTS = [[0x11e1f538, 0x28], [0x11e1d314, 0x20]]; // what can be hit (dCc_c) and shadows: the first one, and where `prev` is; `next` follows
const SHADOW_CLEAR = 0x8eac53; // where dScStage_c::Behavior empties the list of shadows
const GROUND = 0x174; // bytes of a dBgW_KcMbg from its matrix on
const PAGE = 8192;
const PLAYER = 191, STATES = 0x11ebf6f0, STATE_SIZE = 24, PRESSED = 0x11e1fe7e; // daPly_c::ST_WAIT, the first; buttons that went down this tick
// What Mario does with helpers that take half steps, measured against 30 Hz: standing, walking, turning, jumps, falling, landing, punches, crouching.
const FAST_STATES = [0x11ebf6f0, 0x11ebf870, 0x11ebf8a0, 0x11ebf8b8, 0x11ebf8d0, 0x11ebfb28, 0x11ebfbe8, 0x11ebfc18, 0x11ebfc30, 0x11ebfc60, 0x11ebfc78];
const u32 = v => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b; };
const hx = s => Buffer.from(s.replace(/ /g, ''), 'hex');
const cat = (...p) => Buffer.concat(p.map(x => typeof x === 'string' ? hx(x) : x));

// Objects that keep their speed with half steps: { id: [[rva, size, value], ...] }, the constants their own code adds each tick.
const SMOOTH = {
  [PLAYER]: [], // and its slopes, below
  178: [[0x881ed5, 4, 3072]], 179: [], 180: [[0x87de52, 4, 1024]], // stars
  288: [[0x87c32a, 4, 3072]], 289: [], 290: [], // coins
};
// Objects 10 to 359 make a course: below are scenes, above are minigames. The meter, the map and the entry screen count time by themselves.
const FIRST = 10, LAST = 359, CAMERA = 332, SCREEN = [334, 335, 346];

// [rva, divider]: where a scene sets its own rate. Courses switch the 60 Hz rules on; menus, minigames and the ending switch them off.
const COURSES = [0x1622a, 0x1630f, 0x1877f, 0x8ec216];
const SCENES = [...COURSES.map(a => [a, 2]), [0x7ce7b9, 2], [0x8f655e, 2], [0x890bdc, 3],
  ...[0x7cfc18, 0x7f2b28, 0x8017b4, 0x822042, 0x85fbc6, 0x8703cd, 0x89ad5d, 0x8a001d, 0x8ae16d, 0x8af70f, 0x8c93f4, 0x8c97b6,
    0x8ce797, 0x8d0e16, 0x8d6182, 0x8dd244, 0x8e585b, 0x8e9cc9].map(a => [a, 1])];

// Machine code with names for the places it jumps to: 'name:' marks one, ['opcode', 'name'] is a 32-bit jump or call to it (or to an address).
function assemble(start, lines) {
  const marks = {}, parts = [];
  let at = start;
  for (const l of lines) {
    if (typeof l === 'string' && l.endsWith(':')) { marks[l.slice(0, -1)] = at; continue; }
    const code = Array.isArray(l) ? cat(l[0], '00000000') : cat(l);
    parts.push({ code, to: Array.isArray(l) ? l[1] : null, end: at += code.length });
  }
  for (const { code, to, end } of parts) if (to !== null) code.writeInt32LE((typeof to === 'number' ? to : marks[to]) - end, code.length - 4);
  return Buffer.concat(parts.map(p => p.code));
}

const int = (size, v) => { const b = Buffer.alloc(size); b.writeIntLE(v, 0, size); return b; };

// What each object does per tick: how often it runs (256 = once), and whether it takes whole steps (0x8000).
function table({ kinds = [], ground = 1, enemy = 1, smooth = SMOOTH, logic60 = true } = {}) {
  const b = Buffer.alloc((LAST + 1) * 2);
  for (let id = 0; id <= LAST; id++) {
    const pace = kinds[id] === 1 ? ground : kinds[id] === 2 ? enemy : 1, half = !logic60 || id < FIRST || SCREEN.includes(id) || Boolean(smooth[id]);
    b.writeUInt16LE(Math.max(0, Math.min(0x7fff, Math.round(pace * (half ? 256 : 128)))) | (half ? 0 : 0x8000), id * 2);
  }
  return b;
}

// For how many ticks a shadow stays: until everything has had its turn again.
function shadowTicks(rates) {
  let ticks = 1;
  for (let id = FIRST; id <= LAST; id++) while (ticks < 8 && (rates.readUInt16LE(id * 2) & 0x7fff) * ticks % 256) ticks *= 2;
  return ticks;
}

// The code to place at `cave`, and the changes to the game that lead to it.
// The first byte says "half steps now"; the second, "this is a course", which is what turns everything on.
function build(cave, pace = {}) {
  const smooth = pace.smooth || SMOOTH, logic60 = pace.logic60 !== false;
  const parts = [], changes = [];
  let at = cave;
  const flag = u32(cave), missed = u32(cave + 4), slowly = u32(cave + 6); // buttons of a skipped tick; Mario takes whole steps now
  const put = code => { const a = at; const pad = Buffer.alloc((16 - code.length % 16) % 16, 0xcc); parts.push(code, pad); at += code.length + pad.length; return a; };
  const jump = (from, to, op = 0xe9) => cat(Buffer.from([op]), u32(to - (from + 5)));
  const when60 = code => cat('803d', u32(cave), '00 74', Buffer.from([code.length]), code); // skipped while the flag is 0
  put(Buffer.alloc(16));
  const paces = table(pace), rates = put(paces);

  const detour = (rva, old, code) => {
    const from = BASE + rva, was = hx(old), start = at;
    put(cat(code, jump(start + code.length, from + was.length)));
    changes.push({ at: from, was, now: cat(jump(from, start), Buffer.alloc(was.length - 5, 0x90)) });
  };
  if (logic60) halfSteps();

  // executePack: one object's turn. Runs it floor(tick * rate) - floor((tick - 1) * rate) times.
  const copy = regs => [cat(regs, 'b9', u32(GROUND / 4), 'f3a5 5e5f')]; // regs: saves edi and esi, then sets them to where to and where from
  const pack = BASE + 0x893235, opens = cat('57 8bf9 85c0');
  const states = Buffer.alloc((0x11ebfe28 - STATES) / STATE_SIZE + 1);
  for (const st of FAST_STATES) states[(st - STATES) / STATE_SIZE] = 1;
  const fast = put(states), je = '0f84', jne = '0f85', ja = '0f87', jle = '0f8e', jmp = 'e9', call = 'e8';
  changes.push({ at: pack, was: opens, now: jump(pack, put(assemble(at, [
    cat('803d', u32(cave + 1), '00'), [je, 'as it was'], // not a course
    '0fb7510c', cat('81fa', u32(LAST)), [ja, 'as it was'],
    ...logic60 ? [cat('81fa', u32(PLAYER)), [je, 'player'], cat('81fa', u32(CAMERA)), [je, 'camera']] : [],
    cat('0fb71455', u32(rates)),
    cat('81fa', u32(256)), [jne, 'turn'],
    'as it was:', cat('a1', u32(PACK_HOOK), opens), [jmp, pack + 5],

    'turn:', '535657 8bf1 8bda 81e3ff7f0000', // esi: the object; edx: its rate; edi: how many times now
    cat('a1', u32(TICK), '8bf8 0faffb c1ef08 48 0fafc3 c1e808 2bf8'),
    cat('0fb605', flag, '50 f7c200800000'), [je, 'ready'], cat('c605', flag, '00'),
    'ready:', '85ff', [jle, 'skipped'],
    '4f', [jne, 'many'], '8bce', [call, 'as it was'], [jmp, 'done'],

    // More than once: between two turns the object leaves the lists it has joined, for joining twice makes them endless.
    // On the stack: the first of each list, the ground at the tick's beginning, and the ground after the turns before the last.
    'many:', cat('81ec', u32(8 + 2 * GROUND)), ...LISTS.map(([list], i) => cat('a1', u32(list), '894424', Buffer.from([i * 4]))),
    '33db', cat('81be24010000', u32(COLLIDER)), [jne, 'again'], '8d9e78010000', ...copy('57568bf3 8d7c2410'),
    'again:', '8bce', [call, 'as it was'], '807e0e02', [je, 'enough'], '807e0f00', [jne, 'enough'], // it is going away
    ...LISTS.flatMap(([list, prev], i) => {
      const p = Buffer.from([prev]), n = Buffer.from([prev + 4]);
      return [cat('a1', u32(list)), `leave${i}:`, cat('3b4424', Buffer.from([i * 4])), [je, `left${i}`], '85c0', [je, `left${i}`],
        cat('8b48', n, 'c740', p, '00000000 c740', n, '00000000 8bc1'), [jmp, `leave${i}`],
        `left${i}:`, cat('a3', u32(list), '85c0'), [je, `next${i}`], cat('c740', p, '00000000'), `next${i}:`];
    }),
    '4f', [jne, 'again'], '85db', [je, 'last'],
    // The ground's last turn starts from where the tick began, so that it carries who stands on it the whole way.
    ...copy(cat('57568bf3 8dbc24', u32(16 + GROUND))), ...copy('5756 8d742410 8bfb'), 'c7839000000000000080',
    '8bce', [call, 'as it was'], '81bb9000000000000080', [jne, 'enough'], ...copy(cat('5756 8db424', u32(16 + GROUND), '8bfb')), [jmp, 'enough'],
    'last:', '8bce', [call, 'as it was'],
    'enough:', cat('81c4', u32(8 + 2 * GROUND), 'b801000000'), [jmp, 'done'],

    // A floor that did not move this tick: say so, or it would carry who stands on it twice.
    'skipped:', cat('81be24010000', u32(COLLIDER)), [jne, 'no floor'],
    '8d8e24010000 0fbf8114010000 50 8d4154 50', [call, TRANSFORM],
    'no floor:', 'b801000000',
    'done:', cat('5a 8815', flag, '5f5e5b c3'),

    ...logic60 ? [
    // Whole steps too in the states not in FAST_STATES, on currents and moving floors, in quicksand and in poison.
    'player:', cat('c605', slowly, '01 8b8170030000 2d', u32(STATES), '3d', u32((states.length - 1) * STATE_SIZE)), [ja, 'whole'],
    cat('33d2 5351 bb', u32(STATE_SIZE), 'f7f3 595b 80b8', u32(fast), '00'), [je, 'whole'],
    '81b970060000ff000000', [jne, 'whole'], '83b98c06000000', [jne, 'whole'], '81b95006000000000080', [jne, 'whole'],
    cat('c605', slowly, '00 66c705', missed, '0000'), [jmp, 'as it was'],
    // The camera follows Mario, and has steps of its own where he does: aiming, looking around, talking.
    'camera:', cat('803d', slowly, '00'), [je, 'as it was'],
    // A button that goes down on a skipped tick counts on the next.
    'whole:', cat('ba80800000 f605', u32(TICK), '01'), [je, 'now'],
    cat('66a1', u32(PRESSED), '66a3', missed), [jmp, 'turn'],
    'now:', cat('66a1', u32(PRESSED), '50 660b05', missed, '66a3', u32(PRESSED)), [call, 'turn'],
    cat('59 66210d', u32(PRESSED), 'c3')] : [],
  ]))) });

  // Shadows are drawn from a list that every object joins on its turn and the course empties each tick. It now stays until those
  // that had no turn come round again, so whoever joins leaves its old place first.
  const ticks = shadowTicks(paces), [shadows] = LISTS[1], CLEAR = 0x108e1fd0;
  if (ticks > 1) {
    const clear = BASE + SHADOW_CLEAR, join = BASE + 0x8e242a, first = cat('a1', u32(shadows));
    changes.push({ at: clear, was: jump(clear, CLEAR, 0xe8), now: jump(clear, put(assemble(at, [
      cat('803d', u32(cave + 1), '00'), ['0f84', CLEAR], cat('f605', u32(TICK), Buffer.from([ticks - 1])), ['0f84', CLEAR],
      cat('c605', u32(0x11e1d304), '00 c3'), // drawn already: others may join
    ])), 0xe8) });
    changes.push({ at: join, was: first, now: jump(join, put(assemble(at, [
      '83792000', [jne, 'joined'], cat('390d', u32(shadows)), [jne, 'join'],
      'joined:', '52 8b4120 8b5124 85c0', [je, 'was first'], '895024', [jmp, 'after'],
      'was first:', cat('8915', u32(shadows)),
      'after:', '85d2', [je, 'was last'], '894220',
      'was last:', 'c7412000000000 5a',
      'join:', first, [jmp, join + 5],
    ]))) });
  }
  if (!logic60) return { code: Buffer.concat(parts), changes };

  // KuppaScript::Process: cutscenes count in ticks, so every other one, with whole steps
  const scene = BASE + 0x900ce0, opening = hx('558bec 83ec18');
  changes.push({ at: scene, was: opening, now: cat(jump(scene, put(assemble(at, [
    cat('803d', u32(cave + 1), '00'), ['0f84', 'as it was'],
    cat('f605', u32(TICK), '01'), ['0f84', 'now'], 'c3',
    'now:', cat('0fb605', flag, '50 c605', flag, '00'), ['e8', 'as it was'], cat('58 a2', flag, 'c3'),
    'as it was:', opening, ['e9', scene + 6],
  ]))), '90') });
  // dPa_c::Update, once per tick for all particles: every other tick
  detour(0x935e20, '568bf1 8d4e08', cat('803d', u32(cave + 1), '00 740a f605', u32(TICK), '01 7401 c3 568bf1 8d4e08'));

  for (const [rva, size, v] of Object.values(smooth).flat()) changes.push({ at: BASE + rva, was: int(size, v), now: int(size, v > 0 ? v >> 1 : -(-v >> 1)) });
  for (const [rva, div] of SCENES) {
    const course = COURSES.includes(rva), from = BASE + rva;
    const a = put(cat('66c705', u32(cave), Buffer.alloc(2, course ? 1 : 0), 'c705', u32(DIV), u32(course ? 1 : div), 'c3'));
    changes.push({ at: from, was: cat('c705', u32(DIV), u32(div)), now: cat(jump(from, a, 0xe8), Buffer.alloc(5, 0x90)) });
  }
  return { code: Buffer.concat(parts), changes };

  function halfSteps() {
    // half a step, rounded up so that a step of 1 still arrives: sar r,1; adc r,0
    const halfUp = r => Buffer.from([0xd1, 0xf8 | r, 0x83, 0xd0 | r, 0]);
    const same = (rva, old, half) => detour(rva, old, cat(old, when60(hx(half))));
    same(0x933d0d, '8b869c000000', 'd1f8'); // dActor_c::UpdatePos: gravity
    same(0x933e66, '8b819c000000', 'd1f8'); // dActor_c::UpdatePosWithHorzSpeedAndAng: gravity
    same(0x8e1f64, '8b560c8b7e08', 'd1fa'); // dExtFrameCtrl_c::Advance
    same(0x8e2be3, '8b510c8b4104', 'd1fa'); // dExtFrameCtrl_c::WillHitFrame
    detour(0x934793, '8b4510568b750c', cat('8b4510', when60(halfUp(0)), '568b750c')); // ApproachLinear(int)
    detour(0x9347e3, '8b45105356', cat('0fbf4510', when60(halfUp(0)), '5356')); // ApproachLinear(short)
    detour(0x9346c3, '8b4d108b550c', cat('8b4d10', when60(halfUp(1)), '8b550c')); // ApproachLinear2(byte)
    detour(0x934714, '8b55105356', cat('0fbf5510', when60(halfUp(2)), '5356')); // ApproachLinear2(short)
    // ApproachAngle: twice the divisor (unless it is 1), half the largest and smallest step
    detour(0x9348c5, '8b7508578b7d0c', cat(when60(hx('837d1001 7403 d16510 d17d14 d17d18')), '8b7508578b7d0c'));
    same(0x90762d, '8bbe98000000', 'd1f9'); // daPly_c::ApplySlopeAccel: what the slope adds
    same(0x9249f8, 'b800200000', 'd1f8'); // daPly_c::UpdateAirMovement: slowing down at the top speed
    detour(0x822651, '8b4d142bc6', cat(when60(hx('d17d10')), '8b4d142bc6')); // the approach by a fraction of the distance (camera)
    // The camera: turning with the shoulder buttons, and shaking
    for (const [rva, v] of [[0x8fe1d0, -0x400], [0x8fe1e3, 0x400]]) detour(rva, cat('05', u32(v)).toString('hex'), cat('05', u32(v / 2), '803d', flag, '00 7505 05', u32(v / 2)));
    same(0x8f929b, 'b800300000', 'd1f8');
    const everyOther = cat('f605', u32(TICK), '01 7402 5dc3'); // odd tick: return the timer as it is
    detour(0x96c4b3, '8b4d080fb701', cat('8b4d080fb701', when60(everyOther))); // DecIfAbove0_Short
    detour(0x96c513, '8b4d088a01', cat('8b4d088a01', when60(everyOther))); // DecIfAbove0_Byte

    // position += speed / 2. With gravity, + gravity / 8 as well: two half ticks then land exactly where one whole tick did.
    const mover = (rva, target, gravity) => {
      let b = cat(...[[0xa4, 0x5c], [0xac, 0x64], [0xa8, 0x60]].map(([v, p]) => cat('8b86', u32(v), 'd1f8 0146', Buffer.from([p]))));
      if (gravity) b = cat(b, '8b86a8000000 3b86a0000000 740c 8b869c000000 c1f803 014660'); // not at falling speed's limit
      const head = when60(cat(b, 'c3')), start = at;
      put(cat(head, jump(start + head.length, VEC_ADD)));
      const from = BASE + rva;
      changes.push({ at: from, was: jump(from, target, 0xe8), now: jump(from, start, 0xe8) });
    };
    mover(0x933dc4, VEC_ADD, true); // UpdatePos
    mover(0x933f33, VEC_ADD, false); // UpdatePosWithOnlySpeed
  }
}

function run(liveMem, cmds) {
  const r = spawnSync(liveMem, [], { input: `${[...cmds, 'quit'].join('\n')}\n`, encoding: 'utf8', timeout: 5000, windowsHide: true });
  return (r.stdout || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
}
const hex = n => n.toString(16);

// Turns the running port to 60 Hz logic; with logic60: false it only sets the paces. Returns { on: true } or { on: false, why }; a refusal leaves the game as it was.
// `game` is the process for live_mem: its name, or name@pid.
function enable(liveMem, pace = {}, game = EXE) {
  const probe = build(0x20000000, pace).changes; // where and what to check does not depend on the cave's address
  const first = run(liveMem, [`alloc ${game} ${PAGE}`, ...probe.map(c => `match ${game} ${hex(c.at)} ${c.was.toString('hex')}`)]);
  const got = /^OK ([0-9a-f]+) ([0-9a-f]+)$/i.exec(first[0] || '');
  if (!got) return { on: false, why: /ERR (cmd|not_running)/.test(first[0]) ? 'rebuild .local/live_mem.exe from native/live_mem.c' : first[0] || 'live_mem.exe gave no answer' };
  if (parseInt(got[2], 16) !== BASE) return { on: false, why: 'the port is loaded at another address' };
  if (first.length !== probe.length + 1 || first.slice(1).some(l => l !== 'OK')) return { on: false, why: 'this is not version 1.3.9 of the port, or its memory was already changed' };

  const cave = parseInt(got[1], 16), { code, changes } = build(cave, pace);
  if (code.length > PAGE) throw new Error('The 60 Hz code does not fit its page.');
  const cmds = [];
  for (let i = 0; i < code.length; i += 200) cmds.push(`poke ${game} ${hex(cave + i)} ${code.subarray(i, i + 200).toString('hex')}`);
  cmds.push(`freeze ${game} 1`, ...changes.map(c => `poke ${game} ${hex(c.at)} ${c.now.toString('hex')}`));
  // A course that is already open has set its rate before the change above.
  if (pace.logic60 === false) cmds.push(`poke ${game} ${hex(cave)} 0001`);
  else cmds.push(`poke ${game} ${hex(cave)} 0101`, `poke ${game} ${hex(DIV)} 01000000`);
  cmds.push(`freeze ${game} 0`);
  const done = run(liveMem, cmds);
  return done.length === cmds.length && done.every(l => l === 'OK') ? { on: true } : { on: false, why: 'the change was interrupted; close the game and play again' };
}

module.exports = { build, enable, table, SMOOTH, FAST_STATES };
