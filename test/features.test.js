'use strict';
// Unit tests for challenge modes, reproducible randomizer, tables, texts, game physics/speed patches,
// custom models + SM64 collision, and pak.readPak.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), os = require('os'), path = require('path');
const challenge = require('../challenge');
const { changesOf, int } = require('../tables');
const texts = require('../texts');
const sm64Code = require('../sm64-code');
const sm64dsCode = require('../sm64ds-code');
const sunshineCode = require('../sunshine-code');
const { Own, standing, resized, columns, told } = require('../own');
const sm64Own = require('../sm64-own');
const pak = require('../pak');
const dolphin = require('../dolphin');
const { luaMod, luaPack } = require('../sm64-coop');

// --- Challenge modes & reproducible randomizer ---
function fakeLib() {
  const objects = [
    { id: 'stage|obj|0', type: 'Kuribo', category: 'enemies', label: 'Goomba', key: 'obj:Kuribo', transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } },
    { id: 'stage|obj|1', type: 'Kuribo', category: 'enemies', label: 'Goomba 2', key: 'obj:Kuribo', transform: { position: [500, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } },
    { id: 'stage|obj|2', type: 'Coin', category: 'items', label: 'Coin', key: 'obj:Coin', transform: { position: [100, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } },
    { id: 'stage|obj|3', type: 'KinokoOneUp', category: 'items', label: '1-Up Mushroom', key: 'obj:KinokoOneUp', transform: { position: [200, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } },
    { id: 'stage|plat|0', type: 'RailMoveObj', category: 'interactive', label: 'Platform', key: 'obj:RailMoveObj', transform: { position: [0, 100, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } },
  ];
  return {
    load: () => ({ scene: 'TestStage', objects }),
    platform: o => o.type === 'RailMoveObj',
    knobs: () => [
      { at: { edit: 'stage|rail|0' }, column: 'point_arg0', kind: 'platform', value: 10, whole: true, min: 1, max: 100, name: 'Platform', what: 'speed', like: 'stage|rail|0', owners: ['stage|plat|0'] },
      { at: { edit: 'stage|rail|0' }, column: '@direction', kind: 'direction', value: 1, name: 'Platform', what: 'direction', like: 'stage|rail|0', owners: ['stage|plat|0'] },
      { at: { edit: 'stage|plat|0' }, column: 'RotateSpeed', kind: 'spin', value: 50, whole: true, min: -500, max: 500, signed: true, name: 'Platform', what: 'spin', like: 'stage|plat|0' },
      { at: { physics: 'gravity', index: 0 }, column: 'gravity', kind: 'gravity', value: 4, min: 0.5, max: 20, name: 'Gravity', what: 'value', like: 'player|gravity' },
    ],
  };
}

test('challenge: deterministic roll and share-code roundtrip', () => {
  assert.strictEqual(challenge.roll('seed-42', 'obj', 'speed'), challenge.roll('seed-42', 'obj', 'speed'));
  assert.notStrictEqual(challenge.roll('seed-42', 'obj', 'speed'), challenge.roll('seed-43', 'obj', 'speed'));
  const ch = challenge.clean({
    modes: { platforms: 3, reverse: true, gravity: 0.5, noCoins: true },
    random: { seed: 'sweet-fast', level: 'hard', what: ['platforms', 'spins', 'direction'] },
    locked: ['stage|obj|0'],
    rules: { 'stage|plat|0': { RotateSpeed: [10, 200] } },
  });
  const code = challenge.toCode('galaxy', 'BeltConveyerExGalaxy', ch);
  assert.ok(code.startsWith('MLC1-'));
  const back = challenge.fromCode(code);
  assert.strictEqual(back.game, 'galaxy');
  assert.strictEqual(back.base, 'BeltConveyerExGalaxy');
  assert.deepStrictEqual(back.challenge, ch);
  assert.throws(() => challenge.fromCode('INVALID-CODE'), /code/i);
});

test('challenge: modes, locks, direction reversal, and reproducible randomizer', () => {
  const lib = fakeLib();
  const base = { format: 'sms-world', game: 'galaxy', name: 'Test', base: 'TestStage', edits: {}, added: [], physics: {} };
  // Modes: 3x platform speed, reverse direction, reverse spin, 0.5x gravity, noCoins, locked enemy stays
  const m = challenge.apply({ ...base, challenge: { modes: { platforms: 3, reverse: true, reverseSpins: true, gravity: 0.5, noCoins: true, noEnemies: true }, locked: ['stage|obj|0'] } }, lib);
  assert.strictEqual(m.project.edits['stage|rail|0'].values.point_arg0, 30);
  assert.strictEqual(m.project.edits['stage|rail|0'].values['@direction'], -1);
  assert.strictEqual(m.project.edits['stage|plat|0'].values.RotateSpeed, -50);
  assert.strictEqual(m.project.physics.gravity[0], 2);
  assert.strictEqual(m.project.edits['stage|obj|2'].removed, true);
  assert.strictEqual(m.project.edits['stage|obj|0'], undefined); // locked!
  assert.strictEqual(m.project.edits['stage|obj|1'].removed, true);

  // Reproducible randomizer: same seed -> identical output
  const r1 = challenge.apply({ ...base, challenge: { random: { seed: 'repro-1', level: 'chaos', what: ['platforms', 'spins', 'direction', 'player', 'size', 'place'] } } }, lib);
  const r2 = challenge.apply({ ...base, challenge: { random: { seed: 'repro-1', level: 'chaos', what: ['platforms', 'spins', 'direction', 'player', 'size', 'place'] } } }, lib);
  assert.deepStrictEqual(r1.project, r2.project);
  assert.ok(r1.changes.length > 0);
  const off = challenge.offers(base, lib);
  assert.ok(off.modes.find(x => x.id === 'platforms').count === 1);
  assert.ok(off.modes.find(x => x.id === 'noCoins').count === 1);
});

// --- Tables validation ---
test('tables: changesOf validates bounds, fixed columns, and changed cells', () => {
  const table = { path: 'stage/music', columns: [int('song', 0, 50), int('id', 0, 10, { fixed: true }), { name: 'text', type: 'text' }], rows: [{ song: 5, id: 1, text: 'Hi' }] };
  const changes = changesOf({ 'stage/music': { 0: { song: 12, text: 'Hello' } } }, () => table);
  assert.strictEqual(changes.length, 2);
  assert.strictEqual(changes[0].value, 12);
  assert.strictEqual(changesOf({ 'stage/music': { 0: { song: 5 } } }, () => table).length, 0);
  assert.throws(() => changesOf({ 'stage/music': { 0: { id: 2 } } }, () => table), /no id to change/);
  assert.throws(() => changesOf({ 'stage/music': { 0: { song: 99 } } }, () => table), /cannot be 99/);
  assert.throws(() => changesOf({ 'stage/music': { 0: { song: 1.5 } } }, () => table), /cannot be 1.5/);
});

// --- Texts encoding/decoding ---
test('texts: N64 and DS letter tables roundtrip with control tokens', () => {
  const n64 = texts.writeLetters(texts.N64, 'Hello [A]!\n100%');
  assert.strictEqual(texts.readLetters(texts.N64, n64, 0), 'Hello [A]!\n100%');
  const ds = texts.writeLetters(texts.DS, 'Star 1[#FE02]!');
  assert.strictEqual(texts.readLetters(texts.DS, ds, 0), 'Star 1[#FE02]!');
  assert.strictEqual(texts.bankLine('It’s “ok” [#1A05000001]'), 'It\'s "ok" \x1a\x05\x00\x00\x01');
  assert.throws(() => texts.writeLetters(texts.N64, '€'), /no letter/);
});

// --- SM64 and SM64 DS code patches ---
test('sm64-code: fields and binary patches for physics and pace', () => {
  const fields = sm64Code.fields();
  assert.ok(fields.some(f => f.name === 'jump'));
  assert.ok(fields.some(f => f.name === 'groundPace'));
  const rom = Buffer.alloc(0x800000);
  // Pace routine patches (no LUI dependency)
  const pacePatches = sm64Code.patches(rom, { groundPace: { 0: 3 }, enemyPace: { 0: 0.5 } });
  assert.ok(pacePatches.length > 20);
  assert.strictEqual(sm64Code.patches(rom, {}).length, 0);
  assert.throws(() => sm64Code.patches(rom, { groundPace: { 0: 99 } }), /cannot be/);
  // Refuses wrong ROM program word for physics numbers
  assert.throws(() => sm64Code.patches(rom, { jump: { 0: 60 } }), /not as expected/);
});

test('sm64ds-code: fields and ARM patches for physics and pace', () => {
  const fields = sm64dsCode.fields();
  assert.ok(fields.some(f => f.name === 'gravity'));
  assert.ok(fields.some(f => f.name === 'groundPace'));
  const kinds = new Uint8Array(600);
  kinds[10] = 1; kinds[20] = 2;
  const res = sm64dsCode.patches({ gravity: { 0: 0.5 }, groundPace: { 0: 2 }, enemyPace: { 0: 0.5 } }, kinds, () => 0);
  assert.ok(res.program.length > 10);
  // 60 FPS ROM halves gravity constant per frame (128 instead of 256)
  const res60 = sm64dsCode.patches({ gravity: { 0: 0.5 } }, kinds, () => 0, { fps60: true });
  assert.ok(res60.program.some(([, w]) => w === ((-64) >>> 0)));
  // form: 'line' accepts any ARM barrel-shifter encoding of the expected immediate (e.g. 0xe3a00a3e == 62 * 4096)
  const bf = sm64dsCode.patches({ backflip: { 0: 80 } }, kinds, () => 0xe3a00a3e);
  assert.strictEqual(bf.players.length, 1);
  assert.deepStrictEqual(sm64dsCode.patches({}, kinds, () => 0), { program: [], players: [] });
  assert.throws(() => sm64dsCode.patches({ enemyPace: { 0: 50 } }, kinds, () => 0), /cannot be/);
});

// --- Sunshine .prm and .ral patching ---
test('sunshine-code: reads and patches .prm numbers and .ral rail speeds', () => {
  // Build a minimal valid Sunshine .prm binary: 1 entry ('mJumpForce', f32 = 42.0)
  const name = Buffer.from('mJumpForce');
  const prm = Buffer.alloc(4 + 8 + name.length + 4);
  prm.writeUInt32BE(1, 0);
  prm.writeUInt16BE(0, 4); // hash
  prm.writeUInt16BE(name.length, 6);
  name.copy(prm, 8);
  prm.writeUInt32BE(4, 8 + name.length);
  prm.writeFloatBE(42, 12 + name.length);

  // Build a minimal .ral binary: 1 graph header (12 bytes) + zero terminator (12 bytes) + 1 node (0x44 bytes) + name
  const railName = Buffer.from('LiftRail\0');
  const nodeAt = 24, nameAt = nodeAt + 0x44;
  const ral = Buffer.alloc(nameAt + railName.length);
  ral.writeUInt32BE(1, 0);      // count
  ral.writeUInt32BE(nameAt, 4); // name offset
  ral.writeUInt32BE(nodeAt, 8); // points offset
  ral.writeUInt32BE(0x800, nodeAt + 8);  // WAITS flag
  ral.writeUInt16BE(30, nodeAt + 12);    // wait
  ral.writeUInt16BE(10, nodeAt + 14);    // speed
  railName.copy(ral, nameAt);

  const common = new Map([['mario/jump.prm', prm]]);
  const stage = new Map([['map/scene.ral', ral]]);
  const fields = sunshineCode.fields({ common, stage, types: [] });
  const jumpField = fields.find(f => f.name === 'mario/jump.prm|mJumpForce');
  const railSpeed = fields.find(f => f.name === 'rail|LiftRail|0|speed');
  const railWait = fields.find(f => f.name === 'rail|LiftRail|0|wait');
  assert.ok(jumpField && railSpeed && railWait);
  assert.strictEqual(jumpField.kind, 'jump');
  assert.strictEqual(railSpeed.kind, 'platform');
  assert.strictEqual(railWait.kind, 'wait');
  const out = sunshineCode.files({ physics: { [jumpField.name]: { 0: 84 }, [railSpeed.name]: { 0: 30 }, [railWait.name]: { 0: 5 } } }, fields, { common, stage, rail: ral });
  assert.strictEqual(out['map/params/mario/jump.prm'].readFloatBE(12 + name.length), 84);
  assert.strictEqual(out['map/scene.ral'].readUInt16BE(nodeAt + 14), 30);
  assert.strictEqual(out['map/scene.ral'].readUInt16BE(nodeAt + 12), 5);
});

// --- Own models & SM64 display list + collision ---
test('own & sm64-own: store, pack/unpack, standing transform, display list and ground', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'own-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const own = new Own({ folder: dir, launcher: '' });
  const payload = Buffer.from(JSON.stringify({ label: 'Cube', parts: [] }));
  const id = own.put(payload);
  assert.strictEqual(own.get(id).toString(), payload.toString());
  const proj = { added: [{ source: { id: `own|${id}` } }] };
  assert.deepStrictEqual(Own.named(proj), [id]);
  const packed = own.pack(proj);
  assert.strictEqual(packed.ownFiles[id], payload.toString('base64'));
  fs.rmSync(path.join(dir, id));
  const unpacked = own.unpack(packed);
  assert.strictEqual(unpacked.ownFiles, undefined);
  assert.strictEqual(own.get(id).toString(), payload.toString());

  assert.strictEqual(columns().length, 3);
  assert.deepStrictEqual(told({ Obj_arg0: 1, Obj_arg1: 200, Obj_arg2: 2 }), { solid: true, size: 2, ground: 2 });
  assert.throws(() => told({ Obj_arg1: 0 }), /cannot be 0/);

  const pic = { width: 2, height: 2, rgba: new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]) };
  assert.strictEqual(resized(pic, 4, 4).rgba.length, 64);

  const tris = [{ picture: 0, cutout: false, corners: [{ p: [0, 0, 0], uv: [0, 0], c: [1, 1, 1] }, { p: [100, 0, 0], uv: [1, 0], c: [1, 1, 1] }, { p: [0, 0, 100], uv: [0, 1], c: [1, 1, 1] }] }];
  const moved = standing(tris, [0, 90, 0], 2);
  assert.ok(Math.abs(moved[0].corners[1].p[2] + 200) < 1e-3);

  let cursor = 0;
  const add = buf => { const at = 0x0e000000 + cursor; cursor += buf.length + (8 - buf.length % 8) % 8; return at; };
  const geo = sm64Own.model(moved, [pic], add);
  assert.ok(geo >= 0x0e000000 && cursor > 2048);
  assert.strictEqual(sm64Own.behaviour().length, 16);
  const col = sm64Own.ground(moved, [10, 20, 30], 1);
  assert.strictEqual(col.count, 1);
  assert.strictEqual(col.data.readInt16BE(0), 0x40);
  assert.throws(() => sm64Own.ground(moved, [32760, 0, 0], 0), /outside the course/);
});

