'use strict';
// Super Mario 64 DS (American cartridge, revision 1): reads its stages from the player's own ROM and writes an edited ROM.
// Everything is read from the cartridge: which object is which, their models, and what each stage loads.
const fs = require('fs');
const { Cartridge, unpackLz } = require('./nds');
const { Mesh } = require('./mesh');
const { drawModel, pose, ground } = require('./bmd');
const program = require('./sm64ds-code'), texts = require('./texts'), { changesOf, int } = require('./tables');

const GAME = 'ASME', VERSION = 1;
// Where the program keeps its tables. objects is in overlay 2, files in overlay 0; the rest is in the main program.
const AT = { songs: 0x2074156, objects: 0x21043e8, objectCount: 327, actors: 0x208f16c, actorNames: 0x208f788, files: 0x20b4c84, fileCount: 1824, archives: 0x208d5f8, banks: 0x20741f0, bankOf: 0x2074384,
  boot: 0x2005574, keys: 0x20055a4, spare: 0x20055a8, leave: 0x20059ac, startFile: 0x202a068, startStage: 0x2029ea0, save: 0x20960e0 };
const HANDLES = new Set([0x20178f0, 0x2017a20, 0x2017aa0, 0x2017888, 0x2017820]);  // what sets up a file for an object
const ROOM = 0x210cf80, FIGHTS = [36, 38, 40];  // where the objects' own code begins, after the stage's; in Bowser's fights his comes before it, in overlay 60
const FIRST = 8;  // the overlay of stage 0
const STAGES = [
  ['Test Map', 'test'], ['Castle Grounds', 'castle'], ['Castle: first floor', 'castle'], ['Castle Courtyard', 'castle'], ['Castle: basement', 'castle'], ['Castle: upper floors', 'castle'],
  ['Bob-omb Battlefield', 'course'], ["Whomp's Fortress", 'course'], ['Jolly Roger Bay', 'course'], ['Jolly Roger Bay: ship', 'course'], ['Cool, Cool Mountain', 'course'], ['Cool, Cool Mountain: slide', 'course'],
  ["Big Boo's Haunt", 'course'], ['Hazy Maze Cave', 'course'], ['Lethal Lava Land', 'course'], ['Lethal Lava Land: volcano', 'course'], ['Shifting Sand Land', 'course'], ['Shifting Sand Land: pyramid', 'course'],
  ['Dire, Dire Docks', 'course'], ["Snowman's Land", 'course'], ["Snowman's Land: igloo", 'course'], ['Wet-Dry World', 'course'], ['Tall, Tall Mountain', 'course'], ['Tall, Tall Mountain: slide', 'course'],
  ['Tiny-Huge Island: huge', 'course'], ['Tiny-Huge Island: tiny', 'course'], ['Tiny-Huge Island: cave', 'course'], ['Tick Tock Clock', 'course'], ['Rainbow Ride', 'course'],
  ["The Princess's Secret Slide", 'secret'], ['The Secret Aquarium', 'secret'], ['Red switch', 'secret'], ['The Secret Under the Moat', 'secret'], ['Behind the Waterfall', 'secret'], ['Over the Rainbows', 'secret'],
  ['Bowser in the Dark World', 'bowser'], ['Bowser in the Dark World: fight', 'bowser'], ['Bowser in the Fire Sea', 'bowser'], ['Bowser in the Fire Sea: fight', 'bowser'], ['Bowser in the Sky', 'bowser'], ['Bowser in the Sky: fight', 'bowser'],
  ['Thwomp test map', 'test'], ['Versus: The Secret of Battle Fort', 'versus'], ['Versus: Sunshine Isles', 'versus'], ['Goomboss Battle', 'secret'], ['Goomboss Battle: fight', 'secret'], ['Big Boo Battle', 'secret'], ['Big Boo Battle: fight', 'secret'],
  ['Chief Chilly Challenge', 'secret'], ['Chief Chilly Challenge: fight', 'secret'], ['Rec room', 'castle'], ['Versus: Castle Grounds', 'versus']];
