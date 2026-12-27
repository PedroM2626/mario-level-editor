'use strict';
// Super Mario 64 DS (American cartridge, revision 1): the numbers of the players and the pace of the stage's things.
// Speeds are the game's own, 4096 to a unit. Moving ground, enemies and gravity have no number of theirs: a small routine
// in an empty part of the program updates each thing more or less often than once a frame.
const AT = { combo: 0x2101e3c, strength: 0x20f6a0c, legs: 0x20f6a3c, execute: 0x2041fd8, fall: 0x2010bb0, transform: 0x2038cb4, collider: 0x2092a64, hits: 0x2096528, empty: 0x2004b80, table: 0x2004e40, emptyEnd: 0x2005000 };
const PLAYER = 0xbf, KINDS = 328, NAMES = ['Mario', 'Luigi', 'Wario', 'Yoshi'], LEGS = [0xe66, 0xccc, 0xc00, 0xccc], STRENGTH = [0x1000, 0x1000, 0xd1e, 0xe66], RUN = 40;
const at = (label, value, address, form) => ({ label, value, address, form });
// form: 'word', 'half' (a factor, times what it is a factor of), or 'line' (the number inside an instruction)
const NUMBERS = {
  jump: at('Jump', 42, AT.combo, 'word'), doubleJump: at('Double jump', 52, AT.combo + 4, 'word'), tripleJump: at('Triple jump', 69, AT.combo + 8, 'word'),
  backflip: at('Backflip', 62, 0x20d9b94, 'line'), luigiBackflip: at("Luigi's backflip", 76, 0x20d9ba4, 'line'), sideFlip: at('Side flip', 62, 0x20d9cf0, 'line'), wallKick: at('Wall kick', 62, 0x20d9aa4, 'line'), longJump: at('Long jump', 30, 0x20d9568, 'line'),
  slopeJump: at('Jump from a steep slope', 42, 0x20d8eb8, 'line'), waterJump: at('Jump out of water', 42, 0x20d98c0, 'line'),
};
NAMES.forEach((who, i) => {
  NUMBERS[`run${who}`] = { ...at(`Running speed: ${who}`, Math.round(LEGS[i] * RUN / 409.6) / 10, AT.legs + i * 2, 'half'), was: LEGS[i], times: RUN };
  NUMBERS[`strength${who}`] = { ...at(`Strength of the jumps: ${who}`, Math.round(STRENGTH[i] / 40.96) / 100, AT.strength + i * 2, 'half'), was: STRENGTH[i], times: 1 };
});
const RATES = { gravity: 'Gravity: times as strong', groundPace: 'Moving ground: times as fast', enemyPace: 'Enemies: times as fast' };
const GROUPS = { jump: ['jump', 'doubleJump', 'tripleJump', 'backflip', 'luigiBackflip', 'sideFlip', 'wallKick', 'longJump', 'slopeJump', 'waterJump'], gravity: ['gravity'], run: NAMES.map(n => `run${n}`), platform: ['groundPace'], enemy: ['enemyPace'] };
const fields = () => [...Object.entries(NUMBERS).map(([name, f]) => ({ name, label: f.label, whole: false, values: [f.value], min: f.form === 'half' && f.times === 1 ? 0.1 : 0.25, max: f.form === 'half' ? f.times * 8 : 400 })), ...Object.entries(RATES).map(([name, label]) => ({ name, label, whole: false, values: [1], min: name === 'gravity' ? 0.1 : 0, max: name === 'gravity' ? 5 : 8 }))];

// The number of an instruction: eight bits, turned by an even count.
function eight(value) {
  let v = Math.round(value), turn = 0;
  while (v > 255 && (v >= 1024 || v % 4)) { const low = v % 4; v = Math.floor(v / 4) + (low >= 2 ? 1 : 0); turn++; }
  while (v > 255) { v = Math.round(v / 4); turn++; }
  return (turn ? 16 - turn << 8 : 0) | v;
}
const decodeImm = word => { const imm = word & 0xff, rot = ((word >>> 8) & 0xf) * 2; return ((imm >>> rot) | (imm << (32 - rot))) >>> 0; };
const branch = (from, to, link) => ((link ? 0x0b000000 : 0x0a000000) | (to - from - 8 >> 2 & 0xffffff)) >>> 0;