// --- pak.readPak ---
test('pak: readPak reads single files from a Nebula store', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pak-read-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const at = path.join(dir, 'game.pak'), fd = fs.openSync(at, 'w+');
  const body = Buffer.from('hello-galaxy');
  fs.writeSync(fd, body, 0, body.length, 64);
  pak.writeIndex(fd, 64 + body.length, {
    version: 9, id: Buffer.from('RMGE01\0\0'),
    root: { name: '', flags: 1, children: [{ name: 'UsEnglish', flags: 1, children: [{ name: 'message.bmg', flags: 0, at: 64, size: body.length }] }] },
  });
  fs.closeSync(fd);
  const found = pak.readPak(at, ['UsEnglish/message.bmg', 'missing.bin']);
  assert.strictEqual(found.get('UsEnglish/message.bmg').toString(), 'hello-galaxy');
  assert.strictEqual(found.has('missing.bin'), false);
});

// --- Dolphin 60 FPS profile ---
test('dolphin: profile enables cheats, PAL60, and writes verified 60 FPS Gecko code', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dolphin-60-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  dolphin.profile(dir, null, 'GMSP01');
  const ini = fs.readFileSync(path.join(dir, 'Config', 'Dolphin.ini'), 'utf8');
  assert.match(ini, /EnableCheats = True/);
  assert.match(ini, /PAL60 = True/);
  const gecko = fs.readFileSync(path.join(dir, 'GameSettings', 'GMSP01.ini'), 'utf8');
  assert.match(gecko, /\$60FPS/);
  assert.match(gecko, /0440DD10 3F800000/);
  // Existing profile with EnableCheats = False is upgraded
  fs.writeFileSync(path.join(dir, 'Config', 'Dolphin.ini'), '[Core]\nEnableCheats = False\n');
  dolphin.profile(dir, null, 'GMSE01');
  const upgraded = fs.readFileSync(path.join(dir, 'Config', 'Dolphin.ini'), 'utf8');
  assert.match(upgraded, /EnableCheats = True/);
  assert.match(upgraded, /PAL60 = True/);
  assert.match(fs.readFileSync(path.join(dir, 'GameSettings', 'GMSE01.ini'), 'utf8'), /044167B8 3F800000/);
});