const WORDS = 'data/message/msg_data_nes.bin';
// Records of a stage that are no objects, by their kind: size, where their place and turn are, and their numbers
// [label, where, bytes]. A way out keeps its turn the other way round.
const SPOTS = {
  2: { label: 'Path point', size: 6, place: 0, fields: [] },
  3: { label: 'Path', size: 6, place: 0, fields: [] },
  4: { label: 'View', size: 14, place: 2, turn: 10, fields: [['Kind of view', 0, 1], ['Number', 1, 1]] },
  6: { label: 'Warp', size: 8, place: 0, fields: [['Number 1', 6, 1], ['Number 2', 7, 1]] },
  7: { label: 'Where a warp ends', size: 8, place: 0, fields: [['Number 1', 6, 1], ['Number 2', 7, 1]] },
  9: { label: 'Door', size: 12, place: 0, turn: 6, fields: [['Rooms and lean', 8, 2], ['Kind of door', 10, 2]] },
  10: { label: 'Way out', size: 14, place: 0, turn: 8, back: true, fields: [['Leads to', 10, 1, 'stage'], ['Arrives at entrance', 11, 1], ['Picture: number 1', 12, 1], ['Picture: number 2', 13, 1]] },
};
const SONGS = { PERFECT: 'Perfect', PLAYROOM: "Dorrie's playroom", MINIMERRY: 'Merry-go-round (minigame)', BOMB: 'Bob-omb minigame', GAMEOVER: 'Game over', KUPPAMSG: "Bowser's message", KINOPIO: "Toad's message", BOSS: 'Boss', MUGEN: 'Endless stairs', OWLFLY: 'Flying with the owl', BALLOON: 'Balloon', BIG: 'Mega mushroom', FIRE: 'Fire flower', MUTEKI: 'Wing cap', METAL: 'Metal', MERRY: 'Merry-go-round', PUKKUN: "Piranha Plant's lullaby", TITLE: 'Title', SELECT: 'File select', SHIRO: 'Inside the castle', CHIJOU: 'Bob-omb Battlefield', WATER: 'Water', SNOW2: 'Snow', OBAKE: "Big Boo's Haunt", DUNGEON: 'Hazy Maze Cave', MOTOS: 'Lava and desert', EXTRA: 'Secret course', ATHRETIC: 'Slide', KUPPA: "Bowser's road", KUPPA3: 'Final Bowser', DOLPIC: 'Sunshine Isles', VOCAL: 'Vocal', PEACH: "Peach's message", OPENING: 'Opening', ENDING: 'Ending', STAFFROLL: 'Credits', JUGEMU: 'Lakitu' };
const WORLDS = [['course', 'Courses'], ['bowser', 'Bowser'], ['secret', 'Secret courses'], ['castle', 'The castle'], ['versus', 'Versus'], ['test', 'Test maps']];
const CHARACTERS = ['Mario', 'Luigi', 'Wario', 'Yoshi'];
const CATEGORIES = [['items', 'Coins, stars & items'], ['enemies', 'Enemies'], ['bosses', 'Bosses'], ['npcs', 'Characters'], ['interactive', 'Platforms & switches'], ['decorations', 'Scenery'], ['effects', 'Sounds & effects'], ['markers', 'Warps & starts']].map(([id, label]) => ({ id, label }));
// The cartridge's own names are Japanese for most things; these are the usual ones.
const LABELS = {
  COIN: 'Coin', RED_COIN: 'Red coin', BLUE_COIN: 'Blue coin', SECRET_COIN: 'Secret', STAR: 'Star', SILVER_STAR: 'Silver star', STARBASE: 'Star marker', STAR_CREATE: 'Star that appears', LAST_STAR: 'Grand star', OBJ_MARIO_CAP: 'Cap', OBJ_KEY: 'Key', OBJ_MIP_KEY: "Rabbit's key", ONEUPKINOKO: '1-Up mushroom', SCALEUP_KINOKO: 'Super mushroom', POWER_UP_ITEM: 'Power flower', HEART: 'Spinning heart', FEATHER: 'Wing feather', SHELL: 'Koopa shell', OBJ_SHELL: 'Shell', WATER_RING: 'Water ring',
  HATENA_BLOCK: 'Question block', ITEM_BLOCK: 'Item block', VS_ITEM_BLOCK: 'Versus item block', CAP_BLOCK_M: "Mario's cap block", CAP_BLOCK_W: "Wario's cap block", CAP_BLOCK_L: "Luigi's cap block", BLOCK_L: 'Brick block', BLOCK_LL: 'Black brick block', DP_BLOCK_L: 'Pyramid block', SW_BLOCK_L: 'Switch block', BLOCK_S: 'Small block', ICE_BLOCK_LL: 'Ice block', PUSHBLOCK: 'Push block', TREASURE_BOX: 'Treasure chest', HATENA_SWITCH: 'Exclamation switch', STAR_SWITCH: 'Star switch', BC_SWITCH: 'Blue coin switch', HANSWITCH: 'Red switch',
  KURIBO: 'Goomba', KURIBO_S: 'Small Goomba', KURIBO_L: 'Big Goomba', NOKONOKO: 'Koopa Troopa', NOKONOKO_S: 'Small Koopa Troopa', BOMBHEI: 'Bob-omb', RED_BOMBHEI: 'Bob-omb buddy', HOLHEI: 'Bob-omb gunner', TERESA: 'Boo', ICON_TERESA: 'Boo with a picture', KILLER: 'Bullet Bill', WANWAN: 'Chain Chomp', WANWAN2: 'Chain Chomp (free)', PAKUN: 'Piranha Plant', PAKUN2: 'Piranha Plant (asleep)', FIREPAKUN: 'Fire Piranha Plant', FIREPAKUN_S: 'Small Fire Piranha Plant', DOSUN: 'Thwomp', BATAN: 'Whomp', DONKETU: 'Bully', ICE_DONKETU: 'Chill Bully', DOSSY: 'Dorrie', SANBO: 'Pokey', JANGO: 'Klepto', GAMAGUCHI: 'Moneybag', EYEKUN: 'Mr. I', BIRIKYU: 'Amp', BASABASA: 'Swoop', POPOI: 'Mr. Blizzard', SPIDER: 'Scuttlebug', TOGEZO: 'Spiny', JUGEM: 'Lakitu', MENBO: 'Skeeter', HYUHYU: 'Snufit', PROPELLER_HEYHO: 'Fly Guy', PROPELLER_HEYHO_FIRE: 'Fly Guy (fire)', CHOROPU: 'Monty Mole', HANACHAN: 'Wiggler', HUWAHUWA: 'Spindrift', YUREI_MUCHO: 'Snoozing ghost', PUKUPUKU: 'Cheep Cheep', BAKUBAKU: 'Bub', SHARK: 'Sushi', MORAY: 'Unagi', MANTA: 'Manta Ray', SNOWMAN: 'Snowman', PIANO: 'Mad Piano', CHAIR: 'Haunted chair', IWANTE: 'Eyerok hand', KERONPA: 'Keronpa Ball', DONGURU: 'Spindel', DONKAKU: 'Grindel', ONIMASU: 'Thwomp block', GORO_ROCK: 'Rolling rock', IRONBALL: 'Iron ball', TORNADO: 'Tweester',
  BOMBKING: 'King Bob-omb', BATANKING: 'Whomp King', BOSS_TERESA: 'Big Boo', KURIKING: 'Goomboss', BOSS_DONKETU: 'Big Bully', KING_DONKETU: 'Chief Chilly', EYEKUN_BOSS: 'Big Mr. I', KOOPA: 'Bowser', KOOPATAIL: "Bowser's tail", BIG_SNOWMAN: 'Big snowman',
  KINOPIO: 'Toad', PEACH_PRINCESS: 'Princess Peach', MIP: 'Rabbit', RACE_NOKO: 'Koopa the Quick', RACE_FLAG: 'Race flag', PENGUIN_BABY: 'Baby penguin', PENGUIN_MOTHER: 'Mother penguin', PENGUIN_DEFENDER: 'Penguin', PENGUIN_RACER: 'Racing penguin', OWL: 'Hoot', MONKEY_THIEF: 'Ukiki', MONKEY_STAR: 'Ukiki with a star', C_JUGEM: 'Lakitu with the camera', LUIGI: 'Luigi', KANBAN: 'Wooden sign', TATEFUDA: 'Arrow sign', WARPKUN: 'Warp', DOKAN: 'Pipe', CANNON: 'Cannon', CANNON_SHUTTER: 'Cannon lid', PILE: 'Wooden post', BAR: 'Pole', TREE: 'Tree', BUTTERFLY: 'Butterflies', SBIRD: 'Birds', FISH: 'Fish', WAKAME: 'Seaweed', PICTURE_GATE: 'Painting', STAR_GATE: 'Star door', DOOR: 'Door', SEESAW: 'Seesaw', FIRERING: 'Fire ring', OBJ_FLAMETHROWER: 'Flamethrower', OBJ_RED_FIRE: 'Red flame', OBJ_BLUE_FIRE: 'Blue flame', WATERFALL: 'Waterfall sound', SOUND_OBJ: 'Sound', SET_SE: 'Sound place', MUGEN_BGM: 'Endless stairs music', CAMERA_TAG: 'Camera change', ENEMY_SWITCH: 'Enemy switch', ENEMY_CREATE: 'Enemy maker', MC_WATER: 'Moat water', MC_FLAG: 'Castle flag', BOOKSHELF: 'Bookshelf', MERRYGOROUND: 'Merry-go-round', CLOCK_SHORT: 'Clock hand (hours)', CLOCK_LONG: 'Clock hand (minutes)', CLOCK_HURIKO: 'Pendulum', T_BASKET: 'Basket', KAIDAN: 'Stairs', CASKET: 'Coffin', WATER_HAKIDASI: 'Water jet', WATER_TATUMAKI: 'Whirlpool', WATER_SUIKOMI: 'Water drain' };
