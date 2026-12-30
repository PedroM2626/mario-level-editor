'use strict';
// Portable tests: made-up tables and stages, no game files.
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const { bcsv, writeBcsv, hash, hex, matrix, angles, apply, product, toWorld, toLocal, kcl } = require('../formats');
const { Galaxy, modId } = require('../galaxy');
const wire = require('../public/wire.js');
const { findings } = require('../play');
const { createApp } = require('../server');
const { Galaxy2, writeNumber } = require('../galaxy2');
const start2 = require('../galaxy2-start'), dolphin = require('../dolphin');
const { split } = require('../overlay');
const { changes } = require('../stage-data');
const pak = require('../pak');

const KIND = { int: [0, 4], float: [2, 4], short: [4, 2], byte: [5, 1], text: [6, 4] };
function table(columns, rows) {
  let size = 0;
  const fields = columns.map(([name, type, mask = 0xffffffff, shift = 0]) => { const at = size; size += KIND[type][1]; return { name, kind: KIND[type][0], at, mask, shift }; });
  size = Math.ceil(size / 4) * 4;
  const data = 16 + fields.length * 12, strings = [], out = Buffer.alloc(data + rows.length * size);
  let used = 0;
  out.writeUInt32BE(rows.length, 0); out.writeUInt32BE(fields.length, 4); out.writeUInt32BE(data, 8); out.writeUInt32BE(size, 12);
  fields.forEach((f, i) => { const at = 16 + i * 12; out.writeUInt32BE(hash(f.name), at); out.writeUInt32BE(f.mask, at + 4); out.writeUInt16BE(f.at, at + 8); out[at + 10] = f.shift; out[at + 11] = f.kind; });
  rows.forEach((row, r) => fields.forEach((f, i) => {
    const at = data + r * size + f.at, v = row[i];
    if (f.kind === 2) out.writeFloatBE(v, at); else if (f.kind === 4) out.writeInt16BE(v, at); else if (f.kind === 5) out[at] = v & 255;
    else if (f.kind === 6) { out.writeUInt32BE(used, at); const s = Buffer.from(`${v}\0`); strings.push(s); used += s.length; } else out.writeInt32BE(v, at);
  }));
  return Buffer.concat([out, ...strings]);
}
const names = list => Object.fromEntries(list.map(n => [hex(hash(n)), n]));

test('tables: every kind of cell, and columns with no known name', () => {
  const { columns, rows } = bcsv(table([['l_id', 'int'], ['pos_x', 'float'], ['SW_A', 'short'], ['PlayerLight0ColorR', 'byte'], ['Fix', 'byte'], ['name', 'text'], ['Unknown', 'int', 0xf0, 4]], [[7, 1.5, -1, 200, -2, 'Kuribo', 0x50]]), names(['l_id', 'pos_x', 'SW_A', 'PlayerLight0ColorR', 'Fix', 'name']));
  assert.deepStrictEqual(rows, [{ l_id: 7, pos_x: 1.5, SW_A: -1, PlayerLight0ColorR: 200, Fix: -2, name: 'Kuribo', [`#${hex(hash('Unknown'))}`]: 5 }]);
  assert.deepStrictEqual([columns[2].min, columns[2].max, columns[6].max], [-32768, 65535, 15]);
  assert.throws(() => bcsv(Buffer.from('not a table, too short to be one')));
});

test('turns: angles give back the same turn, also straight up', () => {
  for (const turn of [[0, 0, 0], [10, 20, 30], [-170, 60, 95], [33, 90, 0], [12, -90, 40], [180, 20, -180]]) {
    const a = matrix(turn).flat(), b = matrix(angles(matrix(turn))).flat();
    a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-5, `${turn}`));
  }
});

test('zones: into the galaxy and back', () => {
  const zone = { position: [100, -20, 5], rotation: [15, -35, 70] }, t = { position: [1, 2, 3], rotation: [5, 100, -60], scale: [1, 2, 3] }, back = toLocal(zone, toWorld(zone, t));
  back.position.forEach((v, i) => assert.ok(Math.abs(v - t.position[i]) < 1e-9));
  assert.deepStrictEqual(product(matrix(back.rotation), [[1, 0, 0], [0, 1, 0], [0, 0, 1]]).flat().map(v => +v.toFixed(4)), matrix(t.rotation).flat().map(v => +v.toFixed(4)));
  assert.deepStrictEqual(apply(matrix([0, 0, 90]), [1, 0, 0]).map(Math.round), [0, 1, 0]);
});