test('dolphin: livesPatch finds and patches starting lives instruction', () => {
  const dol = Buffer.alloc(0x200);
  dol.writeUInt32BE(0x100, 0);        // section 0 file offset
  dol.writeUInt32BE(0x8028f800, 72);  // section 0 mem address
  dol.writeUInt32BE(0x40, 144);       // section 0 size
  dol.writeUInt32BE(0x40820008, 0x114);
  dol.writeUInt32BE(0x38a00004, 0x118);
  dol.writeUInt32BE(0x3c800004, 0x11c);
  const p = dolphin.livesPatch(dol, 15);
  assert.strictEqual(p.length, 1);
  assert.strictEqual(p[0].at, 0x8028f818);
  assert.strictEqual(p[0].value, 0x38a0000f);
  assert.strictEqual(dolphin.livesPatch(dol, 0).length, 0);
});

test('sm64-coop: generates valid Lua mod for sm64coopdx with warp, physics, lives, retry, caps, and added objects', () => {
  const fakeSm64 = {
    known: s => s,
    scene: () => ({ number: 9, index: 1 }),
    placed: () => [{ id: 'bob-1|obj|0', position: [100, 200, 300] }],
    item: () => ({ model: 0xc0, behaviour: 0x1300472c, param: 0x00010000, acts: 0x1f }),
    behaviour: () => 'bhvGoomba',
    settled: (item) => ({ param: item.param, acts: item.acts }),
  };
  const lua = luaMod(fakeSm64, {
    name: 'Fast Bob-omb', base: 'bob-1',
    edits: { 'bob-1|obj|0': { transform: { position: [150, 250, 350], rotation: [0, 90, 0], scale: [1, 1, 1] } } },
    added: [{ source: { id: 'bob-1|obj|99' }, transform: { position: [500, 100, -200], rotation: [0, 45, 0], scale: [1, 1, 1] } }],
    physics: { jump: { 0: 63 }, gravity: { 0: 2 }, runSpeed: { 0: 48 } },
    lives: 10, retry: true, unlockCaps: true,
  }, { star: 2 });
  assert.match(lua, /TARGET_LEVEL = 9/);
  assert.match(lua, /TARGET_ACT = 2/);
  assert.match(lua, /START_LIVES = 10/);
  assert.match(lua, /RETRY_ON_GAMEOVER = true/);
  assert.match(lua, /UNLOCK_CAPS = true/);
  assert.match(lua, /SAVE_FLAG_HAVE_WING_CAP/);
  assert.match(lua, /"id_bhvGoomba",E_MODEL_GOOMBA,500,100,-200/);
  assert.match(lua, /ensure_live_box/);
  assert.match(lua, /PLAT_PACE/);
  assert.match(lua, /mod_storage_save\("live_pose"/);
  assert.match(lua, /spawn_non_sync_object/);
  assert.match(lua, /JUMP_SCALE = 1\.5000/);
  assert.match(lua, /GRAV_SCALE = 0\.5000/);
  assert.match(lua, /warp_to_level\(TARGET_LEVEL, TARGET_AREA, TARGET_ACT\)/);
});

test('galaxy: volumeMesh builds translucent 3D cube, sphere and cylinder volumes', () => {
  const { volumeMesh } = require('../galaxy');
  const cube = volumeMesh('gravity', 'cube', false);
  assert.strictEqual(cube.meshes.length, 1);
  assert.strictEqual(cube.meshes[0].translucent, true);
  assert.strictEqual(cube.meshes[0].doubleSided, true);
  assert.strictEqual(cube.meshes[0].index.length, 36); // 6 faces * 2 tris * 3 verts
  assert.deepStrictEqual(cube.bounds.min, [-500, 0, -500]);
  assert.deepStrictEqual(cube.bounds.max, [500, 1000, 500]);
  const centeredCube = volumeMesh('camera', 'cube', true);
  assert.deepStrictEqual(centeredCube.bounds.min, [-500, -500, -500]);
  assert.deepStrictEqual(centeredCube.bounds.max, [500, 500, 500]);
  const sphere = volumeMesh('gravity', 'sphere', true);
  assert.strictEqual(sphere.meshes[0].index.length, 10 * 16 * 6);
  const cyl = volumeMesh('area', 'cylinder', false);
  assert.strictEqual(cyl.meshes[0].index.length, 18 * 12);
});

test('sm64ds: opening sets Red Switch flag bit 0x20000 when unlockCaps is enabled', () => {
  const { Sm64ds } = require('../sm64ds');
  const off = Sm64ds.prototype.opening.call({}, 6, { star: 1, character: 'Mario', unlockCaps: false });
  const on = Sm64ds.prototype.opening.call({}, 6, { star: 1, character: 'Mario', unlockCaps: true });
  assert.ok(off.some(([, v]) => v === 0x287));
  assert.ok(on.some(([, v]) => v === 0x20287));
});

test('server: Live Sync bridges UDP pose packets to SSE stream and forwards commands', async t => {
  const dgram = require('dgram'), http = require('http');
  const { createApp, settings } = require('../server');
  const port = 18790;
  const app = createApp({ ...settings(), port });
  await new Promise(r => app.listen(port, '127.0.0.1', r));
  t.after(() => app.close());

  const sender = dgram.createSocket('udp4');
  t.after(() => sender.close());
  await new Promise(r => sender.bind(0, '127.0.0.1', r));

  // Connect SSE client and send a UDP pose packet
  const gotPose = new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/live/stream' }, res => {
      let buf = '';
      res.on('data', chunk => {
        buf += chunk.toString('utf8');
        const m = /data: (\{.*\})/.exec(buf);
        if (m) { req.destroy(); resolve(JSON.parse(m[1])); }
      });
    });
    req.on('error', reject);
    setTimeout(() => sender.send(Buffer.from('P HeavensDoorGalaxy 123.50 45.00 -67.25 0.00 90.00 0.00\n'), port + 1, '127.0.0.1'), 50);
  });
  const pose = await gotPose;
  assert.strictEqual(pose.stage, 'HeavensDoorGalaxy');
  assert.deepStrictEqual(pose.position, [123.5, 45, -67.25]);

  // Verify POST /api/live/cmd delivers UDP command back to sender's port
  const gotCmd = new Promise(resolve => sender.once('message', msg => resolve(msg.toString('utf8').trim())));
  await new Promise((resolve, reject) => {
    const body = JSON.stringify({ cmd: 'tp 10 20 30' });
    const req = http.request({ host: '127.0.0.1', port, path: '/api/live/cmd', method: 'POST', headers: { 'Content-Type': 'application/json', 'x-level-editor': '1', 'Content-Length': Buffer.byteLength(body) } }, res => { res.resume(); res.on('end', resolve); });
    req.on('error', reject);
    req.end(body);
  });
  assert.strictEqual(await gotCmd, 'tp 10 20 30');
});