const COURSE = { BK: 'Bob-omb', KI: 'Ship', KS: 'Ship', SM: 'Snow', TH: 'Haunted house', CV: 'Cave', FL: 'Lava', FM: 'Volcano', DL: 'Desert', DP: 'Pyramid', WL: 'Water', SL: 'Snow', WC: 'Water city', HM: 'Mountain', TT: 'Tiny island', TD: 'Huge island', CT: 'Clock', RC: 'Rainbow', KM1: 'Dark World', KM2: 'Fire Sea', KM3: 'Sky', KB1: 'Bowser', HS: 'Rainbow', MC: 'Castle', EWB: 'Ice fight', EWM: 'Ice course', EMM: 'Goomboss course', C0: 'Moat', C1: 'Castle' };
// Whose model has another name than theirs, or is one of several the code may choose.
const MODELS = {
  TREASURE_BOX: 't_box', DOKAN: 'obj_dokan', JUGEM: 'jugem', KING_DONKETU: 'king_ice_donketu_model', KURIKING: 'kuriking_model', KOOPA: 'koopa_model', TERESA: 'teresa', ICON_TERESA: 'teresa', BATAN: 'battan', IWANTE: 'iwante_rhand', SNOWBALL: 'snow_ball', MONKEY_THIEF: 'monkey', MONKEY_STAR: 'monkey', HYUHYU: 'hyuhyu', EYEKUN: 'eyekun', EYEKUN_BOSS: 'eyekun', CHOROPU: 'choropu', WATERBOMB: 'water_bomb', WANWAN2: 'wanwan', RACE_NOKO: 'nokonoko',
  COIN: 'coin_poly32', RED_COIN: 'coin_red_poly32', BLUE_COIN: 'coin_blue_poly32', SECRET_COIN: 'number', SCALEUP_KINOKO: 'scale_up_kinoko', STAR: 'obj_star', SILVER_STAR: 'obj_star_silver', ONEUPKINOKO: 'oneup_kinoko', OBJ_MARIO_CAP: 'mario_cap', FEATHER: 'feather', CAP_BLOCK_M: 'obj_cap_box_m', CAP_BLOCK_W: 'obj_cap_box_w', CAP_BLOCK_L: 'obj_cap_box_l', HANSWITCH: 'hatena_red_switch', STAR_SWITCH: 'obj_star_switch', PATH_LIFT: 'obj_pathlift', RC_CARPET: 'rc_carpet', BUTTERFLY: 'butterfly', STAR_GATE: 'obj_stargate', BLOCK_LL: 'broken_block_ll', LUIGI: 'luigi_model',
  BK_BILLBOARD: 'bk_billbord', KB1_BILLBOARD: 'kb1_ball', CLOCK_SHORT: 'c2_hari_short', CLOCK_LONG: 'c2_hari_long', KM1_SEESAW: 'km1_shiso', KM2_YOKOSEESAW: 'km2_yokoshiso', KM2_RIFUT01: 'km2_rift01', KM2_RIFUT02: 'km2_rift02', KM3_SEESAW: 'km3_shiso', KM3_YOKOSEESAW: 'km3_yokoshiso', RC_SEESAW: 'rc_shiso', KI_FUNE: 'ki_fune_down_a', BOOKSHELF: 'th_hondana', MERRYGOROUND: 'th_mery_go', TERESAPIT: 'th_trap', T_BASKET: 't_basket', FL_MARUTA: 'fl_log', FL_UKIYUKA: 'fl_uki_yuka', FL_UKIYUKA_L: 'fl_uki_yuka',
};
// Chosen by the object's parameter, in this order.
const TREES = ['bomb_tree', 'toge_tree', 'yuki_tree', 'yashi_tree', 'castle_tree'];
const HIDDEN = new Set(['BLK_GNSHELL_TAG', 'BLK_OKINOKO_TAG', 'BLK_SKINOKO_TAG', 'BLK_SLVSTAR_TAG', 'KINOKO_TAG', 'KINOKO_CREATE_TAG', 'ENEMY_CREATE', 'BOOK_GENERATOR', 'SNOWMAN_BREATH']);
const plain = name => { const [head, ...rest] = name.replace(/^OBJ_/, '').split('_'), words = COURSE[head] && rest.length ? `${COURSE[head]}: ${rest.join(' ')}` : [head, ...rest].join(' '); return words.replace(/[A-Z]{2,}/g, w => w[0] + w.slice(1).toLowerCase()); };
const s16 = (v, what) => { const n = Math.round(v); if (n < -32768 || n > 32767) throw new Error(`${what} is outside what Super Mario 64 DS can hold (-32768 to 32767).`); return n; };
const degrees = v => v * 360 / 65536, binary = v => (Math.round(v * 65536 / 360) & 0xffff) << 16 >> 16;
const branch = (from, to, link = false) => ((link ? 0xeb000000 : 0xea000000) | (to - from - 8 >> 2 & 0xffffff)) >>> 0;

class Sm64ds {
  constructor({ rom }) {
    this.rom = fs.readFileSync(rom); this.game = 'sm64ds';
    if (this.rom.toString('latin1', 12, 16) !== GAME || this.rom[0x1e] !== VERSION) throw new Error('sm64dsRom must be the American Super Mario 64 DS, revision 1.');
    this.cart = new Cartridge(this.rom);
    this.main = { id: -1, base: this.cart.program.base, data: this.cart.program.data }; this.modules = new Map([[-1, this.main]]);
    this.sceneList = STAGES.map((_, i) => `stage-${i}`); this.stages = new Map(); this.archives = new Map(); this.handles = new Map(); this.found = new Map();
    const names = i => this.text(this.main, this.word(this.main, AT.actorNames + i * 4));
    if (names(200) !== 'KURIBO') throw new Error('This cartridge is not laid out as the American revision 1.');
    this.actorName = names;
  }
  module(id) { if (!this.modules.has(id)) this.modules.set(id, { id, base: this.cart.overlays[id].base, data: this.cart.overlay(id) }); return this.modules.get(id); }
  word(m, at) { return at >= m.base && at + 4 <= m.base + m.data.length ? m.data.readUInt32LE(at - m.base) : null; }
  text(m, at) { let i = at - m.base; const from = i; while (m.data[i]) i++; return m.data.toString('latin1', from, i); }