test('collision: one prism gives its triangle', () => {
  const out = Buffer.alloc(56 + 12 + 48 + 16), f = (at, list) => list.forEach((v, i) => out.writeFloatBE(v, at + i * 4)), r = Math.SQRT1_2;
  [56, 68, 116 - 16, 132].forEach((v, i) => out.writeUInt32BE(v, i * 4));
  f(56, [0, 0, 0]); f(68, [0, 1, 0, 0, 0, -1, -1, 0, 0, r, 0, r]);
  out.writeFloatBE(r, 116); [0, 0, 1, 2, 3, 9].forEach((v, i) => out.writeUInt16BE(v, 120 + i * 2));
  const { position, codes } = kcl(out);
  assert.deepStrictEqual([...codes], [9]);
  assert.deepStrictEqual([0, 3, 6].map(i => [...position.slice(i, i + 3)].map(v => Math.round(v) || 0).join()).sort(), ['0,0,0', '0,0,1', '1,0,0']);
});

test('answers: typed arrays cross the wire', () => {
  const bytes = wire.encode({ a: [1, { p: Float32Array.of(1, 2.5) }], b: Buffer.from('xyz'), n: null, e: new Uint32Array(0) }), back = wire.decode(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  assert.deepStrictEqual([...back.a[1].p], [1, 2.5]);
  assert.strictEqual(Buffer.from(back.b).toString(), 'xyz');
  assert.strictEqual(back.n, null);
});

// A galaxy of one stage and one turned zone, without reading files.
function madeUp() {
  const place = ['pos_x', 'pos_y', 'pos_z', 'dir_x', 'dir_y', 'dir_z', 'scale_x', 'scale_y', 'scale_z'], columns = [['name', 'text'], ['l_id', 'int'], ['Obj_arg0', 'int'], ['SW_A', 'short'], ...place.map(n => [n, 'float'])];
  const row = (name, id, at, turn = [0, 0, 0], arg = -1) => [name, id, arg, 3, ...at, ...turn, 1, 1, 1], file = 'jmp/placement/common/objinfo';
  const zone = [['name', 'text'], ['l_id', 'int'], ...place.slice(0, 6).map(n => [n, 'float'])];
  const stages = {
    HomeGalaxy: new Map([[file, table(columns, [row('Kuribo', 4, [1, 2, 3], [180, 10, 180]), row('Coin', 9, [0, 0, 0])])], ['jmp/placement/layera/objinfo', table(columns, [row('Coin', 12, [5, 5, 5])])], ['jmp/placement/common/stageobjinfo', table(zone, [['SideZone', 1, 1000, 0, 0, 0, 90, 0]])]]),
    SideZone: new Map([[file, table(columns, [row('Kuribo', 4, [10, 0, 0])])]]),
  };
  const g = Object.create(Galaxy.prototype);
  Object.assign(g, { names: Object.keys(stages), gameId: 'RMGE01', objectFiles: new Map(), collisions: new Map(), keyRules: [[/^stagedata\/[^/]*\/jmp\/placement\//, ['l_id']]],
    facts: { columns: names(columns.map(c => c[0])), objects: { kuribo: { name: 'Kuribo', class: 'Kuribo', folder: 'Enemy', args: { Obj_arg0: { label: 'State' } } } }, physics: [{ name: 'mJumpHeight', whole: false, values: [22, 26] }, { name: 'mTime', whole: true, values: [5] }] },
    stage(scene) { return stages[this.known(scene)]; }, scenario: () => null, scenarioFile: () => '' });
  return { g, file, home: `StageData/HomeGalaxy.arc/${file}` };
}
const project = extra => ({ format: 'sms-world', game: 'galaxy', name: 'My test', base: 'HomeGalaxy', edits: {}, added: [], tables: {}, physics: {}, ...extra });

test('export: what is not changed is not written', () => {
  const { g } = madeUp();
  for (const o of g.load('HomeGalaxy').objects) assert.deepStrictEqual(g.patches(project({ edits: { [o.id]: { transform: o.transform } } })), {});
});

test('export: move, turn, property and removal, by key', () => {
  const { g, file, home } = madeUp(), id = `HomeGalaxy|${file}|0`;
  const at = g.load('HomeGalaxy').objects.find(o => o.id === id).transform;
  const patch = g.patches(project({ edits: { [id]: { transform: { ...at, position: [1, 50, 3] }, values: { Obj_arg0: 2 } }, [`HomeGalaxy|${file}|1`]: { removed: true } } }))[home];
  assert.deepStrictEqual(patch, { patch: 1, key: ['l_id'], set: [{ where: { l_id: 4 }, values: { Obj_arg0: 2, pos_y: 50 } }], remove: [{ l_id: 9 }] });
  // the row keeps this turn as [180, 10, 180]: a new turn is written whole, not mixed with it
  const turned = g.patches(project({ edits: { [id]: { transform: { ...at, rotation: [180, 30, 180] } } } }))[home].set[0].values;
  assert.deepStrictEqual(Object.keys(turned), ['dir_x', 'dir_y', 'dir_z']);
});

test('export: an object of a turned zone is written in the zone\'s own place', () => {
  const { g, file } = madeUp(), id = `SideZone|${file}|0`, at = g.load('HomeGalaxy').objects.find(o => o.id === id).transform;
  assert.deepStrictEqual(at.position.map(Math.round), [1000, 0, -10]);
  const values = g.patches(project({ edits: { [id]: { transform: { ...at, position: [1000, 0, -30] } } } }))[`StageData/SideZone.arc/${file}`].set[0].values;
  assert.deepStrictEqual(values, { pos_x: 30 });
});

test('export: added objects get a new key and no links to another stage', () => {
  const { g, file, home } = madeUp(), added = { label: 'Kuribo', source: { scene: 'SideZone', id: `SideZone|${file}|0`, fresh: true }, transform: { position: [1, 2, 3], rotation: [0, 0, 0], scale: [2, 2, 2] }, values: { Obj_arg0: 6 } };
  const rows = g.patches(project({ added: [added, added] }))[home].add;
  assert.deepStrictEqual(rows.map(r => r.l_id), [13, 14]);
  assert.deepStrictEqual([rows[0].SW_A, rows[0].Obj_arg0, rows[0].scale_x, rows[0].name], [-1, 6, 2, 'Kuribo']);
});

test('export: an added object brings only the columns its new table has, an empty table too', () => {
  const { g, file } = madeUp(), stage = g.stage, bare = table([['name', 'text'], ['l_id', 'int'], ['pos_x', 'float']], []);
  g.stage = function (scene) { const files = stage.call(this, scene); return scene === 'HomeGalaxy' ? new Map([...files, [file, bare]]) : files; };
  const added = { label: 'Kuribo', source: { scene: 'SideZone', id: `SideZone|${file}|0`, fresh: true }, transform: { position: [1, 2, 3], rotation: [0, 0, 0], scale: [1, 1, 1] }, values: {} };
  assert.deepStrictEqual(g.patches(project({ added: [added] }))[`StageData/HomeGalaxy.arc/${file}`].add, [{ name: 'Kuribo', l_id: 13, pos_x: 1 }]);
});

test('export: values that do not fit are refused', () => {
  const { g, file, home } = madeUp(), edit = values => () => g.patches(project({ edits: { [`HomeGalaxy|${file}|0`]: { values } } }));
  assert.throws(edit({ Obj_arg0: 1.5 }), /cannot be/);
  assert.throws(edit({ SW_A: 70000 }), /cannot be/);
  assert.throws(edit({ Nothing: 1 }), /no column/);
  assert.throws(() => g.patches(project({ tables: { [home]: { 99: { Obj_arg0: 1 } } } })), /no row/);
  assert.throws(() => g.patches(project({ base: 'Nowhere' })), /no stage/);
});

test('physics: only changed numbers, each checked', () => {
  const { g } = madeUp();
  assert.deepStrictEqual(g.physics(project({ physics: { mJumpHeight: { 0: 40, 1: 26 } } })), [['mJumpHeight', 0, 40]]);
  for (const physics of [{ mNothing: { 0: 1 } }, { mJumpHeight: { 7: 1 } }, { mTime: { 0: 1.5 } }]) assert.throws(() => g.physics(project({ physics })), /cannot be/);
});

test('mod: a whole folder, with the settings inside its code', t => {
  const { g } = madeUp(), dir = fs.mkdtempSync(path.join(os.tmpdir(), 'level-editor-')), code = path.join(dir, 'editor_mod.dll');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(code, Buffer.concat([Buffer.from('head@LEVEL-SETTINGS\0'), Buffer.alloc(200), Buffer.from('@SETTINGS-END\0\0\0tail')]));
  const built = g.buildMod(project({ physics: { mJumpHeight: { 0: 40 } } }), path.join(dir, 'mod'), { code, play: { stage: 'HomeGalaxy', scenario: 2 } });
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(built.folder, 'luma.json'), 'utf8')).id, 'level-my-test');
  assert.ok(fs.readFileSync(path.join(built.folder, 'code/windows-x64/mod.dll'), 'latin1').includes('stage HomeGalaxy 2\nnumber mJumpHeight 0 40.000000\n\0'));
  const luigi = g.buildMod(project(), path.join(dir, 'luigi'), { code, play: { stage: 'HomeGalaxy', scenario: 1, character: 'Luigi' } });
  assert.ok(fs.readFileSync(path.join(luigi.folder, 'code/windows-x64/mod.dll'), 'latin1').includes('stage HomeGalaxy 1 Luigi\n\0'));
  assert.throws(() => g.buildMod(project(), path.join(dir, 'mod'), { code }), /already there/);
  assert.strictEqual(modId('Ação & jump!'), 'level-acao-jump');
});

