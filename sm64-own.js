'use strict';
// A model of the player's own as Super Mario 64 has them: a display list with its pictures at 32 by 32 points, the
// tree and the behaviour an object needs to show it, and ground. Everything goes into the course's script, whose
// addresses start with 0E.
const { resized } = require('./own');

const words = (...list) => { const out = Buffer.alloc(list.length * 4); list.forEach((v, i) => out.writeUInt32BE(v >>> 0, i * 4)); return out; };
const byte = v => Math.max(0, Math.min(255, Math.round(v * 255)));
const GROUND = [0x00, 0x14, 0x01, 0x15];  // the game's kinds of ground for each choice

// add(data) puts data on a line of 8 bytes and gives its address. Gives the address of the model's tree.
function model(triangles, pictures, add) {
  const lists = [], painted = new Map(), far = Math.ceil(Math.max(...triangles.flatMap(t => t.corners.map(c => Math.hypot(...c.p))))) + 50;
  for (const cutout of [false, true]) {
    const some = triangles.filter(t => t.cutout === cutout), list = [];
    if (!some.length) continue;
    // colours are the corners' own times the picture
    list.push(0xe7000000, 0, 0xb6000000, 0x00020000, ...cutout ? [0xfc121824, 0xff33ffff] : [0xfc127e24, 0xfffff9fc], 0xbb000001, 0xffffffff);
    for (const picture of new Set(some.map(t => t.picture))) {
      if (!painted.has(picture)) {
        const { rgba } = resized(pictures[picture], 32, 32), out = Buffer.alloc(2048);
        for (let i = 0; i < 1024; i++) out.writeUInt16BE((rgba[i * 4] >> 3) << 11 | (rgba[i * 4 + 1] >> 3) << 6 | (rgba[i * 4 + 2] >> 3) << 1 | (rgba[i * 4 + 3] > 127 ? 1 : 0), i * 2);
        painted.set(picture, add(out));
      }
      list.push(0xe7000000, 0, 0xfd100000, painted.get(picture), 0xe8000000, 0, 0xf5100000, 0x07000000, 0xe6000000, 0, 0xf3000000, 0x073ff100, 0xe7000000, 0, 0xf5101000, 0x00014050, 0xf2000000, 0x0007c07c);
      const these = some.filter(t => t.picture === picture);
      for (let i = 0; i < these.length; i += 5) {  // the console holds 16 corners at a time
        const group = these.slice(i, i + 5), corners = Buffer.alloc(group.length * 48);
        group.forEach((t, k) => {
          const base = [0, 1].map(a => Math.floor(Math.min(...t.corners.map(c => c.uv[a]))));  // a picture repeats: near its start
          t.corners.forEach((c, j) => {
            const at = (k * 3 + j) * 16;
            c.p.forEach((v, a) => corners.writeInt16BE(Math.round(v), at + a * 2));
            c.uv.forEach((v, a) => corners.writeInt16BE(Math.max(-32768, Math.min(32767, Math.round((v - base[a]) * 1024))), at + 8 + a * 2));
            c.c.forEach((v, a) => { corners[at + 12 + a] = byte(v); }); corners[at + 15] = 255;
          });
        });
        const n = group.length * 3;
        list.push((0x04000000 | (n - 1) << 20 | n * 16) >>> 0, add(corners));
        group.forEach((_, k) => list.push(0xbf000000, k * 30 << 16 | k * 30 + 10 << 8 | k * 30 + 20));
      }
    }
    list.push(0xe7000000, 0, 0xbb000000, 0xffffffff, 0xb7000000, 0x00020000, 0xfcffffff, 0xfffe793c, 0xb8000000, 0);
    lists.push([cutout ? 4 : 1, add(words(...list))]);
  }
  return add(words(0x20000000 | Math.min(0x7fff, far), 0x04000000, ...lists.flatMap(([layer, address]) => [0x15000000 | layer << 16, address]), 0x05000000, 0x01000000));
}
// Stands still, seen from everywhere.
const behaviour = () => words(0x00080000, 0x11010001, 0x0e457fff, 0x0a000000);
// Ground: corners once each, then triangles of them. at: the piece's place.
function ground(triangles, at, kind) {
  const known = new Map(), corners = [], faces = [];
  for (const t of triangles) {
    const face = t.corners.map(c => { const p = c.p.map((v, k) => Math.round(v + at[k])), key = p.join(); if (!known.has(key)) { known.set(key, corners.length); corners.push(p); } return known.get(key); });
    if (new Set(face).size === 3) faces.push(face);
  }
  if (corners.some(p => p.some(v => v < -32768 || v > 32767))) throw new Error('A model of your own reaches outside the course.');
  const list = [0x40, corners.length, ...corners.flat(), GROUND[kind], faces.length, ...faces.flat()], out = Buffer.alloc(list.length * 2);
  list.forEach((v, i) => out.writeInt16BE(v, i * 2));
  return { data: out, count: faces.length };
}
module.exports = { model, behaviour, ground };
