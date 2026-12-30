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
const TEMPO = {
  execute: 0x80458DB0,        // CategoryList::execute(MovementType): one turn of every object of a sort
  first: 0x1e,                // the first of the three sorts below in a frame
  hooks: [[0x80457E70, 0x48000F41], [0x80457EE8, 0x48000EC9], [0x80457EF0, 0x48000EC1]],  // enemies one stands on, enemies, what belongs to them
  holder: 0x8045A970, object: 0x80459A00, switches: 0xa,  // MR::getSceneObjHolder, SceneObjHolder::getObj, StageSwitchContainer
  code: 0x80001A80, data: 0x80001C00, most: 40,
};
// The two questions the game asks as a stage begins, both "no" when one tries again after losing a life.
const INTRO = {
  camera: 0x804525A0,         // GameScene::isValidScenarioOpeningCamera: the flight over the stage
  arrival: 0x80056840,        // MR::isBeginScenarioStarter: the player flies in, and the star's name is shown
  was: 0x9421FFF0, stageName: 0x80056550,  // how both begin; MR::getCurrentStageName
  code: 0x80001E00, data: 0x80001F00, most: 40,
};
const CODE = 0x80001800, DATA = 0x80001A00;  // memory the console leaves free below the program
const WAIT = 60;  // frames of the file select before anything is asked

const word = value => (value >>> 0).toString(16).padStart(8, '0').toUpperCase();
const hi = v => v >>> 16, lo = v => v & 0xffff;
const li = (r, v) => 0x38000000 | r << 21 | lo(v), lis = (r, v) => 0x3c000000 | r << 21 | lo(v), ori = (a, s, v) => 0x60000000 | s << 21 | a << 16 | lo(v), addi = (r, a, v) => 0x38000000 | r << 21 | a << 16 | lo(v);
const lwz = (r, d, a) => 0x80000000 | r << 21 | a << 16 | lo(d), stw = (r, d, a) => 0x90000000 | r << 21 | a << 16 | lo(d), mr = (a, s) => 0x7c000378 | s << 21 | a << 16 | s << 11, cmpwi = (r, v) => 0x2c000000 | r << 16 | lo(v);
const BRANCH = { bl: 0x48000001, b: 0x48000000, ble: 0x40810000, beq: 0x41820000, bne: 0x40820000, blt: 0x41800000 };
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

// While a switch of the whole galaxy is on, enemies take more or fewer turns a frame: at 0.2, one every fifth frame.
// switches: [{ number: 1000 to 1127, speed }]; the first that is on counts.
function tempoPatch(switches) {
  if (!switches.length) return [];
  if (switches.length > TEMPO.most) throw new Error(`More than ${TEMPO.most} levels with a button for the whole map do not fit in one pack.`);
  // r31: the sort. r30: our data: +0 part of a turn left over (of 65536), +4 turns this frame, +8 the switches (word, bit, speed)
  const code = assemble(TEMPO.code, [
    0x9421ffe0, 0x7c0802a6, stw(0, 0x24, 1), stw(31, 0x1c, 1), stw(30, 0x18, 1), stw(29, 0x14, 1), mr(31, 3),
    lis(30, hi(TEMPO.data)), ori(30, 30, TEMPO.data), cmpwi(3, TEMPO.first), ['bne', 'run'],
    ['bl', TEMPO.holder], li(4, TEMPO.switches), ['bl', TEMPO.object], cmpwi(3, 0), ['beq', 'usual'],
    lwz(3, 0x58, 3), cmpwi(3, 0), ['beq', 'usual'], addi(5, 30, 8),
    'next', lwz(7, 4, 5), cmpwi(7, 0), ['beq', 'usual'], lwz(8, 0, 5), 0x7d03402e, 0x7d083839, ['bne', 'on'], addi(5, 5, 12), ['b', 'next'],  // lwzx r8,r3,r8; and. r8,r8,r7
    'on', lwz(6, 8, 5), lwz(7, 0, 30), 0x7ce73214, ['b', 'keep'],  // add r7,r7,r6
    'usual', lis(7, 1),
    'keep', 0x54e8843e, 0x54e7043e, stw(7, 0, 30), stw(8, 4, 30),  // srwi r8,r7,16; clrlwi r7,r7,16
    'run', lwz(29, 4, 30),
    'turn', cmpwi(29, 0), ['ble', 'out'], mr(3, 31), ['bl', TEMPO.execute], addi(29, 29, -1), ['b', 'turn'],
    'out', lwz(29, 0x14, 1), lwz(30, 0x18, 1), lwz(31, 0x1c, 1), lwz(0, 0x24, 1), 0x7c0803a6, 0x38210020, 0x4e800020,
  ]);
  if (code.length * 4 > TEMPO.data - TEMPO.code) throw new Error('The code for the speed of the map does not fit.');
  const entries = switches.flatMap(({ number, speed }) => {
    const n = number - 1000;
    if (!Number.isInteger(n) || n < 0 || n > 127 || !(speed > 0 && speed <= 5)) throw new Error('The speed of the map is not one the game can take.');
    return [Math.floor(n / 32) * 4, 2 ** (n % 32), Math.round(speed * 65536)];
  });
  return [
    { at: TEMPO.code, value: code.map(word).join('') }, { at: TEMPO.data, value: [0, 1, ...entries, 0, 0, 0].map(word).join('') },
    ...TEMPO.hooks.map(([at, was]) => ({ at, value: word(BRANCH.bl | TEMPO.code - at & 0x3fffffc), was: word(was) })),
  ];
}

