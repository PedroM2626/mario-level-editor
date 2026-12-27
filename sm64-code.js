'use strict';
// Super Mario 64 (American cartridge): the numbers of the player and the pace of the course's things, written in the program.
// A number the program keeps in a line of its own (LUI, the upper half of a float) is changed there. The pace of moving
// ground and of enemies is not a number of the game's: a small routine updates each of them more than once a frame.
const RAM = 0x80245000;  // the main program: its place in memory less its place in the cartridge
// name: [what the page calls it, its value, the lines that hold it]
const NUMBERS = {
  jump: ['Jump', 42, [0x80252734]], doubleJump: ['Double jump', 52, [0x80252610]], tripleJump: ['Triple jump', 69, [0x80252678]], flyingJump: ['Triple jump with the wing cap', 82, [0x802526a8]],
  backflip: ['Backflip', 62, [0x80252660]], sideFlip: ['Side flip', 62, [0x802527b4]], wallKick: ['Wall kick', 62, [0x80252764]], longJump: ['Long jump', 30, [0x802528ac]], steepJump: ['Jump from a steep slope', 42, [0x802527f8]],
  shellJump: ['Jump on a shell', 42, [0x8025270c]], waterJump: ['Jump out of water', 42, [0x802526cc]],
  gravity: ['Gravity in the air', 4, [0x8025699c]], longJumpGravity: ['Gravity in a long jump', 2, [0x8025670c]], wingGravity: ['Gravity when gliding with the wing cap', 2, [0x80256914]],
  runSpeed: ['Running speed', 32, [0x80265280]],
};
const RATES = { groundPace: ['Moving ground: times as fast', 9], enemyPace: ['Enemies and creatures: times as fast', 4, 5, 2] };
const GROUPS = { jump: ['jump', 'doubleJump', 'tripleJump', 'flyingJump', 'backflip', 'sideFlip', 'wallKick', 'longJump', 'steepJump', 'shellJump', 'waterJump'], gravity: ['gravity', 'longJumpGravity', 'wingGravity'], run: ['runSpeed'], platform: ['groundPace'], enemy: ['enemyPace'] };
const AT = { current: 0x80361160, update: 0x80385c00, updated: 0x8029cb78, carry: 0x802c8ec0, carried: 0x8029d748, lay: 0x803839cc, laid: 0x8036116c, stick: 0x802539ac, topSpeed: [0x802653cc, 0x802653e8], spare: 0x802d7e88, spareEnd: 0x802d82d4 };

const half = value => { const b = Buffer.alloc(4); b.writeFloatBE(value); return b.readUInt16BE(0) + (b[2] >> 7); };  // the nearest float with nothing in its lower half
const fields = () => [...Object.entries(NUMBERS).map(([name, [label, value]]) => ({ name, label, whole: false, values: [value], min: 0.25, max: 400 })), ...Object.entries(RATES).map(([name, [label]]) => ({ name, label, whole: false, values: [1], min: 0, max: 8 }))];

// A few instructions of the machine, by name.
const R = { zero: 0, at: 1, v0: 2, t0: 8, t1: 9, t2: 10, t3: 11, t4: 12, t5: 13, s0: 16, s1: 17, s2: 18, sp: 29, ra: 31 };
const I = (op, rs, rt, imm) => ((op << 26 | R[rs] << 21 | R[rt] << 16 | imm & 0xffff) >>> 0), S = (fn, rs, rt, rd, sa = 0) => ((R[rs] << 21 | R[rt] << 16 | R[rd] << 11 | sa << 6 | fn) >>> 0);
const op = { lui: (t, v) => I(15, 'zero', t, v), addiu: (t, s, v) => I(9, s, t, v), andi: (t, s, v) => I(12, s, t, v), lw: (t, o, s) => I(35, s, t, o), sw: (t, o, s) => I(43, s, t, o), lbu: (t, o, s) => I(36, s, t, o), lh: (t, o, s) => I(33, s, t, o), lhu: (t, o, s) => I(37, s, t, o),
  jal: a => ((3 << 26 | (a & 0xfffffff) >>> 2) >>> 0), jr: s => S(8, s, 'zero', 'zero'), addu: (d, s, t) => S(0x21, s, t, d), subu: (d, s, t) => S(0x23, s, t, d), sll: (d, t, n) => S(0, 'zero', t, d, n), srl: (d, t, n) => S(2, 'zero', t, d, n), multu: (s, t) => S(0x19, s, t, 'zero'), mflo: d => S(0x12, 'zero', 'zero', d),
  beq: (s, t) => I(4, s, t, 0), bne: (s, t) => I(5, s, t, 0), blez: s => I(6, s, 'zero', 0), nop: () => 0 };