test('live: gdbPacket computes valid RSP checksum', () => {
  const { gdbPacket } = require('../live');
  assert.strictEqual(gdbPacket('m209a47c,4'), '$m209a47c,4#97');
});

test('sm64ds-port: buildLvlm encodes valid LVLM v1 sections for moved/added objects and skybox', () => {
  const { buildLvlm } = require('../sm64ds-port');
  const tbl = {};
  const fakeDs = {
    known: s => s,
    stage: () => ({ number: 6, tables: [tbl] }),
    placed: () => [{ id: 'stage-6|0|0', kind: 0, object: 42, size: 16, table: tbl, star: 0, position: [100, 200, 300], yaw: 0, args: [0, 0, 0] }],
    item: () => ({ kind: 5, object: 10, size: 8, star: 0, args: [3] }),
    settled: item => ({ args: item.args, star: item.star }),
  };
  const res = buildLvlm(fakeDs, {
    base: 'stage-6',
    edits: { 'stage-6|0|0': { transform: { position: [500, 600, 700], rotation: [0, 90, 0], scale: [1, 1, 1] } } },
    added: [{ source: { id: 'stage-6|5|1' }, transform: { position: [10, 20, 30], rotation: [0, 0, 0], scale: [1, 1, 1] } }],
    sky: '4',
  });
  assert.strictEqual(res.sections, 3);
  assert.strictEqual(res.data.toString('ascii', 0, 4), 'LVLM');
  assert.strictEqual(res.data[4], 1); // version
  assert.strictEqual(res.data[5], 6); // level 6
  assert.strictEqual(res.data.readUInt16LE(6), 3); // 3 sections
});