test('play: the validator\'s findings', t => {
  const file = path.join(os.tmpdir(), `level-editor-${process.pid}.check`);
  t.after(() => fs.rmSync(file, { force: true }));
  assert.strictEqual(findings(file), null);
  fs.writeFileSync(file, 'files 1\nf\t402\t0\t7\t1\tlayers/base/patches/a.json\tlevel-x: layers/base/patches/a.json line 7: a row exists.\tagain\nend 4\n');
  assert.deepStrictEqual(findings(file), [{ rule: 402, error: true, words: 'patches/a.json line 7: a row exists.' }]);
});

test('server: only the editor on this computer may ask', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'level-editor-')), server = createApp({ home, launcher: home });
  t.after(() => { server.close(); fs.rmSync(home, { recursive: true, force: true }); });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const ask = (url, headers = {}, method = 'POST') => new Promise((done, failed) => http.request({ port: server.address().port, host: '127.0.0.1', path: url, method, headers }, r => { r.resume(); done(r.statusCode); }).on('error', failed).end('[]'));
  assert.strictEqual(await ask('/api/galaxy/games', { 'X-Level-Editor': '1' }), 200);
  assert.strictEqual(await ask('/api/galaxy/games'), 403);
  assert.strictEqual(await ask('/api/galaxy/games', { 'X-Level-Editor': '1', Host: 'evil.example' }), 403);
  assert.strictEqual(await ask('/api/galaxy/constructor', { 'X-Level-Editor': '1' }), 404);
  assert.strictEqual(await ask('/public/..%2fserver.js', {}, 'GET'), 404);
  assert.strictEqual(await ask('/api/galaxy/levels', { 'X-Level-Editor': '1' }), 400);
});

