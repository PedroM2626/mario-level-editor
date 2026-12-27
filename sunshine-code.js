'use strict';
// Sunshine's own named numbers. The player's and the enemies' are in small files of names and values (.prm), which the
// game looks for in the stage before it takes its common ones; how fast platforms go is in the points of their rails.
const NODE = 0x44, WAITS = 0x800, UNSET = 0xffff;
const words = name => name.replace(/^mSL|^m/, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/^./, c => c.toUpperCase()).replace(/ [A-Z](?=[a-z])/g, c => c.toLowerCase());

// [{ name, at, size }] of a .prm file
function entries(file) {
  const out = [];
  for (let at = 4, n = file.readUInt32BE(0), i = 0; i < n && at + 4 <= file.length; i++) {
    const length = file.readUInt16BE(at + 2), size = file.readUInt32BE(at + 4 + length);
    out.push({ name: file.toString('latin1', at + 4, at + 4 + length), at: at + 8 + length, size });
    at += 8 + length + size;
  }
  return out;
}
// A file does not say whether four bytes are a whole number: small ones, read as fractions, would be nothing at all.
const whole = (file, e) => e.size !== 4 || file.readUInt32BE(e.at) !== 0 && Math.abs(file.readInt32BE(e.at)) < 0x800000;
const read = (file, e, int) => e.size === 1 ? file[e.at] : e.size === 2 ? file.readInt16BE(e.at) : int ? file.readInt32BE(e.at) : Number(file.readFloatBE(e.at).toPrecision(7));
const LIMITS = { 1: [0, 255], 2: [-32768, 32767], 4: [-2147483648, 2147483647] };
function write(file, e, int, value) { if (e.size === 1) file[e.at] = value; else if (e.size === 2) file.writeInt16BE(value, e.at); else if (int) file.writeInt32BE(value, e.at); else file.writeFloatBE(value, e.at); }

// The graphs of map/scene.ral: [{ name, at, count }], at: its first point
function graphs(data) {
  const out = [];
  for (let at = 0; data && at + 12 <= data.length && data.readUInt32BE(at); at += 12) {
    const from = data.readUInt32BE(at + 4);
    let end = from;
    while (end < data.length && data[end]) end++;
    out.push({ name: data.toString('latin1', from, end), at: data.readUInt32BE(at + 8), count: data.readUInt32BE(at) });
  }
  return out;
}
const PLAYER = { jump: /Force(Y)?$|PopUpSpeedY$|GetOffYoshiY/, gravity: /^m(SpinJump)?Gravity$/, run: /^mMaxSpeed$/ };
const TIMES = /Wait|Time|Interval|Timer|Cycle|Count/, PACE = /(March|Walk|Run|Turn|Move|Fly|Attack|Chase|Dash|Rush|Swim|Slide|Rot|Jump)\w*(Speed|Force)|Speed(Low|High)?$|JumpForce$/;

// Every number of a stage: [{ name, label, group, whole, values: [v], min, max, kind, file, entry }]
function fields({ common, stage, types }) {
  const out = [], known = new Map();
  for (const file of common.values()) if (file.length > 4) for (const e of entries(file)) if (e.size === 4 && whole(file, e)) known.set(e.name, true);
  const add = (path, group, kindOf) => {
    const file = stage.get(`map/params/${path}`) || common.get(path);
    if (!file || file.length < 5) return;
    for (const e of entries(file)) {
      if (![1, 2, 4].includes(e.size)) continue;
      const int = e.size !== 4 || (file.readUInt32BE(e.at) ? whole(file, e) : known.has(e.name)), [min, max] = int ? LIMITS[e.size] : [-1e9, 1e9];
      out.push({ name: `${path}|${e.name}`, label: words(e.name), group, whole: int, values: [read(file, e, int)], min, max, kind: kindOf(e.name), int, size: e.size });
    }
  };
  for (const path of [...common.keys()].filter(p => p.startsWith('mario/')).sort()) add(path, `Mario: ${path.slice(6, -4)}`, name => /^mario\/(jump|run)\.prm$/.test(path) ? Object.keys(PLAYER).find(k => PLAYER[k].test(name) && (k !== 'run' || path === 'mario/run.prm')) : undefined);
  const enemies = new Set([...common.keys(), ...[...stage.keys()].filter(p => p.startsWith('map/params/')).map(p => p.slice(11))].filter(p => /^enemy\/.+\.prm$/.test(p)));
  for (const path of [...enemies].sort()) if (types.some(t => t.includes(path.slice(6, -4)))) add(path, `Enemy: ${path.slice(6, -4)}`, name => PACE.test(name) && !TIMES.test(name) ? 'enemy' : /AttackWait|WaitTime|GenerateInterval|ShotInterval/.test(name) ? 'shot' : undefined);
  const rail = stage.get('map/scene.ral');
  for (const g of graphs(rail)) for (let i = 0; i < g.count; i++) {
    const at = g.at + i * NODE, flags = rail.readUInt32BE(at + 8), wait = rail.readUInt16BE(at + 12), speed = rail.readUInt16BE(at + 14), one = (key, label, value, kind) => out.push({ name: `rail|${g.name}|${i}|${key}`, label: `Point ${i + 1}: ${label}`, group: `Rail: ${g.name}`, whole: true, values: [value], min: 0, max: 32767, kind, rail: at + (key === 'wait' ? 12 : 14) });
    if (speed !== UNSET && speed) one('speed', 'speed from here on (hundredths a frame)', speed, 'platform');
    if (flags & WAITS && wait !== UNSET) one('wait', 'wait (frames)', wait, 'wait');
  }
  return out;
}

// The stage's files with the changed numbers: { path: Buffer }. rail: the stage's rails as they go out.
function files(project, all, { common, stage, rail }) {
  const known = new Map(all.map(f => [f.name, f])), out = {};
  for (const [name, values] of Object.entries(project.physics || {})) {
    const f = known.get(name), value = values[0];
    if (!f) throw new Error(`This stage has no number called ${name}.`);
    if (!Number.isFinite(value) || value < f.min || value > f.max || f.whole && !Number.isInteger(value)) throw new Error(`${f.group}, ${f.label} cannot be ${value}.`);
    if (value === f.values[0]) continue;
    if (f.rail !== undefined) {
      const data = out['map/scene.ral'] ||= Buffer.from(rail || stage.get('map/scene.ral')), [, graph, i, key] = name.split('|'), g = graphs(data).find(x => x.name === graph);
      data.writeUInt16BE(value, g.at + Number(i) * NODE + (key === 'wait' ? 12 : 14));
    } else {
      const [path, key] = name.split('|'), at = `map/params/${path}`, data = out[at] ||= Buffer.from(stage.get(at) || common.get(path));
      write(data, entries(data).find(e => e.name === key), f.int, value);
    }
  }
  return out;
}
module.exports = { entries, graphs, fields, files, words };