test('sm64ds-60: every change keeps its length, lands in the added code, and only courses turn 60 Hz on', () => {
  const { build, enable } = require('../sm64ds-60'), cave = 0x20000000, { code, changes } = build(cave);
  assert.ok(code.length < 8192);
  const spans = changes.map(c => [c.at, c.at + c.was.length]).sort((a, b) => a[0] - b[0]);
  spans.forEach((s, i) => assert.ok(!i || s[0] >= spans[i - 1][1], 'two changes overlap'));
  let courses = 0, off = 0;
  for (const c of changes) {
    assert.strictEqual(c.now.length, c.was.length);
    assert.ok(!c.now.equals(c.was));
    if (c.was.length < 5) continue;
    const at = c.at + 5 + c.now.readInt32LE(1) - cave;
    assert.ok([0xe8, 0xe9].includes(c.now[0]) && at >= 16 && at < code.length && at % 16 === 0);
    if (c.was[0] !== 0xc7) continue;
    // mov word [flags], on; mov dword [divider], n; ret
    assert.strictEqual(code.readUInt32LE(at + 3), cave);
    if (code[at + 7]) { courses++; assert.strictEqual(code.readUInt32LE(at + 15), 1); } else { off++; assert.strictEqual(code.readUInt32LE(at + 15), c.was.readUInt32LE(6)); }
  }
  assert.deepStrictEqual([courses, off], [4, 21]);
  assert.strictEqual(enable(path.join(os.tmpdir(), 'no-such-live-mem.exe')).on, false);
  assert.strictEqual(require('../sm64ds-port').runningGame(), 'walk_window.exe'); // by name until Play opens one
});

test('sm64ds-60: objects without half steps take whole ones every other tick, at the pace of their kind', () => {
  const { table, SMOOTH } = require('../sm64ds-60'), kinds = []; kinds[29] = 1; kinds[200] = 2;
  const t = table({ kinds, ground: 0.5, enemy: 1.5 }), at = id => t.readUInt16LE(id * 2);
  assert.strictEqual(t.length, 720);
  for (const id of Object.keys(SMOOTH)) assert.strictEqual(at(id), 256, `object ${id} runs every tick`);
  for (const id of [3, 334, 335, 346]) assert.strictEqual(at(id), 256, `${id} is not part of the course`);
  assert.deepStrictEqual([at(29), at(200), at(276)], [0x8000 | 64, 0x8000 | 192, 0x8000 | 128]);
  // At 30 Hz only the paces count, and only what they need is changed.
  const slow = table({ kinds, ground: 3, logic60: false }), { build } = require('../sm64ds-60'), rush = build(0x20000000, { kinds, ground: 3, logic60: false });
  assert.deepStrictEqual([29, 191, 200, 288].map(id => slow.readUInt16LE(id * 2)), [768, 256, 256, 256]);
  assert.strictEqual(rush.changes.length, 1);
  // A second turn in one tick first takes the object off the lists of shadows and of what can be hit, or they never end.
  for (const code of [rush.code, build(0x20000000).code]) for (const list of ['38f5e111', '14d3e111']) assert.ok(code.includes(Buffer.from(`a1${list}`, 'hex')) && code.includes(Buffer.from(`a3${list}`, 'hex')));
  assert.strictEqual(build(0x20000000, { kinds, ground: 0.5, logic60: false }).changes.length, 3); // shadows stay over skipped turns
  assert.strictEqual(table({ enemy: 1000, kinds }).readUInt16LE(400), 0xffff); // never spills into the whole-step bit
});