  // A file by the number the game knows it by: one of the cartridge's, or one inside an archive.
  path(id) { const m = this.module(0); return id < AT.fileCount ? this.text(m, this.word(m, AT.files + id * 4)) : null; }
  archive(i) { if (!this.archives.has(i)) this.archives.set(i, this.cart.file(this.text(this.main, this.word(this.main, AT.archives + i * 20 + 8)).replace(/^\//, ''))); return this.archives.get(i); }
  data(id) {
    if (id < 0x8000) return this.cart.file(this.path(id));
    for (let i = 0; i < 8; i++) {
      const at = AT.archives + i * 20, range = this.word(this.main, at), first = range & 0xffff;
      if (id < first || id >= range >>> 16) continue;
      const data = this.archive(i), o = 0x1c + (id - first) * 8, names = 0x10 + data.readUInt32LE(0x14), base = names + data.readUInt32LE(names + 4) + 8;
      return unpackLz(data.subarray(base + data.readUInt32LE(o), base + data.readUInt32LE(o + 4)));
    }
    throw new Error(`The cartridge has no file ${id}.`);
  }

  // --- Stages ---
  number(name) { const i = this.sceneList.indexOf(name); if (i < 0) throw new Error(`There is no stage called ${name}.`); return i; }
  known(name) { this.number(name); return name; }
  label(name) { return STAGES[this.number(name)][0]; }
  // What a stage loads: the program, the objects always there, its sets of objects, and itself.
  loaded(number) {
    const out = [-1, 0, 1, 2];
    for (let i = 0; i < 7; i++) { const v = this.main.data[AT.bankOf - this.main.base + number * 7 + i]; if (v) out.push(this.word(this.main, AT.banks + i * 28 + v * 4)); }
    out.push(...FIGHTS.includes(number) ? [60] : [98, 102]);
    return [...out, FIRST + number];
  }
  stage(name) {
    if (this.stages.has(name)) return this.stages.get(name);
    const number = this.number(name), m = this.module(FIRST + number), d = m.data, inside = p => p >= m.base && p < m.base + d.length;
    let at = -1;
    for (let i = 0; i + 28 <= d.length && at < 0; i += 4) { const clps = d.readUInt32LE(i), table = d.readUInt32LE(i + 4), areas = d.readUInt32LE(i + 16); if (inside(clps) && inside(table) && inside(areas) && d.toString('latin1', clps - m.base, clps - m.base + 4) === 'CLPS' && this.typeOf(d.readUInt16LE(i + 8)) === 'bmd') at = i; }
    if (at < 0) throw new Error(`The stage ${name} has an unknown form.`);
    const out = { number, module: m, at, model: d.readUInt16LE(at + 8), ground: d.readUInt16LE(at + 10), tables: [], records: [], spots: [] }, areas = d.readUInt32LE(at + 16) - m.base;
    const read = (pointer, holder, area) => {
      const from = pointer - m.base, table = { holder, area, at: from, count: d.readUInt16LE(from), list: d.readUInt32LE(from + 4) - m.base };
      out.tables.push(table);
      for (let i = 0; i < table.count; i++) {
        const o = table.list + i * 8, kind = d[o] & 31, star = d[o] >> 5, count = d[o + 1], records = d.readUInt32LE(o + 4) - m.base, size = kind === 5 ? 8 : 16;
        if (SPOTS[kind]) for (let k = 0; k < count; k++) out.spots.push({ kind, star, at: records + k * SPOTS[kind].size, index: k });
        if (kind === 0 || kind === 1 || kind === 5) for (let k = 0; k < count; k++) out.records.push({ kind, star, at: records + k * size, size, holder: o, area, table });
      }
    };
    read(d.readUInt32LE(at + 4), at + 4, -1);
    for (let i = 0; i < d[at + 20]; i++) { const pointer = d.readUInt32LE(areas + i * 12); if (inside(pointer)) read(pointer, areas + i * 12, i); }
    this.stages.set(name, out);
    return out;
  }
  placed(name) {
    const stage = this.stage(name), d = stage.module.data, out = [];
    for (const r of stage.records) {
      if (r.kind === 1) continue;
      const s = k => d.readInt16LE(r.at + k), first = d.readUInt16LE(r.at), simple = r.kind === 5, id = simple ? first & 511 : first;
      if (id >= AT.objectCount) continue;
      out.push({ ...r, id: `${name}|${simple ? 'simple' : 'obj'}|${r.at}`, scene: name, object: id, actor: this.actor(id), position: [s(2), s(4), s(6)], yaw: simple ? 0 : degrees(s(10)), turns: !simple, args: simple ? [first >> 9] : [d.readUInt16LE(r.at + 14), s(8), s(12)] });
    }
    return out;
  }
  // Places of a stage that are no objects: doors, ways out, warps, points of the paths things follow, and views.
  spots(name) {
    const stage = this.stage(name), d = stage.module.data, paths = this.paths(name);
    return stage.spots.filter(r => r.kind !== 3).map(r => {
      const about = SPOTS[r.kind], path = r.kind === 2 ? paths.find(p => r.index >= p.first && r.index < p.first + p.count) : null;
      return { ...r, id: `${name}|spot|${r.at}`, about, path, position: [0, 2, 4].map(k => d.readInt16LE(r.at + about.place + k)), yaw: about.turn === undefined ? 0 : degrees(d.readInt16LE(r.at + about.turn)) * (about.back ? -1 : 1),
        label: path ? `Path ${path.number + 1}, point ${r.index - path.first + 1}` : r.kind === 10 ? `Way out to ${this.sceneList[d[r.at + 10]] ? STAGES[d[r.at + 10]][0] : 'nowhere'}` : `${about.label} ${r.index + 1}` };
    });
  }
  paths(name) {
    const stage = this.stage(name), d = stage.module.data;
    return stage.spots.filter(r => r.kind === 3).map((r, number) => ({ number, at: r.at, id: `${name}|path|${number}`, first: d.readUInt16LE(r.at), count: d[r.at + 2] }));
  }
  spot(id) { const scene = String(id).split('|')[0], found = this.sceneList.includes(scene) && this.spots(scene).find(o => o.id === id); if (!found) throw new Error('That place is not in the game.'); return found; }
  movement(id) {
    const path = String(id).includes('|spot|') ? this.spot(id).path : null;
    if (path) return { fields: [{ label: 'Direction of the path', ids: [path.id], column: '@direction', type: 'choice', values: [1], options: [[1, 'As made'], [-1, 'The other way']] }], notes: ['What follows this path goes through its points in their order.'] };
    return { fields: [], notes: [] };
  }
  item(id) {
    const scene = String(id).split('|')[0], found = this.sceneList.includes(scene) && this.placed(scene).find(o => o.id === id);
    if (!found) throw new Error('That object is not in the game.');
    return found;
  }
  start(name) { const stage = this.stage(name), r = stage.records.find(x => x.kind === 1), d = stage.module.data; return r ? { at: r.at, position: [2, 4, 6].map(k => d.readInt16LE(r.at + k)), rotation: [0, degrees(d.readInt16LE(r.at + 10)), 0] } : { at: null, position: [0, 0, 0], rotation: [0, 0, 0] }; }

  levels() {
    const scenes = {}, worlds = WORLDS.map(([id, label]) => ({ id, name: label, scenes: [] }));
    this.sceneList.forEach((scene, i) => { const [label, world] = STAGES[i]; worlds.find(w => w.id === world).scenes.push(scene); scenes[scene] = { label, world }; });
    return { game: this.game, disc: { gameId: GAME }, worlds, scenes, surfaces: [], groundTypes: [], cameraTypes: [], palette: [], paletteGroups: [], prefabs: [], worldNames: Object.fromEntries(WORLDS), defaultScene: 'stage-6', characters: CHARACTERS };
  }

  // --- Objects and their models ---
  actor(object) { return this.module(2).data.readUInt16LE(AT.objects - this.module(2).base + object * 2); }
  // The code an object runs is in one of the modules its stage loads; its entry says where it begins.
  home(actor, number) {
    const at = this.word(this.main, AT.actors + actor * 4);
    for (const id of this.loaded(number)) {
      const m = this.module(id), create = this.word(m, at);
      if (create === null || create % 4 || this.word(m, create) === null) continue;
      const first = this.word(m, create) >>> 16, order = this.word(m, at + 4) & 0xffff;
      if ((first === 0xe92d || first === 0xe59f || first === 0xe3a0) && order < 0x188) return { module: m, create };
    }
    return null;
  }
  literal(m, at, op) { return (op & 0x0f7f0000) === 0x051f0000 ? this.word(m, at + 8 + (op & 0x800000 ? 1 : -1) * (op & 0xfff)) : null; }
  // The files a module's objects may load: address of the object's handle -> number of the file.
  handlesOf(m) {
    if (this.handles.has(m.id)) return this.handles.get(m.id);
    const out = new Map();
    for (let i = 0; i + 4 <= m.data.length; i += 4) {
      const op = m.data.readUInt32LE(i);
      if (op >>> 24 !== 0xeb || !HANDLES.has(m.base + i + 8 + ((op & 0xffffff) << 8 >> 6))) continue;
      const got = [null, null];
      for (let k = 4; k <= 16 && k <= i; k += 4) {
        const o = m.data.readUInt32LE(i - k), r = o >>> 12 & 15;
        if (o >>> 24 === 0xeb) break;
        if (r > 1 || got[r] !== null) continue;
        const v = this.literal(m, m.base + i - k, o), turnBy = (o >>> 8 & 15) * 2;
        if (v !== null) got[r] = v; else if (o >>> 20 === 0xe3a) got[r] = ((o & 255) >>> turnBy | (turnBy ? (o & 255) << 32 - turnBy : 0)) >>> 0;
      }
      if (got[0] !== null && got[1] !== null && got[1] < 0x10000) out.set(got[0], got[1]);
    }
    this.handles.set(m.id, out);
    return out;
  }
  // Follows an object's code, its creation first and then what it does, for the files it names, in that order.
  filesOf(m, create, number) {
    const others = this.loaded(number).map(id => this.module(id)), handles = new Map(others.flatMap(o => o === m ? [] : [...this.handlesOf(o)])), files = [], seen = new Set(), data = new Set();
    for (const [at, id] of this.handlesOf(m)) handles.set(at, id);
    const any = at => { if (at === null || at % 4) return null; for (const o of [m, ...others]) { const v = this.word(o, at); if (v !== null) return v; } return null; };
    // a handle, or a table of them, or a table of those
    const take = (v, depth = 0) => {
      if (handles.has(v)) { files.push(handles.get(v)); return; }
      if (depth > 2 || this.word(m, v) === null || v % 4 || data.has(v)) return;
      data.add(v);
      for (let k = 0, miss = 0; k < 24 && miss < 4; k++) { const p = this.word(m, v + k * 4); if (handles.has(p) || p !== null && p % 4 === 0 && this.word(m, p) !== null && this.word(m, p) >>> 16 !== 0xe92d) { take(p, depth + 1); miss = 0; } else miss++; }
    };
    const run = (from, depth, tables) => {
      if (seen.has(from) || depth > 3 || this.word(m, from) === null) return;
      seen.add(from);
      let far = from;
      for (let at = from, n = 0; n < 1500; n++, at += 4) {
        const op = this.word(m, at);
        if (op === null) return;
        const v = this.literal(m, at, op);
        if (v !== null) { take(v); if (tables && v % 4 === 0) tables.push(v); }
        if ((op & 0x0e000000) === 0x0a000000) { const to = at + 8 + ((op & 0xffffff) << 8 >> 6); if (op & 0x01000000) run(to, depth + 1, tables); else if (to > at && to < at + 0x1000) far = Math.max(far, to); }
        if (at >= far && (op === 0xe12fff1e || op >>> 16 === 0xe8bd && op & 0x8000 || op >>> 24 === 0xea)) return;
      }
    };
    const tables = [], code = p => p > 0x2004000 && any(p) !== null;
    run(create, 0, tables);
    // the object's table of actions, whose first makes it ready
    for (const t of tables) { let n = 0; while (n < 48 && code(this.word(m, t + n * 4))) n++; if (n >= 12) for (let k = 0; k < n; k++) run(this.word(m, t + k * 4), 0, null); }
    return [...new Set(files)];
  }
  // The number of a model by its file's name.
  named(name, type = 'bmd') {
    if (!this.names) {
      this.names = new Map();
      for (let i = 0; i < 8; i++) {
        const at = AT.archives + i * 20, first = this.word(this.main, at) & 0xffff, data = this.archive(i), root = 0x18 + data.readUInt32LE(0x14);
        const walk = dir => { const o = root + dir * 8; let p = root + data.readUInt32LE(o), file = data.readUInt16LE(o + 4); for (let n = data[p++]; n; n = data[p++]) { const text = data.toString('latin1', p, p + (n & 127)); p += n & 127; if (n & 128) { walk(data.readUInt16LE(p) & 0xfff); p += 2; } else this.names.set(text, first + file++); } };
        walk(0);
      }
      for (let i = 0; i < AT.fileCount; i++) { const path = this.path(i); if (path.startsWith('data/')) this.names.set(path.split('/').pop(), i); }
    }
    return this.names.get(`${name}.${type}`);
  }
  modelOf(actor, number, param = 0) {
    const home = this.home(actor, number), name = this.actorName(actor), which = name === 'TREE' ? Math.min(param >> 4 & 7, 4) : name === 'PICTURE_GATE' ? param >> 8 & 15 : 0, key = `${actor}:${home?.module.id}:${which}`;
    if (HIDDEN.has(name)) return null;
    if (!this.found.has(key)) {
      const files = home ? this.filesOf(home.module, home.create, number).map(id => ({ id, type: this.typeOf(id) })) : [], low = name.toLowerCase();
      const own = [name === 'TREE' ? TREES[which] : MODELS[name], low, low.replace(/^(ct_mecha|wc_)(\d)/, '$1_obj$2').replace('wc__', 'wc_')].map(n => n && this.named(n)).find(id => id !== undefined), models = files.filter(f => f.type === 'bmd').map(f => f.id);
      const model = own ?? (name === 'PICTURE_GATE' ? models[which] : models[0]);
      this.found.set(key, model === undefined ? null : { model, motion: this.motionFor(model, files.filter(f => f.type === 'bca').map(f => f.id)) });
    }
    return this.found.get(key);
  }
  // Of the motions an object has, one it stands or walks in; those of files are named after their model.
  motionFor(model, motions) {
    const own = this.path(model)?.split('/'), named = motions.map(id => [id, this.path(id)?.split('/').pop() || '']).filter(([id, name]) => !own || name && this.path(id).split('/').slice(0, -1).join() === own.slice(0, -1).join());
    return (named.find(([, name]) => /wait|stay/.test(name)) || named.find(([, name]) => /walk|run|fly|swim|move/.test(name)) || (own ? null : named[0]))?.[0] ?? null;
  }
  // Files have no mark of their own: the name says, or for those in archives the form does.
  typeOf(id) {
    const name = this.path(id);
    if (name) return name.split('.').pop();
    try {
      const d = this.data(id), u = at => d.readUInt32LE(at);
      if (d.length > 0x3c && d[0] < 16 && u(4) > 0 && u(4) < 200 && u(8) < d.length && u(0x10) < d.length && u(0x18) < d.length && u(0x28) < d.length && u(0x24) < 200) return 'bmd';
      if (d.length > 0x18 && u(8) < d.length && u(12) < d.length && u(16) < d.length && u(20) + 0x24 <= d.length && u(8) >= 0x18) return 'bca';
    } catch { /* not a file */ }
    return '';
  }
  modelRef(item) { return this.modelOf(item.actor, this.number(item.scene), item.args[0]) ? `model|${item.scene}|${item.actor}|${item.args[0]}` : null; }
  model(ref) {
    const [kind, name, actor, param] = String(ref).split('|'), stage = this.stage(name), mesh = new Mesh();
    if (kind === 'stage') drawModel(mesh, this.data(stage.model), { size: 1000 });
    else if (kind === 'player') {  // the body, and the head with its cap, which follows the body's bone of that name
      const motion = pose(this.data(this.named('wait', 'bca')));
      const body = this.data(this.named('mario_model')), places = drawModel(mesh, body, { key: 'body', motion });
      drawModel(mesh, this.data(this.named('mario_head_cap')), { key: 'head', matrix: places[15], size: 1 / 2 ** body[0] });
    }
    else if (kind === 'model') {
      const found = this.modelOf(Number(actor), stage.number, Number(param));
      if (!found) throw new Error('That object has no model.');
      const data = this.data(found.model), motion = found.motion === null ? null : this.data(found.motion);
      // a motion for another model has another number of bones
      drawModel(mesh, data, { motion: motion && (motion.length - motion.readUInt32LE(20)) / 0x24 >= data.readUInt32LE(4) ? pose(motion) : null });
    } else throw new Error('That model is not in the game.');
    const built = mesh.build();
    return built.meshes.length ? built : null;
  }
  category(name) {
    if (/^(WARPKUN|PICTURE_GATE|DOKAN|CAMERA|CAMERA_TAG|STAR_CAMERA|DOOR|STAR_GATE|CH_ROOM|CH_SCENE|YAJIRUSI)/.test(name)) return 'markers';
    if (/SOUND|SET_SE|MUGEN_BGM|WATERFALL|ABUKU|HAKIDASI|TATUMAKI|SUIKOMI|KUMO|_TAG$|ENEMY_(SWITCH|CREATE)|HIKARI/.test(name)) return 'effects';
    if (/^(BOMBKING|BATANKING|BOSS_|KURIKING|KING_DONKETU|EYEKUN_BOSS|KOOPA|BIG_SNOWMAN|IWANTE)/.test(name) && name !== 'KOOPA2BG' && name !== 'KOOPA3BG') return 'bosses';
    if (/^(KINOPIO|PEACH|MIP|RACE_|PENGUIN|OWL|MONKEY|C_JUGEM|LUIGI|KANBAN|TATEFUDA|RED_BOMBHEI|DOSSY)/.test(name)) return 'npcs';
    if (/COIN$|^STAR$|SILVER_STAR|STARBASE|STAR_CREATE|LAST_STAR|KINOKO|MARIO_CAP|_KEY$|HEART|FEATHER|SHELL|WATER_RING|HATENA_BLOCK|ITEM_BLOCK|CAP_BLOCK|TREASURE|POWER_UP/.test(name)) return 'items';
    if (/^(KURIBO|NOKONOKO|BOMBHEI|HOLHEI|TERESA$|ICON_TERESA|KILLER|WANWAN|PAKUN|FIREPAKUN|DOSUN|BATAN$|DONKETU|ICE_DONKETU|SANBO|JANGO|GAMAGUCHI|EYEKUN|BIRIKYU|BASABASA|POPOI|SPIDER|TOGEZO|JUGEM|MENBO|HYUHYU|PROPELLER|CHOROPU|HANACHAN|HUWAHUWA|YUREI|PUKUPUKU|BAKUBAKU|SHARK|MORAY|MANTA|SNOW|PIANO|CHAIR|KERONPA|DONGURU|DONKAKU|ONIMASU|GORO|IRONBALL|TORNADO|SHOOT_BOOK|WATERBOMB|FIRERING|OBJ_(RED|BLUE)_FIRE|OBJ_FLAME|KIRAI)/.test(name)) return 'enemies';
    if (/^(TREE|BUTTERFLY|SBIRD|FISH|WAKAME|MC_|HS_|KOOPA[23]BG|BOOKSHELF|OBJ_NUMBER|TD_WATER|TT_WATER|LAVA)/.test(name)) return 'decorations';
    return 'interactive';
  }
  title(item) { const name = this.actorName(item.actor); return LABELS[name] || plain(name); }
  load(name) {
    const stage = this.stage(name), start = this.start(name), land = ground(this.data(stage.ground));
    const objects = this.placed(name).map(item => ({ id: item.id, type: this.actorName(item.actor), variant: item.kind === 5 ? 'Simple object' : 'Object', name: '', label: this.title(item), category: this.category(this.actorName(item.actor)), key: `${item.object}:${item.kind}`,
      transform: { position: item.position, rotation: [0, item.yaw, 0], scale: [1, 1, 1] }, model: this.modelRef(item), note: item.turns ? 'It stands upright: a stage holds only the way it faces.' : 'A simple object: it has a place, and no direction of its own.', stars: item.star ? 1 << item.star - 1 : 0xff, zone: 0 }));
    objects.unshift({ id: `${name}|start|0`, type: 'Mario', variant: '', name: '', label: "Player's start", category: 'markers', key: 'start', transform: { position: start.position, rotation: start.rotation, scale: [1, 1, 1] }, model: `player|${name}`, note: 'Where Play puts the player: the first way into this stage.', stars: 0xff, zone: 0 });
    for (const s of this.spots(name)) objects.push({ id: s.id, type: s.about.label, variant: 'Place', name: '', label: s.label, category: 'markers', key: `spot:${s.kind}`, transform: { position: s.position, rotation: [0, s.yaw, 0], scale: [1, 1, 1] }, model: null, note: 'A place of the stage: it can be moved and changed, not taken out or copied.', stars: s.star ? 1 << s.star - 1 : 0xff, zone: 0 });
    return { game: this.game, scene: name, label: this.label(name), objects, stageModels: [`stage|${name}`], mario: `player|${name}`, sky: '#6b8fd6', start: { position: start.position, rotation: start.rotation },
      collision: { position: Float32Array.from(land.position), codes: Uint32Array.from(land.codes), ground: null }, zones: [{ name, place: null, layer: null }], scenarios: STAGES[stage.number][1] === 'course' ? Array.from({ length: 7 }, (_, i) => ({ number: i + 1, name: '' })) : [] };
  }
  fits(actor, number) { return Boolean(this.home(actor, number)); }
  catalog() {
    if (this.items) return this.items;
    const items = new Map();
    this.sceneList.forEach((scene, number) => {
      for (const item of this.placed(scene)) {
        const key = `${item.object}:${item.kind}`, type = this.actorName(item.actor);
        let entry = items.get(key);
        if (!entry) items.set(key, entry = { key, type, variant: '', label: this.title(item), category: this.category(type), worlds: [], scenes: [], count: 0, model: this.modelRef(item), source: { scene, id: item.id, fresh: true }, scale: [1, 1, 1], note: '', actor: item.actor, star: item.star, search: '' });
        if (entry.star && !item.star) Object.assign(entry, { model: this.modelRef(item), source: { scene, id: item.id, fresh: true }, star: 0 });  // rather one that is there for every star
        entry.count++;
        if (!entry.scenes.includes(scene)) entry.scenes.push(scene);
        const world = STAGES[number][1];
        if (!entry.worlds.includes(world)) entry.worlds.push(world);
      }
    });
    for (const entry of items.values()) {
      const able = STAGES.map(s => s[0]).filter((_, n) => this.fits(entry.actor, n));
      entry.note = able.length === STAGES.length ? 'Works in every stage.' : `Its code is only loaded in: ${able.join(', ')}.`;
      entry.search = `${entry.label} ${entry.type} ${able.length === STAGES.length ? 'everywhere' : able.join(' ')}`.toLowerCase();
      delete entry.actor; delete entry.star;
    }
    const order = CATEGORIES.map(c => c.id);
    return this.items = { version: 1, categories: CATEGORIES, items: [...items.values()].sort((a, b) => order.indexOf(a.category) - order.indexOf(b.category) || a.label.localeCompare(b.label)) };
  }

  // The 10 DS skyboxes (high nibble of stage header byte +24), plus 0 for none.
  skies() {
    return [[0, 'None (black)'], [1, 'Bob-omb sky'], [2, 'Clouds (Whomp\'s / Rainbow)'], [3, 'Jolly Roger sky'], [4, 'Snow mountains'], [5, 'Haunted sky'], [6, 'Desert sky'], [7, 'Flaming sky (Lava)'], [8, 'Wet-Dry sky'], [9, 'Dark World sky'], [10, 'Bowser in the Sky']].map(([id, label]) => ({ id: String(id), label }));
  }
  // The program's numbers, of the players and of the pace of things; they hold in every stage of the cartridge.
  physics() { return program.fields(); }
  // What a mode or the randomizer can work on (see challenge.js). An object's size is not kept anywhere.
  get sizes() { return false; }
  knobs(project) {
    const fields = new Map(program.fields().map(f => [f.name, f]));
    return Object.entries(program.GROUPS).flatMap(([kind, names]) => names.map(name => { const f = fields.get(name); return { at: { physics: name, index: 0 }, column: name, kind, value: project.physics?.[name]?.[0] ?? f.values[0], min: f.min, max: f.max, name: f.label, what: 'value', like: `player|${kind}` }; })).concat(this.paths(this.known(project.base)).filter(p => p.count > 1).map(p => ({ at: { edit: p.id }, column: '@direction', kind: 'direction', value: project.edits?.[p.id]?.values?.['@direction'] ?? 1, name: `Path ${p.number + 1}`, what: 'direction', like: p.id })));
  }
  // Which of the game's objects count as moving ground (1) and as enemies (2) for their pace.
  kinds() {
    const moves = i => i >= 27 && i <= 160 || i >= 170 && i <= 175 || i >= 292 && i <= 295 || [192, 193, 311, 313].includes(i);
    return Array.from({ length: AT.objectCount }, (_, i) => { const name = this.actorName(i), group = this.category(name); return /SHUTTER|SWITCH|_MIZU|PEACH|CASKET/.test(name) ? 0 : group === 'enemies' || group === 'bosses' ? 2 : group === 'interactive' && moves(i) ? 1 : 0; });
  }
  // --- Tables: music, texts ---
  tableList(scene) { this.number(scene); return [{ group: this.label(scene), path: `${scene}/music`, label: 'Music' }, { group: 'Whole game', path: 'texts/all', label: 'Signs, conversations and names' }]; }
  gameTable(path) {
    const done = (columns, rows) => ({ path, key: ['#'], columns, rows });
    if (path === 'texts/all') return done([{ name: 'text', type: 'text', long: true }], this.lines());
    const [scene, name] = String(path).split('/');
    if (name !== 'music') throw new Error('That table is not in the game.');
    const at = AT.songs + this.number(scene) * 3;
    return done([int('song', 0, 255, { options: [[255, 'None (or the one before goes on)'], ...this.songs()] })], [{ at, song: this.main.data[at - this.main.base] }]);
  }
  songs() {
    if (this.songs_) return this.songs_;
    const s = this.cart.file('data/sound_data.sdat'), names = s.readUInt32LE(0x10), list = names + s.readUInt32LE(names + 8), out = [];
    for (let i = 0; i < s.readUInt32LE(list); i++) { const at = s.readUInt32LE(list + 4 + i * 4); if (at) { const name = s.toString('latin1', names + at, s.indexOf(0, names + at)).replace(/^NCS_BGM_/, ''); out.push([i, SONGS[name] || `${name.charAt(0)}${name.slice(1).toLowerCase()}`]); } }
    return this.songs_ = out;
  }
  lines() {
    const d = this.words ||= this.cart.file(WORDS), text = 0x28 + d.readUInt32LE(0x24);
    return this.lines_ ||= Array.from({ length: d.readUInt16LE(0x28) }, (_, i) => ({ text: texts.readLetters(texts.DS, d, text + d.readUInt32LE(0x30 + i * 8)) }));
  }
  // The file of texts with some of them changed ({ index: text }).
  said(changes) {
    this.lines();
    const d = this.words, info = d.readUInt32LE(0x24), head = Buffer.from(d.subarray(0, 0x28 + info)), start = 0x28 + info, parts = [], size = d.readUInt32LE(0x20 + info + 4);
    let end = 0;
    this.lines_.forEach((line, i) => {
      const letters = texts.writeLetters(texts.DS, changes.get(i) ?? line.text);
      if (changes.has(i)) { const entry = 0x30 + i * 8, lines = changes.get(i).split('\n'); head[entry + 6] = Math.max(1, Math.min(255, lines.length)); head.writeUInt16LE(Math.max(d.readUInt16LE(entry + 4), Math.min(240, Math.max(...lines.map(l => l.length)) * 7)), entry + 4); }
      head.writeUInt32LE(end, 0x30 + i * 8); parts.push(letters); end += letters.length;
    });
    const pad = Buffer.alloc((32 - (end + 8) % 32) % 32), rest = d.subarray(0x20 + info + size), out = Buffer.concat([head, ...parts, pad, rest]);
    out.writeUInt32LE(end + pad.length + 8, 0x20 + info + 4); out.writeUInt32LE(d.readUInt32LE(8) + out.length - d.length, 8);
    return out;
  }
  sceneOf(id) { return String(id).split('|')[0]; }
  free(o) { return !/WANWAN|CREATE|SWITCH|_TAG$|GENERATOR/.test(o.type || ''); }
  alike(a, b) { return a.variant === b.variant && a.stars === b.stars; }  // of one list: it takes the other's place

  // --- Properties ---
  properties(id) {
    if (String(id).includes('|start|')) return { columns: [] };
    if (String(id).includes('|spot|')) {
      const { about, at } = this.spot(id), d = this.stage(String(id).split('|')[0]).module.data;
      return { path: id, columns: about.fields.map(([label, where, bytes, kind], i) => ({ name: `Obj_arg${i}`, type: 'int', min: 0, max: bytes === 2 ? 65535 : 255, value: bytes === 2 ? d.readUInt16LE(at + where) : d[at + where], label, fixed: false, ...kind && { options: STAGES.map((s, n) => [n, s[0]]) } })) };
    }
    const item = this.item(id), columns = item.kind === 5 ? [{ name: 'Obj_arg0', type: 'int', min: 0, max: 127, value: item.args[0], label: 'Parameter', fixed: false }]
      : [[0, 65535, 'Parameter 1'], [-32768, 32767, 'Parameter 2 (or lean forward)'], [-32768, 32767, 'Parameter 3 (or lean sideways)']].map(([min, max, label], i) => ({ name: `Obj_arg${i}`, type: 'int', min, max, value: item.args[i], label, fixed: false }));
    columns.push({ name: 'Obj_arg_star', type: 'int', min: 0, max: 7, value: item.star, label: 'Only for star (0: always)', fixed: false });
    return { path: id, columns };
  }
  settled(item, values = {}) {
    const args = [...item.args], columns = this.properties(item.id).columns;
    let star = item.star;
    for (const [name, value] of Object.entries(values)) {
      const column = columns.find(c => c.name === name);
      if (!column || !Number.isInteger(value) || value < column.min || value > column.max) throw new Error(`${name} of ${this.title(item)} cannot be ${value}.`);
      if (name === 'Obj_arg_star') star = value; else args[Number(name.slice(-1))] = value;
    }
    return { args, star };
  }

  // --- Export ---
  // The edited ROM. play: { star, character } starts it in the stage.
  build(project, { play = null } = {}) {
    const name = this.known(project.base), stage = this.stage(name), m = stage.module, overlay = this.cart.overlays[m.id], data = Buffer.from(m.data), items = new Map(this.placed(name).map(o => [o.id, o])), fresh = [], gone = [], reversed = [];
    const upright = (turn, what) => { if (Math.abs(turn[0]) > 1 || Math.abs(turn[2]) > 1) throw new Error(`${what} can only stand upright.`); return binary(turn[1]); };
    const record = (item, t, args, what) => {
      const out = Buffer.alloc(item.size);
      if (item.kind === 5) out.writeUInt16LE(item.object | args[0] << 9, 0);  // its direction is not kept anywhere
      else { out.writeUInt16LE(item.object, 0); out.writeInt16LE(args[1], 8); out.writeInt16LE(upright(t.rotation, what), 10); out.writeInt16LE(args[2], 12); out.writeUInt16LE(args[0], 14); }
      t.position.forEach((v, i) => out.writeInt16LE(s16(v, what), 2 + i * 2));
      return out;
    };
    for (const [id, edit] of Object.entries(project.edits || {})) {
      if (id === `${name}|start|0`) {
        const { at } = this.start(name);
        if (edit.removed || at === null) throw new Error("The player's start cannot be removed.");
        edit.transform.position.forEach((v, i) => data.writeInt16LE(s16(v, "The player's start"), at + 2 + i * 2)); data.writeInt16LE(upright(edit.transform.rotation, "The player's start"), at + 10);
        continue;
      }
      if (id.startsWith(`${name}|path|`)) { if (edit.values?.['@direction'] === -1) reversed.push(Number(id.split('|')[2])); continue; }
      if (id.startsWith(`${name}|spot|`)) {
        const s = this.spot(id), t = edit.transform, columns = this.properties(id).columns;
        if (edit.removed) throw new Error(`${s.label} cannot be taken out: the stage needs it.`);
        if (t) t.position.forEach((v, i) => data.writeInt16LE(s16(v, s.label), s.at + s.about.place + i * 2));
        if (t && s.about.turn !== undefined && Math.abs(t.rotation[1] - s.yaw) > 5e-3) data.writeInt16LE(upright(t.rotation.map((v, i) => i === 1 && s.about.back ? -v : v), s.label), s.at + s.about.turn);
        for (const [key, value] of Object.entries(edit.values || {})) {
          const i = Number(key.slice(7)), c = columns.find(x => x.name === key), field = s.about.fields[i];
          if (!c || !Number.isInteger(value) || value < c.min || value > c.max) throw new Error(`${key} of ${s.label} cannot be ${value}.`);
          if (field[2] === 2) data.writeUInt16LE(value, s.at + field[1]); else data[s.at + field[1]] = value;
        }
        continue;
      }
      const item = items.get(id);
      if (!item) throw new Error(`${id} is not part of ${name}.`);
      if (edit.removed) { gone.push(item); continue; }
      const { args, star } = this.settled(item, edit.values), line = record(item, edit.transform || { position: item.position, rotation: [0, item.yaw, 0] }, args, this.title(item));
      if (star === item.star) line.copy(data, item.at); else { gone.push(item); fresh.push({ kind: item.kind, star, table: item.table, line }); }
    }
    // the other way along a path: its points in the other order, once they are where the level has them
    const points = stage.spots.filter(s => s.kind === 2);
    for (const n of reversed) {
      const path = this.paths(name)[n], some = path ? points.slice(path.first, path.first + path.count) : [], was = some.map(p => Buffer.from(data.subarray(p.at, p.at + 6))).reverse();
      some.forEach((p, i) => was[i].copy(data, p.at));
    }
    for (const add of project.added || []) {
      if (String(add.source.id).includes('|spot|')) throw new Error(`${add.label || 'A place of the stage'} cannot be copied.`);
      const source = this.item(add.source.id), what = add.label || this.title(source), { args, star } = this.settled(source, add.values);
      if (!this.fits(source.actor, stage.number)) throw new Error(`${what} cannot be in ${this.label(name)}: its code is not loaded there. The Object library says where it can be.`);
      // a stage with rooms lists its objects by room: it joins those of its nearest neighbour
      const near = [...items.values()].map(o => [Math.hypot(...o.position.map((v, i) => v - add.transform.position[i])), o.table]).sort((a, b) => a[0] - b[0])[0];
      fresh.push({ kind: source.kind, star, table: near?.[1] || stage.tables[0], line: record(source, add.transform, args, what) });
    }
    // a new one takes the place of one taken out of the same list, for some stages have no room to grow
    for (const f of [...fresh]) { const i = gone.findIndex(o => o.kind === f.kind && o.star === f.star && o.table === f.table); if (i >= 0) { f.line.copy(data, gone[i].at); gone.splice(i, 1); fresh.splice(fresh.indexOf(f), 1); } }
    // what is taken out closes up its list; the later ones first, so that the places of the others stay right
    for (const item of gone.sort((a, b) => b.at - a.at)) { const count = data[item.holder + 1], from = data.readUInt32LE(item.holder + 4) - m.base; data.copy(data, item.at, item.at + item.size, from + count * item.size); data[item.holder + 1] = count - 1; }
    const parts = [data, Buffer.alloc(overlay.bss)];
    let end = data.length + overlay.bss;
    const append = part => { const at = end, pad = Buffer.alloc((4 - part.length % 4) % 4); parts.push(part, pad); end += part.length + pad.length; return at + m.base; };
    for (const table of stage.tables) {
      const lists = new Map();
      for (const f of fresh.filter(x => x.table === table)) { const key = f.kind | f.star << 5; lists.set(key, [...lists.get(key) || [], f.line]); }
      if (!lists.size) continue;
      const entries = [Buffer.from(data.subarray(table.list, table.list + table.count * 8))];
      for (const [key, lines] of lists) for (let i = 0; i < lines.length; i += 255) { const some = lines.slice(i, i + 255), entry = Buffer.alloc(8); entry[0] = key; entry[1] = some.length; entry.writeUInt32LE(append(Buffer.concat(some)), 4); entries.push(entry); }
      const head = Buffer.alloc(8);
      head.writeUInt16LE(entries.length - 1 + table.count, 0); head.writeUInt32LE(append(Buffer.concat(entries)), 4);
      data.writeUInt32LE(append(head), table.holder);
    }
    const room = FIGHTS.includes(stage.number) ? this.cart.overlays[60].base : ROOM;
    if (m.base + end > room && fresh.length) throw new Error(`${this.label(name)} has no room for that many new objects (${m.base + end - room} bytes too many). Each one you delete makes room for one like it.`);
    if (project.sky !== undefined && project.sky !== '') {
      const sky = Number(project.sky);
      if (!Number.isInteger(sky) || sky < 0 || sky > 10) throw new Error(`There is no sky called ${project.sky}.`);
      data[stage.at + 24] = (data[stage.at + 24] & 0x0f) | (sky << 4);
    }
    const overlays = new Map([[m.id, Buffer.concat(parts)]]), code = this.module(2), fps60 = this.word(this.main, 0x2010bc8) !== 0xe590109c, changed = program.patches(project.physics, this.kinds(), address => this.word(code, address), { fps60 });
    if (changed.players.length) { const all = Buffer.from(code.data); for (const [address, value] of changed.players) all.writeUInt32LE(value, address - code.base); overlays.set(2, Buffer.concat([all, Buffer.alloc(this.cart.overlays[2].bss)])); }
    const said = new Map(), bytes = new Map();
    for (const { path, table, row, value } of changesOf(project.tables, path => this.gameTable(path))) {
      if (path === 'texts/all') { texts.writeLetters(texts.DS, value); said.set(row, value); continue; }
      const { at } = table.rows[row], from = at & ~3, now = bytes.get(from) ?? this.word(this.main, from), shift = (at & 3) * 8;
      bytes.set(from, (now & ~(255 << shift) | value << shift) >>> 0);
    }
    const livesPatch = Number.isInteger(project.lives) && project.lives >= 1 && project.lives <= 99 && this.word(this.main, 0x20290c4) === 0xe3a00004 ? [[0x20290c4, (0xe3a00000 | project.lives) >>> 0]] : [];
    const boot = play || project.retry || project.unlockCaps ? this.opening(stage.number, { ...(play || { star: 1, character: 'Mario' }), unlockCaps: Boolean(project.unlockCaps) }) : [];
    return this.cart.write({ overlays, files: new Map(said.size ? [[WORDS, this.said(said)]] : []), program: [...bytes, ...livesPatch, ...changed.program, ...boot] });
  }
  // The start of the game goes straight to a stage, in the place of a hidden combination of buttons that erases what was saved.
  opening(number, { star, character, unlockCaps = false }) {
    const who = Math.max(0, CHARACTERS.indexOf(character)), value = (register, v) => (0xe3a00000 | register << 12 | v) >>> 0, act = Number.isInteger(star) && star >= 1 && star <= 7 ? star : 1;
    // the saved game says it is one, that the opening was seen, that all are free to play, and who plays
    // bit 17 (0x20000) of [AT.save + 8] is the Red Switch (? blocks) flag set by HATENA_SWITCH in overlay 85
    const saved = [0x30303038, unlockCaps ? 0x20287 : 0x287, AT.save];
    const lines = [{ load: 0, from: 2 }, { load: 1, from: 0 }, 0xe5801000, { load: 1, from: 1 }, 0xe5801008, value(1, who), 0xe5c01041, value(0, number), value(1, 0), AT.startFile, value(0, number), value(1, 0), value(2, act), value(3, 0), AT.startStage, 'leave'];
    const pool = AT.spare + lines.length * 4;
    const out = lines.map((op, i) => { const at = AT.spare + i * 4; return [at, op.load !== undefined ? (0xe59f0000 | op.load << 12 | pool + op.from * 4 - at - 8) >>> 0 : op === 'leave' ? branch(at, AT.leave) : op === AT.startFile || op === AT.startStage ? branch(at, op, true) : op]; });
    return [[AT.boot, branch(AT.boot, AT.spare)], [AT.keys, branch(AT.keys, AT.leave)], ...out, ...saved.map((v, i) => [pool + i * 4, v])];
  }
  links(scene, project = {}) {
    const lines = [], edits = project.edits || {};
    const stage = this.stage(scene), ptsAll = stage.spots.filter(s => s.kind === 2);
    for (const p of this.paths(scene)) {
      const pts = ptsAll.slice(p.first, p.first + p.count).map(s => {
        const id = `${scene}|spot|2|${s.at}`;
        return edits[id]?.transform?.position || s.position;
      });
      if (pts.length >= 2) lines.push({ color: 0x38bdf8, mode: 'strip', opacity: 0.9, points: pts });
    }
    return { lines, nextFreeSwitch: {}, stats: { switchGroups: 0, railCount: lines.length } };
  }
  file(project) { return { name: `${String(project.name).replace(/[^\w -]+/g, '').trim() || 'level'}.nds`, data: this.build(project) }; }
}
module.exports = { Sm64ds, STAGES, CHARACTERS };