// Lines of [name, ...] or 'label:'; a branch's last word is a label.
function assemble(lines, from) {
  const labels = {}, code = [];
  for (const line of lines) if (typeof line === 'string') labels[line] = code.length; else code.push(line);
  return code.map(([name, ...args], i) => /^b/.test(name) ? (op[name](...args.slice(0, -1)) | labels[args.at(-1)] - i - 1 & 0xffff) >>> 0 : name === 'call' ? op.jal(from + labels[args[0]] * 4) : op[name](...args));
}
const high = a => a + 0x8000 >>> 16, low = a => a & 0xffff;

// The two routines and their table: how often to update a list's objects this frame, in 1/256.
function pace(rates) {
  const table = AT.spare, frame = table + 32, begin = frame + 4, lists = Array(16).fill(256);
  for (const [name, value] of Object.entries(rates)) for (const list of RATES[name].slice(1)) lists[list] = Math.round(value * 256);
  // t1: the list's number twice over -> s1: how many times, from the frames there have been
  const count = [['lui', 't0', high(table)], ['addu', 't0', 't0', 't1'], ['lhu', 't2', low(table), 't0'], ['lui', 't0', high(frame)], ['lw', 't3', low(frame), 't0'], ['andi', 't3', 't3', 0xffff],
    ['multu', 't3', 't2'], ['mflo', 't4'], ['nop'], ['nop'], ['addu', 't5', 't4', 't2'], ['srl', 't4', 't4', 8], ['srl', 't5', 't5', 8], ['subu', 's1', 't5', 't4']];
  const lines = [
    'update', ['addiu', 'sp', 'sp', -0x28], ['sw', 'ra', 0x24, 'sp'], ['sw', 's0', 0x20, 'sp'], ['sw', 's1', 0x1c, 'sp'], ['sw', 's2', 0x18, 'sp'],
    ['lui', 't0', high(AT.current)], ['lw', 's0', low(AT.current), 't0'], ['lw', 't1', 0x20c, 's0'], ['nop'], ['lbu', 't1', 1, 't1'], ['nop'], ['andi', 't1', 't1', 15], ['sll', 't1', 't1', 1], ...count,
    ['blez', 's1', 'still'], ['nop'],
    'again', ['addiu', 't0', 'zero', 1], ['beq', 's1', 't0', 'last'], ['nop'],
    // not the last time: its ground is not laid now, or Mario would meet it in several places at once
    ['lw', 's2', 0x194, 's0'], ['jal', AT.update], ['sw', 'zero', 0x194, 's0'], ['lw', 't0', 0x194, 's0'], ['nop'], ['bne', 't0', 'zero', 'kept'], ['nop'], ['sw', 's2', 0x194, 's0'],
    'kept', ['lui', 't0', high(AT.current)], ['sw', 's0', low(AT.current), 't0'], ['lh', 't1', 0x74, 's0'], ['nop'], ['beq', 't1', 'zero', 'done'], ['nop'], ['beq', 'zero', 'zero', 'again'], ['addiu', 's1', 's1', -1],
    // an empty word of the object keeps whether it laid ground, for the frames in which it is not updated
    'last', ['lui', 't0', high(AT.laid)], ['lw', 's2', low(AT.laid), 't0'], ['jal', AT.update], ['nop'], ['lui', 't0', high(AT.laid)], ['lw', 't0', low(AT.laid), 't0'], ['nop'], ['subu', 't0', 't0', 's2'], ['beq', 'zero', 'zero', 'done'], ['sw', 't0', 0x210, 's0'],
    'still', ['lw', 't0', 0x210, 's0'], ['lw', 't1', 0x218, 's0'], ['beq', 't0', 'zero', 'done'], ['nop'], ['beq', 't1', 'zero', 'done'], ['nop'], ['jal', AT.lay], ['nop'],
    'done', ['lw', 'ra', 0x24, 'sp'], ['lw', 's0', 0x20, 'sp'], ['lw', 's1', 0x1c, 'sp'], ['lw', 's2', 0x18, 'sp'], ['jr', 'ra'], ['addiu', 'sp', 'sp', 0x28],
    // the ground carries Mario as often as it moved, and the frame is counted
    'carry', ['addiu', 'sp', 'sp', -0x20], ['sw', 'ra', 0x1c, 'sp'], ['sw', 's1', 0x18, 'sp'], ['addiu', 't1', 'zero', 18], ...count,
    'more', ['blez', 's1', 'counted'], ['nop'], ['jal', AT.carry], ['nop'], ['beq', 'zero', 'zero', 'more'], ['addiu', 's1', 's1', -1],
    'counted', ['lui', 't0', high(frame)], ['lw', 't1', low(frame), 't0'], ['nop'], ['addiu', 't1', 't1', 1], ['sw', 't1', low(frame), 't0'], ['lw', 'ra', 0x1c, 'sp'], ['lw', 's1', 0x18, 'sp'], ['jr', 'ra'], ['addiu', 'sp', 'sp', 0x20],
  ];
  const code = assemble(lines, begin), carry = begin + 4 * lines.slice(0, lines.indexOf('carry')).filter(l => typeof l !== 'string').length;
  const words = [...Array.from({ length: 8 }, (_, i) => (lists[i * 2] << 16 | lists[i * 2 + 1]) >>> 0), 0, ...code];
  if (AT.spare + words.length * 4 > AT.spareEnd) throw new Error('The routine does not fit.');
  return [...words.map((v, i) => [AT.spare + i * 4, v]), [AT.updated, op.jal(begin)], [AT.carried, op.jal(carry)]];
}