// --- Prefabs / obstacle templates ---
test('prefabs: save relative to centroid, list, instantiate at anchor, delete', () => {
  const prefabs = require('../prefabs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mle-prefab-'));
  try {
    const saved = prefabs.savePrefab(tmp, 'galaxy', 'Jump Trio', [
      { id: 's|o|0', type: 'Block', label: 'Block A', category: 'interactive', transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } },
      { id: 's|o|1', type: 'Block', label: 'Block B', category: 'interactive', transform: { position: [200, 100, 0], rotation: [0, 90, 0], scale: [1, 2, 1] }, values: { Obj_arg0: 3 } },
    ]);
    assert.strictEqual(saved.count, 2);
    assert.deepStrictEqual(saved.items[0].offset, [-100, -50, 0]);
    assert.deepStrictEqual(saved.items[1].offset, [100, 50, 0]);
    const list = prefabs.listPrefabs(tmp, 'galaxy');
    assert.strictEqual(list.length, 1);
    const placed = prefabs.instantiatePrefab(list[0], [1000, 500, 200], { zone: 'TestZone' });
    assert.strictEqual(placed.length, 2);
    assert.deepStrictEqual(placed[0].transform.position, [900, 450, 200]);
    assert.deepStrictEqual(placed[1].transform.position, [1100, 550, 200]);
    assert.strictEqual(placed[1].values.Obj_arg0, 3);
    assert.strictEqual(placed[0].zone, 'TestZone');
    prefabs.deletePrefab(tmp, 'galaxy', saved.file);
    assert.strictEqual(prefabs.listPrefabs(tmp, 'galaxy').length, 0);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

// --- Pre-Play Validator ---
test('validator: detects Galaxy orphan switch & missing rail, SM64 s16 OOB, DS overflow, Sunshine bad scale', () => {
  const { validateStage } = require('../validator');
  const fakeGx = {
    load: () => ({
      zones: [{ name: 'Z1' }],
      objects: [
        { id: 'o1', label: 'Door', table: 'objinfo', zoneName: 'Z1', name: 'Door', model: 'obj', transform: { position: [0, 0, 0], scale: [1, 1, 1] }, row: { SW_APPEAR: 5, CommonPath_ID: 42 } },
        { id: 'o2', label: 'Button', table: 'objinfo', zoneName: 'Z1', name: 'Button', model: 'obj', transform: { position: [0, 0, 0], scale: [1, 1, 1] }, row: { SW_A: 7 } },
        { id: 'o3', label: 'Lift', table: 'objinfo', zoneName: 'Z1', name: 'Lift', model: 'obj', transform: { position: [0, 0, 0], scale: [1, 1, 1] }, row: { SW_APPEAR: 7 } },
      ],
    }),
    rails: () => new Map(),
  };
  // what the game itself has is not the project's fault, however odd
  const untouched = validateStage('galaxy', fakeGx, { base: 'Z1', edits: {}, added: [] });
  assert.deepStrictEqual([untouched.ok, untouched.warnings.length], [true, 0]);
  // but a switch whose only button was removed is
  assert.ok(validateStage('galaxy', fakeGx, { base: 'Z1', edits: { o2: { removed: true } }, added: [] }).warnings.some(w => w.code === 'orphan-switch' && w.objectId === 'o3'));
  const gxReport = validateStage('galaxy', fakeGx, { base: 'Z1', edits: { o1: { values: { SW_APPEAR: 6, CommonPath_ID: 43 } } }, added: [] });
  assert.strictEqual(gxReport.ok, false);
  assert.ok(gxReport.errors.some(e => e.code === 'missing-rail'));
  assert.ok(gxReport.warnings.some(w => w.code === 'orphan-switch'));

  const sm64Rep = validateStage('sm64', {}, { base: 'bob-1', edits: { 'bob-1|obj|0': { transform: { position: [40000, 0, 0] } } }, added: [] });
  assert.strictEqual(sm64Rep.ok, false);
  assert.ok(sm64Rep.errors.some(e => e.code === 's16-overflow'));

  const dsRep = validateStage('sm64ds', { stage: () => ({ number: 1 }), load: () => ({}), roomLeft: () => 8 }, { base: 'stage-1', edits: {}, added: [{ uid: 'a1', label: 'Goomba', transform: { position: [0, 0, 0] } }] });
  assert.strictEqual(dsRep.ok, false);
  assert.ok(dsRep.errors.some(e => e.code === 'overlay-full'));

  const smsRep = validateStage('sunshine', {}, { base: 'dolpic0', edits: { '0': { transform: { position: [0, 0, 0], scale: [1, 0, 1] } } }, added: [] });
  assert.ok(smsRep.warnings.some(w => w.code === 'bad-scale'));
});

// --- SM64 Live Object Move & Multi-stage Pack Export ---
test('sm64-coop: luaMod supports live object move (kind 4/5) and luaPack builds multi-stage script', () => {
  const fakeSm64 = {
    known: s => s,
    scene: s => ({ number: s.startsWith('bob') ? 9 : 24, index: 1, level: {} }),
    placed: () => [{ id: 'bob-1|obj|0', position: [100, 200, 300], behaviour: 1, model: 1 }],
    item: () => ({ scene: 'bob-1', behaviour: 1, model: 1, param: 0, acts: 0x1f }),
    behaviour: () => 'bhvGoomba',
    settled: () => ({ param: 0, acts: 0x1f }),
  };
  const lua = luaMod(fakeSm64, { base: 'bob-1', name: 'Bob', edits: {}, added: [] });
  assert.ok(lua.includes('pending_orig'));
  assert.ok(lua.includes('kind == 4'));
  assert.ok(lua.includes('kind == 5'));

  const pack = luaPack(fakeSm64, [
    { base: 'bob-1', name: 'Bob Stage', edits: { 'bob-1|obj|0': { removed: true } }, added: [] },
    { base: 'wf-1', name: 'WF Stage', edits: {}, added: [] },
  ], { name: 'My Campaign' });
  assert.ok(pack.includes('-- name: My Campaign'));
  assert.ok(pack.includes(`[${9 * 16 + 1}]`));
  assert.ok(pack.includes(`[${24 * 16 + 1}]`));
});

test('pack: exportGalaxyPack merges patches and files from multiple stages into one Nebula mod', () => {
  const { exportPack } = require('../pack');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mle-pack-'));
  try {
    const fakeLib = {
      gameId: 'RMGE01',
      buildMod(project, folder) {
        fs.mkdirSync(path.join(folder, 'layers/base/patches/StageData'), { recursive: true });
        fs.writeFileSync(path.join(folder, 'luma.json'), JSON.stringify({ format: '1.0', layers: [{ name: 'base' }] }));
        fs.writeFileSync(path.join(folder, `layers/base/patches/StageData/${project.base}.json`), JSON.stringify({ patch: 1, key: ['#'], set: [{ where: { '#': 0 }, values: { pos_x: 1 } }] }));
        return { id: project.base, folder, tables: 1, numbers: 0, left: [], brought: 0 };
      },
    };
    const outDir = path.join(tmp, 'merged');
    const res = exportPack({ game: 'galaxy', projects: [{ base: 'StageA', name: 'A' }, { base: 'StageB', name: 'B' }], lib: fakeLib, outDir, name: 'Test Pack' });
    assert.strictEqual(res.stages, 2);
    assert.strictEqual(res.tables, 2);
    assert.ok(fs.existsSync(path.join(outDir, 'luma.json')));
    assert.ok(fs.existsSync(path.join(outDir, 'layers/base/patches/StageData/StageA.json')));
    assert.ok(fs.existsSync(path.join(outDir, 'layers/base/patches/StageData/StageB.json')));
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

// --- RL Batch & Curriculum Generator ---
test('batch: generates deterministic random variants and linear curriculum with manifest.json', () => {
  const { generateBatch } = require('../batch');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mle-batch-'));
  try {
    const base = { format: 'sms-world', game: 'galaxy', name: 'Test', base: 'TestStage', edits: {}, added: [], physics: {} };
    const r = generateBatch({ input: base, outDir: path.join(tmp, 'rand'), kind: 'random', count: 3, seedPrefix: 'exp', level: 'hard', lib: fakeLib() });
    assert.strictEqual(r.count, 3);
    const mRand = JSON.parse(fs.readFileSync(r.manifestFile, 'utf8'));
    assert.strictEqual(mRand.format, 'mle-rl-batch');
    assert.strictEqual(mRand.variants[0].id, 'exp-001');
    assert.ok(mRand.variants[0].changes > 0);

    const c = generateBatch({ input: base, outDir: path.join(tmp, 'curr'), kind: 'curriculum', count: 4, curriculumMode: 'platforms', from: 1.0, to: 2.5, lib: fakeLib() });
    const mCurr = JSON.parse(fs.readFileSync(c.manifestFile, 'utf8'));
    assert.strictEqual(mCurr.variants.length, 4);
    assert.strictEqual(mCurr.variants[0].params.modes.platforms, 1);
    assert.strictEqual(mCurr.variants[3].params.modes.platforms, 2.5);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

// --- page.js patch verification against real sms-launcher world-editor.js ---
test('page: editorScript patches launcher world-editor.js cleanly if present', t => {
  const src = path.join(__dirname, '..', '.local', 'sms-launcher-src', 'src', 'world-editor.js');
  if (!fs.existsSync(src)) return t.skip('local sms-launcher-src not present');
  const { editorScript } = require('../page');
  const patched = editorScript(fs.readFileSync(src, 'utf8'));
  assert.ok(patched.includes('function setLines(groups)'));
  assert.ok(patched.includes('liveMoveObject'));
  assert.ok(patched.includes('moveNode(id, pos, rot)'));
  assert.ok(patched.includes("$('world-save-copy')") && patched.includes('project.name = name;  // undo'));
});

// --- Orbit integration: playerPhysicsSummary + port default ---
test('stage-data: playerPhysicsSummary computes gravity/jump/run ratios across games', () => {
  const { playerPhysicsSummary } = require('../stage-data');
  assert.deepStrictEqual(playerPhysicsSummary({}, 'sm64', { physics: {} }), {});
  assert.deepStrictEqual(
    playerPhysicsSummary({}, 'sm64', { physics: { gravity: { 0: 2 }, jump: { 0: 63 }, runSpeed: { 0: 48 } } }),
    { gravityScale: 0.5, jumpScale: 1.5, runScale: 1.5 },
  );
  assert.deepStrictEqual(
    playerPhysicsSummary({}, 'sm64ds', { physics: { gravity: { 0: 0.5 }, jump: { 0: 84 }, runMario: { 0: 18 } } }),
    { gravityScale: 0.5, jumpScale: 2, runScale: 0.5 },
  );
  const gxLib = { facts: { physics: [{ name: 'mGravityJumping', values: [0.8] }, { name: 'mJumpHeight', values: [20] }, { name: 'mWalkSpeed', values: [10] }] } };
  assert.deepStrictEqual(
    playerPhysicsSummary(gxLib, 'galaxy', { physics: { mGravityJumping: { 0: 0.4 }, mJumpHeight: { 0: 30 }, mWalkSpeed: { 0: 15 } } }),
    { gravityScale: 0.5, jumpScale: 1.5, runScale: 1.5 },
  );
});

test('server: default port is 8770 to avoid conflict with orbit-rl-lab on 8765', () => {
  const { settings } = require('../server');
  assert.strictEqual(settings().port, 8770);
});

// --- Sim-to-real validation bridge (eval-bridge.js) ---
test('eval-bridge: parses Galaxy & SM64 full telemetry, maps Orbit keys, computes Wilson CI', () => {
  const { parseGalaxyTelemetry, parseSm64Telemetry, keysToController, wilson, GALAXY_BUTTONS, SM64_BUTTONS } = require('../eval-bridge');
  const gxText = 'P HeavensDoorGalaxy 1 2 3 0 90 0\nT HeavensDoorGalaxy 1 42 10.50 20.00 -30.25 1.00 -2.00 3.00 0.00 -1.00 0.00 0.00 90.00 0.00 1 4 12 0 1 100.00 200.00 300.00 1.00 0.00 0.00 0.00 1.00 0.00 0.00 0.00 1.00\n';
  const gx = parseGalaxyTelemetry(gxText);
  assert.strictEqual(gx.stage, 'HeavensDoorGalaxy');
  assert.strictEqual(gx.frame, 42);
  assert.deepStrictEqual(gx.position, [10.5, 20, -30.25]);
  assert.deepStrictEqual(gx.velocity, [1, -2, 3]);
  assert.deepStrictEqual(gx.gravity, [0, -1, 0]);
  assert.strictEqual(gx.grounded, true);
  assert.strictEqual(gx.health, null); // honestly absent in smg_game.dll
  assert.strictEqual(gx.lives, 4);
  assert.strictEqual(gx.coins, 12);
  assert.strictEqual(gx.complete, true);
  assert.strictEqual(gx.dead, false);
  assert.strictEqual(gx.readonly, true);

  const sm64 = parseSm64Telemetry('eval_state=T 9-1 2 100 100 200 300 5 -10 2 0 -1 0 0 180 0 0 4 7 0 0 50 150 250 0.00 0.00 1.00 8\n');
  assert.strictEqual(sm64.stage, '9-1');
  assert.strictEqual(sm64.health, 8);
  assert.strictEqual(sm64.grounded, false);
  assert.deepStrictEqual(sm64.camera.dir, [0, 0, 1]);

  const gCtrl = keysToController(['w', 'd', 'space', 'e'], 'galaxy');
  assert.ok(Math.abs(gCtrl.stickX - Math.SQRT1_2) < 1e-6);
  assert.ok(Math.abs(gCtrl.stickY - Math.SQRT1_2) < 1e-6);
  assert.strictEqual(gCtrl.buttons, GALAXY_BUTTONS.space);
  assert.strictEqual(gCtrl.shake, true);

  const sCtrl = keysToController(['w', 'space', 'shift'], 'sm64');
  assert.strictEqual(sCtrl.stickY, 1);
  assert.strictEqual(sCtrl.buttons, SM64_BUTTONS.space | SM64_BUTTONS.shift);

  const [lo, hi] = wilson(30, 32);
  assert.ok(lo > 0.78 && lo < 0.85 && hi > 0.96 && hi <= 1);
});

test('server: /api/eval/* serves telemetry, forwards virtual input, and blocks cheat commands in eval mode', async t => {
  const dgram = require('dgram'), http = require('http');
  const { createApp, settings } = require('../server');
  const port = 18794;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mle-eval-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const app = createApp({ ...settings(), home, port });
  await new Promise(r => app.listen(port, '127.0.0.1', r));
  t.after(() => app.close());

  const sender = dgram.createSocket('udp4');
  t.after(() => sender.close());
  await new Promise(r => sender.bind(0, '127.0.0.1', r));

  const post = (urlPath, body) => new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, method: 'POST', headers: { 'Content-Type': 'application/json', 'x-level-editor': '1', 'Content-Length': Buffer.byteLength(data) } }, res => {
      let buf = '';
      res.on('data', c => { buf += c; });
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(buf) }));
    });
    req.on('error', reject);
    req.end(data);
  });
  const get = urlPath => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: urlPath }, res => {
      let buf = '';
      res.on('data', c => { buf += c; });
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(buf) }));
    }).on('error', reject);
  });

  // Send a full T telemetry packet via UDP
  const pkt = 'P TestGalaxy 1 2 3 0 0 0\nT TestGalaxy 1 9 10 20 30 1 2 3 0 -1 0 0 45 0 1 4 5 0 0 0 100 200 1 0 0 0 1 0 0 0 1\n';
  await new Promise(r => sender.send(Buffer.from(pkt), port + 1, '127.0.0.1', r));
  await new Promise(r => setTimeout(r, 40));

  const st = await get('/api/eval/state?game=galaxy');
  assert.strictEqual(st.status, 200);
  assert.strictEqual(st.json.stage, 'TestGalaxy');
  assert.strictEqual(st.json.capabilities.inputInject, true);

  // Enable pure read-only eval mode -> cheat command must return 403
  assert.strictEqual((await post('/api/eval/mode', { active: true, game: 'galaxy' })).status, 200);
  const blocked = await post('/api/live/cmd', { game: 'galaxy', cmd: 'tp 0 0 0' });
  assert.strictEqual(blocked.status, 403);

  // Action succeeds & emits inp command over UDP
  const gotInp = new Promise(resolve => sender.on('message', msg => { const s = msg.toString('utf8').trim(); if (s.startsWith('inp ')) resolve(s); }));
  const act = await post('/api/eval/action', { game: 'galaxy', action: ['w', 'space'] });
  assert.strictEqual(act.status, 200);
  assert.ok((await gotInp).startsWith('inp 0.000 1.000 1 '));

  // Disable eval mode -> cheat commands allowed again
  await post('/api/eval/mode', { active: false, game: 'galaxy' });
  assert.strictEqual((await post('/api/live/cmd', { game: 'galaxy', cmd: 'tp 0 0 0' })).status, 200);
});