test('tables: written back as they were read', () => {
  const data = table([['l_id', 'int'], ['pos_x', 'float'], ['SW_A', 'short'], ['Fix', 'byte'], ['name', 'text'], ['Low', 'int', 0x0f, 0], ['High', 'int', 0xf0, 4]], [[7, 1.5, -1, -2, 'Kuribo', 3, 9], [8, -4, 12, 5, 'Coin', 0, 15]]);
  const known = names(['l_id', 'pos_x', 'SW_A', 'Fix', 'name', 'Low', 'High']), read = bcsv(data, known);
  assert.deepStrictEqual(bcsv(writeBcsv(read), known).rows, read.rows);
});

// The launcher's own reader of the game's archives; the tests that write some need it.
const rarcFile = path.join(__dirname, '..', '.local', 'sms-launcher-src', 'src', 'archive.js'), rarc = fs.existsSync(rarcFile) ? require(rarcFile) : null, needsLauncher = { skip: rarc ? false : 'the launcher\'s source is not here' };
// A made-up Galaxy 2 disc folder: one galaxy whose Map and Design archives have tables of the same name, and one zone.
function secondGame(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'galaxy2-')), file = 'jmp/placement/common/objinfo', place = ['pos_x', 'pos_y', 'pos_z', 'dir_x', 'dir_y', 'dir_z', 'scale_x', 'scale_y', 'scale_z'];
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const columns = [['name', 'text'], ['l_id', 'int'], ['CommonPath_ID', 'short'], ...place.map(n => [n, 'float'])], row = (name, id, x, rail = -1) => [name, id, rail, x, 0, 0, 0, 0, 0, 1, 1, 1];
  const write = (zone, part, files) => {
    const tree = { root: { name: 'stage', entries: [] }, syncIds: true }, at = path.join(dir, 'StageData', zone, `${zone}${part}.arc`);
    for (const [name, data] of Object.entries(files)) rarc.treePut(tree, name, data);
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.writeFileSync(at, rarc.writeTree(tree));
  };
  const point = ['pnt0', 'pnt1', 'pnt2'].flatMap(p => ['x', 'y', 'z'].map(a => [`${p}_${a}`, 'float']));
  write('HomeGalaxy', 'Map', { [file]: table(columns, [row('Kuribo', 1, 10), row('Lift', 2, 20, 0)]), 'other.bin': Buffer.from('kept as it is'),
    'jmp/path/commonpathinfo': table([['name', 'text'], ['no', 'short'], ['l_id', 'int']], [['rail', 0, 0]]), 'jmp/path/commonpathpointinfo.0': table([['id', 'short'], ...point], [[0, ...Array(3).fill([20, 0, 0]).flat()], [1, ...Array(3).fill([20, 0, 100]).flat()]]) });
  write('HomeGalaxy', 'Design', { [file]: table(columns, [row('Lamp', 1, 30)]) });
  write('HomeGalaxy', 'Scenario', { 'scenariodata.bcsv': table([['ScenarioNo', 'int']], [[1]]) });
  write('SideZone', 'Map', { [file]: table(columns, [row('Kuribo', 1, 5)]) });
  const g = Object.create(Galaxy2.prototype), stageDir = path.join(dir, 'StageData');
  Object.assign(g, { stageDir, objectDir: dir, gameId: 'SB4E01', objectFiles: new Map(), collisions: new Map(), archives: new Map(), keyRules: [], archive: rarc,
    facts: { columns: names([...columns, ...point].map(c => c[0]).concat('no', 'id', 'ScenarioNo')), objects: {}, physics: [] } });
  g.names = g.stageNames();
  return { g, dir, file, rows: (data, at = file) => bcsv(rarc.treeFile(rarc.readTree(data), at).file.data, g.facts.columns).rows };
}
const second = extra => ({ format: 'sms-world', game: 'galaxy2', name: 'My test', base: 'HomeGalaxy', edits: {}, added: [], tables: {}, physics: {}, ...extra });