// Lines: a word, 'label:', ['b'|'bl'|'beq'|..., where], or ['load', register, what] for a number kept after the code.
function assemble(lines, base) {
  const labels = {}, code = [], pool = [], CONDITION = { eq: 0, ne: 1, hs: 2 };
  for (const line of lines) if (typeof line === 'string') labels[line.slice(0, -1)] = base + code.length * 4; else code.push(line);
  const end = base + code.length * 4;
  const words = code.map((line, i) => {
    if (typeof line === 'number') return line >>> 0;
    const here = base + i * 4, [name, a, b] = line;
    if (name.startsWith('load')) { let k = pool.indexOf(b); if (k < 0) k = pool.push(b) - 1; return ((CONDITION[name.slice(4)] ?? 14) * 0x10000000 + (0x059f0000 | a << 12 | end + k * 4 - here - 8)) >>> 0; }
    const link = name.startsWith('bl'), condition = CONDITION[name.slice(link ? 2 : 1)] ?? 14;
    return (condition * 0x10000000 + branch(here, labels[a] ?? a, link)) >>> 0;
  });
  return { words: [...words, ...pool.map(v => v >>> 0)], labels };
}

// kinds: for each of the game's objects 1 (moving ground), 2 (an enemy) or 0. fps60: ROM patched for 60 FPS (halved gravity per frame).
function pace({ groundPace = 1, enemyPace = 1, gravity = 1 }, kinds, fps60 = false) {
  const data = AT.table, start = AT.empty;
  const lines = [
    'pace:', 0xe92d41f0, 0xe1a04000, 0xe1d410bc, ['load', 2, data], 0xe5923000, 0xe35100bf, 0x02833001, 0x05823000,  // the player counts the frames
    0xe3510f52, ['bhs', 'plain'], 0xe282500c, 0xe7d55001, 0xe3550000, ['beq', 'plain'],                               // which kind it is
    0xe7925105, 0xe1a03803, 0xe1a03823, 0xe0060593, 0xe0865005, 0xe1a05425, 0xe0455426, 0xe3550001, ['beq', 'plain'],  // r5: how many times
    0xe5941124, ['load', 2, AT.collider], 0xe1510002, 0x02848f49, 0x05981020, 0x13a01000, 0xe3510000, 0x03a08000,    // r8: its ground, if it has one that moves
    0xe3550000, ['bne', 'many'], 0xe3580000, ['beq', 'out'],
    0xe1a00008, 0xe2881054, 0xe2882c01, 0xe1d221f4, ['bl', AT.transform], ['b', 'out'],                                // not now: the ground says it stands still
    'many:', ['load', 0, AT.hits], 0xe5907000, 0xe590600c, 0xe24ddfba, 0xe3580000, ['beq', 'loop'], 0xe1a0000d, ['bl', 'save'],
    'loop:', 0xe2555001, ['beq', 'last'], 0xe1a00004, ['bl', 'original'], 0xe5d4100e, 0xe5d4200f, 0xe3510002, ['beq', 'done'], 0xe3520000, ['bne', 'done'],
    // it has joined the frame's lists of what can be hit and of shadows, and would again: it leaves them first
    ['load', 0, AT.hits], 0xe3a01000, 0xe5807000, 0xe580600c, 0xe3570000, 0x15871028, 0xe3560000, 0x15861020, ['b', 'loop'],
    // before the last time the ground goes back to where the frame began, so that it carries the player the whole way
    'last:', 0xe3580000, ['beq', 'final'], 0xe28d0f5d, ['bl', 'save'], 0xe1a0000d, ['bl', 'restore'], 0xe3a01102, 0xe58810e4, 0xe1a00004, ['bl', 'original'],
    0xe59810e4, 0xe3510102, ['bne', 'done'], 0xe28d0f5d, ['bl', 'restore'], ['b', 'done'],
    'final:', 0xe1a00004, ['bl', 'original'],
    'done:', 0xe28ddfba, 'out:', 0xe8bd41f0, 0xe12fff1e,
    'plain:', 0xe1a00004, ['bl', 'original'], ['b', 'out'],
    'save:', 0xe2881054, ['b', 'copy'], 'restore:', 0xe1a01000, 0xe2880054,
    'copy:', 0xe3a0205d, 'word:', 0xe4913004, 0xe4803004, 0xe2522001, ['bne', 'word'], 0xe12fff1e,
    'original:', 0xe92d4000, ['b', AT.execute + 4],
    // the player's fall: what gravity adds each frame, so many times more (halved per frame on 60 FPS ROMs)
    'fall:', 0xe1d010bc, 0xe35100bf, 0x0590109c, ['loadeq', 2, Math.round((gravity - 1) * (fps60 ? 128 : 256))], 0x00030291, 0x059020a8, 0x00822443, 0x058020a8, 0xe92d40f0, ['b', AT.fall + 4],
  ];
  const { words, labels } = assemble(lines, start), table = Buffer.alloc(12 + KINDS);
  table.writeUInt32LE(Math.round(groundPace * 256), 4); table.writeUInt32LE(Math.round(enemyPace * 256), 8); kinds.forEach((k, i) => { table[12 + i] = k; });
  if (start + words.length * 4 > data || data + table.length > AT.emptyEnd) throw new Error('The routine does not fit.');
  const out = [...Array.from({ length: table.length / 4 }, (_, i) => [data + i * 4, table.readUInt32LE(i * 4)]), ...words.map((v, i) => [start + i * 4, v])];
  if (groundPace !== 1 || enemyPace !== 1) out.push([AT.execute, (0xe0000000 + branch(AT.execute, labels.pace)) >>> 0]);
  if (gravity !== 1) out.push([AT.fall, (0xe0000000 + branch(AT.fall, labels.fall)) >>> 0]);
  return out;
}