test('eval-bridge: direction keys never press the controller button of the same name', () => {
  const { keysToController, GALAXY_BUTTONS, SM64_BUTTONS } = require('../eval-bridge');
  for (const game of ['galaxy', 'sm64']) for (const key of ['w', 'a', 's', 'd', 'up', 'down', 'left', 'right']) {
    const made = keysToController([key], game);
    assert.strictEqual(made.buttons, 0, `${game} ${key}`);
    assert.strictEqual(Math.abs(made.stickX) + Math.abs(made.stickY), 1);
  }
  assert.strictEqual(keysToController(['a', 'space'], 'sm64').buttons, SM64_BUTTONS.space);
  // named as buttons, they still are buttons
  assert.strictEqual(keysToController({ stick: [0, 0], buttons: ['a', 'left'] }, 'galaxy').buttons, GALAXY_BUTTONS.a | GALAXY_BUTTONS.left);
});

// live_mem.exe played by a script: a running sm64coopdx whose mailbox is always found.
const fakeMemory = (t, answers) => {
  const childProcess = require('child_process'), { EventEmitter } = require('events'), real = childProcess.spawn;
  let asked = 0, most = 0;
  childProcess.spawn = () => {
    const proc = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), exitCode: null, killed: false, kill() { this.killed = true; } });
    proc.stdin = { write(line) { if (line === 'quit\n') return; most = Math.max(most, ++asked); setTimeout(() => { asked--; proc.stdout.emit('data', Buffer.from(`${answers(line.trim())}\n`)); }, 5); } };
    return proc;
  };
  delete require.cache[require.resolve('../live')];
  const { createLiveBridge } = require('../live');
  childProcess.spawn = real;
  t.after(() => { delete require.cache[require.resolve('../live')]; });
  return { createLiveBridge, most: () => most };
};