test('Galaxy 2: a stage is its archives together, and each edit goes back to the one its row came from', needsLauncher, t => {
  const { g, file, rows } = secondGame(t), lamp = `HomeGalaxy|Design/${file}|0`, goomba = `HomeGalaxy|${file}|0`, at = { position: [1, 2, 3], rotation: [0, 0, 0], scale: [1, 1, 1] };
  assert.deepStrictEqual(g.names, ['HomeGalaxy', 'SideZone']);
  const files = g.discFiles(second({ edits: { [lamp]: { transform: at }, [goomba]: { removed: true } }, added: [{ uid: 'a', key: 'objinfo:Lamp', type: 'Lamp', label: 'Lamp', source: { id: lamp }, transform: at }] }));
  assert.deepStrictEqual([...files.keys()].sort(), ['StageData/HomeGalaxy/HomeGalaxyDesign.arc', 'StageData/HomeGalaxy/HomeGalaxyMap.arc']);
  assert.deepStrictEqual(rows(files.get('StageData/HomeGalaxy/HomeGalaxyDesign.arc')).map(r => [r.name, r.pos_x]), [['Lamp', 1], ['Lamp', 1]]);
  const map = files.get('StageData/HomeGalaxy/HomeGalaxyMap.arc');
  assert.deepStrictEqual(rows(map).map(r => r.name), ['Lift']);
  assert.strictEqual(rarc.treeFile(rarc.readTree(map), 'other.bin').file.data.toString(), 'kept as it is');
  assert.strictEqual(g.discFiles(second()).size, 0);
});

