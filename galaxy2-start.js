'use strict';
// How Galaxy 2 (SB4E01) is told to open a level: a few instructions of our own, run once a frame by the game itself.
// They wait for the file select, make a new player's file there (kept in the emulator's folder for the editor), and ask
// for the stage as the game's own menus would. The names are those of the Garigari decompilation.
const GAME = {
  update: 0x804C4CA0,         // NerveExecutor::updateNerve, which the hooked line calls
  hook: 0x804B6C50, hookWas: 0x4800E051,  // that line, in GameSystem::update
  filesReady: 0x804BB960,     // GameSystemStationedArchiveLoader::isDone
  saving: 0x804D6070,         // GameSequenceFunction::isActiveSaveDataHandleSequence
  createFile: 0x804D5EE0, loadFile: 0x804D5E70,
  setInGame: 0x804B3100, resetResults: 0x804D7BA0, changeStage: 0x804D8460, inGame: 0x804D59E0, setInStage: 0x804B3F00,
  livesLeft: 0x804D3AB0, addLives: 0x804D3AE0,
  strapWait: 0x80453B34, strapWaitWas: 0x388004B0,  // frames the Wii Remote strap screen stays
};
const CODE = 0x80001800, DATA = 0x80001A00;  // memory the console leaves free below the program
const WAIT = 60;  // frames of the file select before anything is asked

const word = value => (value >>> 0).toString(16).padStart(8, '0').toUpperCase();
const hi = v => v >>> 16, lo = v => v & 0xffff;
const li = (r, v) => 0x38000000 | r << 21 | lo(v), lis = (r, v) => 0x3c000000 | r << 21 | lo(v), ori = (a, s, v) => 0x60000000 | s << 21 | a << 16 | lo(v), addi = (r, a, v) => 0x38000000 | r << 21 | a << 16 | lo(v);
const lwz = (r, d, a) => 0x80000000 | r << 21 | a << 16 | lo(d), stw = (r, d, a) => 0x90000000 | r << 21 | a << 16 | lo(d), mr = (a, s) => 0x7c000378 | s << 21 | a << 16 | s << 11, cmpwi = (r, v) => 0x2c000000 | r << 16 | lo(v);
const BRANCH = { bl: 0x48000001, b: 0x48000000, beq: 0x41820000, bne: 0x40820000, blt: 0x41800000 };
// lines: a number is an instruction, a text a label, [branch, where] a branch to a label or an address.
function assemble(at, lines) {
  const labels = {};
  let pc = at;
  for (const line of lines) if (typeof line === 'string') labels[line] = pc; else pc += 4;
  pc = at;
  return lines.filter(line => typeof line !== 'string').map(line => {
    let value = line;
    if (Array.isArray(line)) { const by = (typeof line[1] === 'string' ? labels[line[1]] : line[1]) - pc; value = BRANCH[line[0]] | by & (/^b(l|)$/.test(line[0]) ? 0x3fffffc : 0xfffc); }
    pc += 4;
    return value >>> 0;
  });
}

// The words of memory to change: [{ at, value: hexadecimal, was }].
function startPatch({ stage, scenario = 1, lives = 0 }) {
  if (!/^\w{1,40}$/.test(stage)) throw new Error(`${stage} cannot be opened in the game.`);
  if (!Number.isInteger(scenario) || scenario < 1 || scenario > 8) throw new Error(`There is no star ${scenario}.`);
  // r30: the game's system. r31: our data: +0 what was done, +4 frames waited, +8 the stage's name
  const code = assemble(CODE, [
    0x9421ffe0, 0x7c0802a6, stw(0, 0x24, 1), stw(31, 0x1c, 1), stw(30, 0x18, 1), mr(30, 3),
    ['bl', GAME.update],
    lis(31, hi(DATA)), ori(31, 31, DATA), lwz(0, 0, 31), cmpwi(0, 4), ['beq', 'out'],
    lwz(3, 0x24, 30), cmpwi(3, 0), ['beq', 'out'], lwz(3, 0x40, 3), lis(4, 0x4669), ori(4, 4, 0x6c65), 0x7c032000, ['bne', 'out'],  // the scene is "File…"
    lwz(3, 4, 31), addi(3, 3, 1), stw(3, 4, 31), cmpwi(3, WAIT), ['blt', 'out'],
    ['bl', GAME.saving], cmpwi(3, 0), ['bne', 'out'],
    lwz(3, 0x28, 30), ['bl', GAME.filesReady], cmpwi(3, 0), ['beq', 'out'],  // or the stage waits forever for a file
    lwz(3, 0, 31), cmpwi(3, 0), ['bne', 'load'], li(0, 1), stw(0, 0, 31), li(3, 1), ['bl', GAME.createFile], ['b', 'out'],
    'load', cmpwi(3, 1), ['bne', 'go'], li(0, 2), stw(0, 0, 31), li(3, 1), ['bl', GAME.loadFile], ['b', 'out'],
    'go', li(0, 4), stw(0, 0, 31),
    lwz(3, -0x657c, 13), lwz(3, 0xc, 3), lwz(3, 0, 3), ['bl', GAME.setInGame], ['bl', GAME.resetResults],
    ...lives ? [['bl', GAME.livesLeft], 0x20630000 | lives, ['bl', GAME.addLives]] : [],  // subfic r3,r3,lives
    addi(3, 31, 8), li(4, scenario), li(5, scenario), li(6, 0), ['bl', GAME.changeStage],
    ['bl', GAME.inGame], addi(4, 31, 8), ['bl', GAME.setInStage],
    'out', lwz(30, 0x18, 1), lwz(31, 0x1c, 1), lwz(0, 0x24, 1), 0x7c0803a6, 0x38210020, 0x4e800020,
  ]);
  if (code.length * 4 > DATA - CODE) throw new Error('The start code does not fit.');
  const data = Buffer.alloc(0x40);
  data.write(stage, 8, 'latin1');
  return [
    { at: CODE, value: code.map(word).join('') }, { at: DATA, value: data.toString('hex').toUpperCase() },
    { at: GAME.hook, value: word(BRANCH.bl | CODE - GAME.hook & 0x3fffffc), was: word(GAME.hookWas) },
    { at: GAME.strapWait, value: word(li(4, 0x63)), was: word(GAME.strapWaitWas) },
  ];
}

// The six letters of a disc image: a plain one, or one of the forms Dolphin reads.
function discId(file) {
  const fs = require('fs'), head = Buffer.alloc(0x210), handle = fs.openSync(file, 'r');
  try { fs.readSync(handle, head, 0, head.length, 0); } finally { fs.closeSync(handle); }
  const form = head.toString('latin1', 0, 4), at = form === 'WBFS' ? 0x200 : form === 'RVZ\x01' || form === 'WIA\x01' ? 0x58 : 0;
  return head.toString('latin1', at, at + 6);
}
module.exports = { startPatch, assemble, discId };