test('eval-bridge: SM64 gives full telemetry with no stream open and the mailbox found, while commands are sent', async t => {
  const { createEvalBridge } = require('../eval-bridge');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mle-eval-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.writeFileSync(path.join(home, 'live_mem.exe'), '');
  fs.mkdirSync(path.join(home, 'play-sm64coopdx/sav'), { recursive: true });
  fs.writeFileSync(path.join(home, 'play-sm64coopdx/sav/level-editor.sav'), '[storage]\nlive_pose=9 1 1.0 2.0 3.0 0.0\neval_state=T 9-1 1 5 1.00 2.00 3.00 0.00 0.00 0.00 0 -1 0 0.00 0.00 0.00 1 4 0 0 1 1.00 2.00 3.00 0.00 0.00 1.00 8\n');
  const magic = Buffer.alloc(12);
  [13579.25, -24680.5, 31415.75].forEach((v, i) => magic.writeFloatLE(v, i * 4));
  // as in the game: the place is there for drawing first, and the numbers the Lua code reads come after it
  const box = Buffer.alloc(0x800);
  for (const at of [0, 0xc, 0x23c]) magic.copy(box, at);
  const written = [];
  const memory = fakeMemory(t, line => {
    const [verb, , offset, last] = line.split(' ');
    if (verb === 'swrite') { written.push(parseInt(offset, 16)); return 'OK'; }
    if (verb === 'scan') return 'OK 1000';
    return `OK ${box.toString('hex', parseInt(offset, 16), parseInt(offset, 16) + Number(last))}`;
  });
  const live = memory.createLiveBridge({ home, port: 18796 });
  t.after(() => live.close());
  const bridge = createEvalBridge(live);
  const first = await bridge.getState('sm64');
  assert.strictEqual(first.health, 8);
  assert.strictEqual(first.complete, true);
  assert.deepStrictEqual(first.position, [1, 2, 3]);
  // polling and commands share one helper program, one question at a time
  for (let i = 0; i < 10; i++) {
    const [sent, state] = await Promise.all([bridge.sendAction('sm64', ['w']), bridge.getState('sm64')]);
    assert.strictEqual(sent.ok, true);
    assert.strictEqual(state.health, 8);
    await new Promise(r => setTimeout(r, 15));
  }
  assert.deepStrictEqual(written, Array(10).fill(0x23c + 0xc));
  assert.strictEqual(memory.most(), 1);
});

test('eval-bridge: Galaxy says so when its level was started without Eval mode', async t => {
  const { createEvalBridge } = require('../eval-bridge'), { createLiveBridge } = require('../live');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mle-eval-')), mod = path.join(home, 'play/data/mods/level-x'), data = path.join(home, 'play/data/mod-data/level-x');
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  for (const dir of [mod, data]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(data, 'live_pose.txt'), 'P X 1 2 3 0 0 0\n');
  const live = createLiveBridge({ home, port: 18798 });
  t.after(() => live.close());
  const bridge = createEvalBridge(live);
  fs.writeFileSync(path.join(mod, 'luma.json'), '{}');
  assert.strictEqual((await bridge.setMode(true, 'galaxy')).refused, true);
  assert.strictEqual((await bridge.sendAction('galaxy', ['w'])).refused, true);
  assert.strictEqual(bridge.isEvalActive(), false);
  fs.writeFileSync(path.join(mod, 'luma.json'), JSON.stringify({ permissions: [{ name: 'input.inject', why: 'x' }] }));
  assert.strictEqual((await bridge.setMode(true, 'galaxy')).active, true);
  // commands the game has not read yet are not lost to the next one
  await bridge.resetStage('galaxy', { stage: 'X' });
  await bridge.sendAction('galaxy', ['w']);
  await bridge.sendAction('galaxy', ['a']);
  assert.strictEqual(fs.readFileSync(path.join(data, 'live_cmd.txt'), 'utf8'), 'eval 1\nreset X 1\ninp -1.000 0.000 0 0 6\n');
});

test('page: Play in game passes the Eval box on for Galaxy', () => {
  assert.match(fs.readFileSync(path.join(__dirname, '../page.js'), 'utf8'), /id="gx-eval" type="checkbox"/);
  assert.match(fs.readFileSync(path.join(__dirname, '../public/shim.js'), 'utf8'), /wanted === 'galaxy' && document\.getElementById\('gx-eval'\)\.checked/);
});