// What changes: words of the program and words of overlay 2, as [address, value]. read(address) gives the word there now.
function patches(physics, kinds, read, { fps60 = false } = {}) {
  const known = new Map(fields().map(f => [f.name, f])), rates = {}, players = new Map(), unexpected = () => { throw new Error('This cartridge\'s program is not as expected.'); };
  for (const [name, values] of Object.entries(physics || {})) for (const [index, value] of Object.entries(values)) {
    const field = known.get(name), n = NUMBERS[name];
    if (!field || index !== '0' || !Number.isFinite(value) || value < field.min || value > field.max) throw new Error(`${field?.label || name} cannot be ${value}.`);
    if (value === field.values[0]) continue;
    if (RATES[name]) { rates[name] = value; continue; }
    const address = n.address & ~3, now = players.get(address) ?? read(address), old = Math.round(n.value * 4096);
    if (n.form === 'word') { if (now !== old) unexpected(); players.set(address, Math.round(value * 4096)); }
    else if (n.form === 'line') { if ((now & 0x0fe00000) !== 0x03a00000 || decodeImm(now) !== old) unexpected(); players.set(address, (now & 0xfffff000 | eight(value * 4096)) >>> 0); }
    else { const up = (n.address & 2) * 8; if ((now >>> up & 0xffff) !== n.was) unexpected(); players.set(address, (now & ~(0xffff << up) | Math.min(0xffff, Math.round(value * 4096 / n.times)) << up) >>> 0); }
  }
  return { program: Object.keys(rates).length ? pace(rates, kinds, fps60) : [], players: [...players] };
}
module.exports = { fields, patches, GROUPS, eight };