test('Galaxy: an object that closes the game without a rail brings a copy of its rail, and one that always does is left out', needsLauncher, t => {
  const { g, file, rows } = secondGame(t), lift = `HomeGalaxy|${file}|1`, lamp = `HomeGalaxy|Design/${file}|0`, at = { position: [500, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };
  g.alone = key => ({ 'objinfo:Lift': 'rail', 'objinfo:Lamp': 'out' })[key];
  const level = second({ added: [{ uid: 'a', key: 'objinfo:Lift', type: 'Lift', label: 'Lift', source: { id: lift, fresh: true }, transform: at }, { uid: 'b', key: 'objinfo:Lamp', type: 'Lamp', label: 'Lamp', source: { id: lamp, fresh: true }, transform: at }] });
  assert.deepStrictEqual(g.leftOut(level), [{ name: 'Lamp', count: 1 }]);
  const files = g.discFiles(level), map = files.get('StageData/HomeGalaxy/HomeGalaxyMap.arc'), added = rows(map).at(-1);
  assert.deepStrictEqual([files.size, added.name, added.CommonPath_ID], [1, 'Lift', 1]);
  assert.deepStrictEqual(rows(map, 'jmp/path/commonpathinfo').map(r => [r.no, r.l_id]), [[0, 0], [1, 1]]);
  assert.deepStrictEqual(rows(map, 'jmp/path/commonpathpointinfo.1').map(r => [r.pnt0_x, r.pnt0_z]), [[500, 0], [500, 100]]);
  // a copy made beside the first keeps the rail it has there
  assert.deepStrictEqual(g.leftOut(second({ added: [{ ...level.added[1], source: { id: lamp } }] })), []);
});

test('Galaxy: an object that closes the game without a switch gets a number nothing else has', () => {
  const { g, file } = madeUp(), goomba = `SideZone|${file}|0`, at = { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] };
  const { row } = g.row(goomba), had = g.row.bind(g);
  g.row = id => { const found = had(id); return id === goomba ? { ...found, row: { ...row, SW_A: 5 } } : found; };
  const added = [1, 2].map(i => ({ uid: `u${i}`, key: 'objinfo:Kuribo', type: 'Kuribo', label: 'Kuribo', source: { id: goomba, fresh: true }, transform: at })), level = project({ added }), numbers = () => Object.values(g.patches(level)).flatMap(p => p.add).map(r => r.SW_A);
  assert.deepStrictEqual(numbers(), [-1, -1]);
  g.alone = () => 'switch';
  const [one, two] = numbers();
  assert.ok(one >= 0 && one < 128 && two >= 0 && two < 128 && one !== two && ![one, two].includes(3));  // 3 is what the stage's own objects have
  added[0].values = { SW_A: 77 };
  assert.strictEqual(numbers()[0], 77);
});

test('Galaxy: the kinds that cannot stand alone are listed in words the editor knows', () => {
  const list = require('../alone.json');
  assert.deepStrictEqual(Object.keys(list), ['galaxy', 'galaxy2']);
  for (const [key, what] of Object.entries({ ...list.galaxy, ...list.galaxy2 })) assert.match(`${key} ${what}`, /^(objinfo|mappartsinfo|planetobjinfo|areaobjinfo|cameracubeinfo|debugmoveinfo|\w+info):\S+ (out|rail|switch|rail switch)$/);
});