// These stages begin at once: without the flight of the camera and the player's arrival. The others stay as they are.
function introPatch(stages) {
  const names = [...new Set(stages)];
  if (!names.length) return [];
  if (names.length > INTRO.most) throw new Error(`More than ${INTRO.most} levels without their introduction do not fit in one pack.`);
  for (const name of names) if (!/^\w{1,31}$/.test(name)) throw new Error(`${name} is not a stage of the game.`);
  const lbz = (r, d, a) => 0x88000000 | r << 21 | a << 16 | lo(d), lbzx = (r, a, b) => 0x7c0000ae | r << 21 | a << 16 | b << 11;
  const ask = at => [0x9421ffe0, 0x7c0802a6, stw(0, 0x24, 1), stw(3, 8, 1), ['bl', 'listed'], mr(5, 3), lwz(3, 8, 1), lwz(0, 0x24, 1), 0x7c0803a6, 0x38210020, cmpwi(5, 0), ['bne', 'no'], INTRO.was, ['b', at + 4]];
  const lines = [
    'camera', ...ask(INTRO.camera), 'arrival', ...ask(INTRO.arrival), 'no', li(3, 0), 0x4e800020,
    'listed', 0x9421fff0, 0x7c0802a6, stw(0, 0x14, 1), ['bl', INTRO.stageName], lis(4, hi(INTRO.data)), ori(4, 4, INTRO.data), cmpwi(3, 0), ['beq', 'none'],
    'name', lbz(5, 0, 4), cmpwi(5, 0), ['beq', 'none'], li(7, 0),
    'letter', lbzx(5, 4, 7), lbzx(6, 3, 7), 0x7c053000, ['bne', 'other'], cmpwi(5, 0), ['beq', 'found'], addi(7, 7, 1), ['b', 'letter'],  // cmpw r5,r6
    'other', addi(4, 4, 32), ['b', 'name'],
    'found', li(3, 1), ['b', 'end'], 'none', li(3, 0), 'end', lwz(0, 0x14, 1), 0x7c0803a6, 0x38210010, 0x4e800020,
  ];
  const code = assemble(INTRO.code, lines), data = Buffer.alloc(names.length * 32 + 4);
  if (code.length * 4 > INTRO.data - INTRO.code) throw new Error('The code for the introduction does not fit.');
  names.forEach((name, i) => data.write(name, i * 32, 'latin1'));
  return [
    { at: INTRO.code, value: code.map(word).join('') }, { at: INTRO.data, value: data.toString('hex').toUpperCase() },
    ...[[INTRO.camera, INTRO.code], [INTRO.arrival, INTRO.code + ask(0).length * 4]].map(([at, to]) => ({ at, value: word(BRANCH.b | to - at & 0x3fffffc), was: word(INTRO.was) })),
  ];
}

// The six letters of a disc image: a plain one, or one of the forms Dolphin reads.
function discId(file) {
  const fs = require('fs'), head = Buffer.alloc(0x210), handle = fs.openSync(file, 'r');
  try { fs.readSync(handle, head, 0, head.length, 0); } finally { fs.closeSync(handle); }
  const form = head.toString('latin1', 0, 4), at = form === 'WBFS' ? 0x200 : form === 'RVZ\x01' || form === 'WIA\x01' ? 0x58 : 0;
  return head.toString('latin1', at, at + 6);
}
module.exports = { startPatch, tempoPatch, introPatch, assemble, discId };