// The program's lines that change: [address in memory, word].
function patches(rom, physics) {
  const known = new Map(fields().map(f => [f.name, f])), rates = {}, out = [], line = a => rom.readUInt32BE(a - RAM);
  const put = (address, was, value) => { const now = line(address); if (now >>> 26 !== 15 || (now & 0xffff) !== half(was)) throw new Error('This cartridge\'s program is not as expected.'); out.push([address, (now & 0xffff0000 | half(value)) >>> 0]); };
  for (const [name, values] of Object.entries(physics || {})) for (const [index, value] of Object.entries(values)) {
    const field = known.get(name);
    if (!field || index !== '0' || !Number.isFinite(value) || value < field.min || value > field.max) throw new Error(`${field?.label || name} cannot be ${value}.`);
    if (value === field.values[0]) continue;
    if (RATES[name]) { rates[name] = value; continue; }
    for (const address of NUMBERS[name][2]) put(address, field.values[0], value);
    if (name === 'runSpeed') { put(AT.stick, 2, 2 * 32 / value); for (const address of AT.topSpeed) put(address, 48, 48 * value / 32); }  // the stick asks for more, and the game's own limit goes with it
  }
  if (Object.keys(rates).length) out.push(...pace(rates));
  return out.map(([address, word]) => [address - RAM, word]);
}
module.exports = { fields, patches, GROUPS };