test('Galaxy 2: the start code asks for the stage, and the patch names what it changes', () => {
  const memory = start2.startPatch({ stage: 'HomeGalaxy', scenario: 3, lives: 9 });
  assert.deepStrictEqual(memory.map(m => m.at), [0x80001800, 0x80001a00, 0x804b6c50, 0x80453b34]);
  assert.strictEqual(Buffer.from(memory[1].value, 'hex').toString('latin1', 8, 18), 'HomeGalaxy');
  assert.strictEqual(memory[2].value, '4BB4ABB1');  // bl 0x80001800
  assert.throws(() => start2.startPatch({ stage: 'a b' })); assert.throws(() => start2.startPatch({ stage: 'HomeGalaxy', scenario: 0 }));
  assert.deepStrictEqual(start2.assemble(0x1000, ['top', 0x60000000, ['beq', 'top'], ['bl', 0x2000]]), [0x60000000, 0x4182fffc, 0x48000ff9]);
  const xml = dolphin.galaxy2Patch({ files: new Map([['StageData/A/AMap.arc', Buffer.alloc(1)]]), memory, folder: '/lv', name: 'A & B' });
  assert.match(xml, /<file disc="\/StageData\/A\/AMap\.arc" external="\/lv\/StageData\/A\/AMap\.arc"\/>/); assert.match(xml, /A &#38; B/); assert.match(xml, /offset="0x804B6C50" value="4BB4ABB1" original="4800E051"/i);
});

test('Galaxy 2: a button for the whole map gives its switch to what can be slowed, and leaves what was set by hand', () => {
  const rows = { btn: { name: 'HipDropTimerSwitch', SW_A: 1003, Obj_arg2: -1 }, own: { name: 'HipDropTimerSwitch', SW_A: 9, Obj_arg2: 2 }, plate: { name: 'Plate', SW_PARAM: -1, ParamScale: 1 }, slow: { name: 'Plate', SW_PARAM: 9, ParamScale: 0.4 },
    hand: { name: 'Plate', SW_PARAM: -1, ParamScale: 1 }, thwomp: { name: 'Dossun', SW_PARAM: 9, ParamScale: 0.2 }, goomba: { name: 'Kuribo', SW_PARAM: -1, ParamScale: 1 }, other: { name: 'Plate', SW_PARAM: 44, ParamScale: 0.5 } };
  const table = name => name === 'Plate' ? 'mappartsinfo' : 'objinfo', id = key => `Zone|jmp/placement/common/${table(rows[key].name)}|${key}`;
  const g = Object.assign(Object.create(Galaxy2.prototype), { facts: { objects: {} }, zones: () => [{ name: 'Home' }, { name: 'Zone' }], placed: zone => zone === 'Zone' ? Object.keys(rows).filter(k => k !== 'btn').map(k => ({ id: id(k), row: rows[k], table: table(rows[k].name) })) : [],
    row: at => ({ row: rows[at.split('|')[2]], file: at.split('|')[1], scene: 'Zone' }) });
  const level = { base: 'Home', edits: { [id('hand')]: { values: { SW_PARAM: 1126 } } }, added: [{ uid: 'new', source: { id: id('btn'), fresh: true } }], tempo: { buttons: ['new', 'gone|x|1'], speed: 0.5 } };
  assert.strictEqual(g.withTempo({ ...level, tempo: undefined }).edits, level.edits);
  const out = g.withTempo(level), of = key => out.edits[id(key)]?.values;
  assert.deepStrictEqual(out.added[0].values, { SW_A: 1123, Obj_arg2: 2 });  // 1126 is taken by hand
  assert.deepStrictEqual([of('plate'), of('slow'), of('hand'), of('own')], [{ SW_PARAM: 1123, ParamScale: 0.5 }, { SW_PARAM: 1123, ParamScale: 0.5 }, { SW_PARAM: 1126 }, { SW_A: 1123 }]);
  assert.deepStrictEqual([of('thwomp'), of('goomba'), of('other')], [{ SW_PARAM: -1 }, undefined, undefined]);  // enemies are slowed by the code: not twice
  assert.deepStrictEqual(level.added[0].values, undefined);
  assert.throws(() => g.tempo({ ...level, tempo: { buttons: ['new'], speed: 9 } }), /0\.05 to 5/);
  rows.dino = { name: 'DinoPackunVs2' };
  assert.deepStrictEqual([0.5, 3].map(speed => g.tempo({ ...level, tempo: { buttons: ['new'], speed } }).enemies), [0.5, 1]);  // his tail stops the game when hurried
  assert.notStrictEqual(g.tempo(level, 1).number, g.tempo(level, 0).number);
});

test('Galaxy 2: the code for the speed of the map and for the introduction stays in its own memory', () => {
  assert.deepStrictEqual([start2.tempoPatch([]), start2.introPatch([])], [[], []]);
  const tempo = start2.tempoPatch(Array.from({ length: 40 }, (_, i) => ({ number: 1000 + i, speed: 0.2 }))), intro = start2.introPatch(['HomeGalaxy', 'HomeGalaxy', ...Array.from({ length: 39 }, (_, i) => `Stage${i}`)]);
  const blocks = [...start2.startPatch({ stage: 'HomeGalaxy' }), ...tempo, ...intro].map(m => [m.at, m.at + m.value.length / 2]).sort((a, b) => a[0] - b[0]);
  blocks.slice(1).forEach(([from], i) => assert.ok(from >= blocks[i][1]));
  assert.ok(blocks.filter(([at]) => at < 0x80004000).every(([, end]) => end <= 0x80003000));
  assert.strictEqual(tempo[1].value.slice(0, 40), '0000000000000001000000000000000100003333');
  assert.strictEqual(Buffer.from(intro[1].value, 'hex').toString('latin1', 0, 10), 'HomeGalaxy');
  assert.deepStrictEqual(intro.slice(2).map(m => m.was), ['9421FFF0', '9421FFF0']);
  assert.throws(() => start2.tempoPatch([{ number: 5, speed: 1 }])); assert.throws(() => start2.introPatch(['a b']));
});

test('Galaxy 2: a player\'s number is written in its own form and within its limits', () => {
  const data = Buffer.alloc(16);
  writeNumber(data, { name: 'a', kind: 'f', at: 0 }, 1, 1.5); writeNumber(data, { name: 'b', kind: 'H', at: 8 }, 0, 65535);
  assert.deepStrictEqual([data.readFloatBE(4), data.readUInt16BE(8)], [1.5, 65535]);
  assert.throws(() => writeNumber(data, { name: 'b', kind: 'B', at: 10 }, 0, 256), /from 0 to 255/);
});

test('stage data: what a level changes, by the game\'s own names', () => {
  const { g, file } = madeUp(), [goomba, coin] = [0, 1].map(i => `HomeGalaxy|${file}|${i}`), at = g.load('HomeGalaxy').objects.find(o => o.id === coin).transform;
  const list = changes(g, 'galaxy', project({ edits: { [goomba]: { removed: true }, [coin]: { transform: at } }, added: [{ key: 'objinfo:Coin', type: 'Coin', label: 'My coin', source: { id: coin } }] }));
  assert.deepStrictEqual(list.map(c => [c.how, c.name]), [['removed', 'Kuribo'], ['changed', 'Coin'], ['added', 'Coin']]);
});

test('play: converted objects are added to the game\'s store of a level', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pak-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = (name, folder, files) => {
    const at = path.join(dir, name), fd = fs.openSync(at, 'w+'), children = [];
    let end = 64;
    for (const [file, text] of Object.entries(files)) { fs.writeSync(fd, Buffer.from(text), 0, text.length, end); children.push({ name: file, flags: 0, at: end, size: text.length }); end += text.length; }
    pak.writeIndex(fd, end, { version: 9, id: Buffer.from('RMGE01\0\0'), root: { name: '', flags: 1, children: [{ name: folder, flags: 1, children: [{ name: `Of${name}`, flags: 3, children }] }] } });
    fs.closeSync(fd);
    return at;
  };
  const level = store('Level', 'StageData', { 'a.bin': 'stage' }), rock = store('Rock', 'ObjectData', { 'rock.bdl': 'model', 'rock.kcl': 'ground!' });
  assert.strictEqual(pak.addStores(level, [rock], 'ObjectData'), 1);
  assert.strictEqual(pak.addStores(level, [rock], 'ObjectData'), 0);
  const fd = fs.openSync(level, 'r'), { root } = pak.readIndex(fd);
  t.after(() => fs.closeSync(fd));
  const text = node => { const out = Buffer.alloc(node.size); fs.readSync(fd, out, 0, node.size, node.at); return out.toString(); };
  assert.deepStrictEqual(root.children.map(c => [c.name, c.children[0].name, c.children[0].children.map(text)]), [['StageData', 'OfLevel', ['stage']], ['ObjectData', 'OfRock', ['model', 'ground!']]]);
  assert.deepStrictEqual(pak.pathHash('A/b'), pak.pathHash('a/B'));
  assert.deepStrictEqual(pak.pathHash('a').map(v => v.toString(16)), ['af63dc4c', '8601ec8c']);  // FNV-1a's published value
});

test('play: a plan\'s object archives are told from the rest', () => {
  const plan = split('RMGE01\nbase\tC:/game.pak\n/ObjectData/Rock.arc\tC:/mods/Rock.arc\n/StageData/G2Home.arc\tC:/mods/G2Home.arc\n');
  assert.deepStrictEqual([plan.objects.map(o => o.name), plan.head.length, plan.rest.length], [['Rock'], 2, 3]);
});
