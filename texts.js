'use strict';
// What the games' characters and signs say, as words: each game writes its letters its own way. What has no letter is
// shown as [name] or [#hex] and goes back as it was.
const pairs = (from, letters) => [...letters].map((c, i) => [from + i, c]);
const table = list => ({ read: new Map(list), write: new Map([...list].reverse().map(([a, b]) => [b, a])) });

// Super Mario 64: one byte a letter, FE a new line, FF the end.
const N64 = table([...pairs(0, '0123456789'), ...pairs(0x0a, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'), ...pairs(0x24, 'abcdefghijklmnopqrstuvwxyz'), [0x3e, "'"], [0x3f, '.'], [0x50, '[up]'], [0x51, '[down]'], [0x52, '[left]'], [0x53, '[right]'],
  [0x54, '[A]'], [0x55, '[B]'], [0x56, '[C]'], [0x57, '[Z]'], [0x58, '[R]'], [0x6f, ','], [0xd0, '/'], [0xd1, 'the'], [0xd2, 'you'], [0x9e, ' '], [0x9f, '-'], [0xe1, '('], [0xe3, ')'], [0xe5, '&'], [0xe6, ':'], [0xf2, '!'], [0xf3, '%'], [0xf4, '?'],
  [0xf5, '“'], [0xf6, '”'], [0xf7, '~'], [0xf9, '$'], [0xfa, '★'], [0xfb, '×'], [0xfc, '·'], [0xfd, '☆'], [0xfe, '\n']]);
// Super Mario 64 DS (American): the same idea with other numbers; FE starts an order of its own length.
const DS = table([...pairs(0, '0123456789'), ...pairs(0x0a, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'), [0x26, '?'], [0x27, '!'], [0x29, ','], ...pairs(0x2d, 'abcdefghijklmnopqrstuvwxyz'), [0x47, '-'], [0x48, '.'], [0x49, "'"], [0x4a, ':'], [0x4b, ';'], [0x4c, '&'], [0x4d, ' '], [0xfd, '\n']]);

const hex = bytes => `[#${Buffer.from(bytes).toString('hex').toUpperCase()}]`;
function readLetters(kind, data, at) {
  let out = '';
  for (; at < data.length && data[at] !== 0xff; at++) {
    if (kind === DS && data[at] === 0xfe) { const size = Math.max(2, data[at + 1]); out += hex(data.subarray(at, at + size)); at += size - 1; continue; }
    out += kind.read.get(data[at]) ?? hex([data[at]]);
  }
  return out;
}
// what stands for a letter a game lacks: the first of these it has
const LOOSE = { '"': ['”', "'"], '“': ["'"], '”': ["'"], '’': ["'"], '‘': ["'"], '`': ["'"], '—': ['-'], '–': ['-'], ';': [','], '…': ['...'], '/': ['-'] };
function writeLetters(kind, text) {
  const out = [], plain = String(text).replace(/\r/g, '').normalize('NFC');
  for (let i = 0; i < plain.length;) {
    const raw = /^\[#((?:[0-9A-Fa-f]{2})+)\]/.exec(plain.slice(i, i + 600)), named = raw ? null : /^\[[A-Za-z]+\]/.exec(plain.slice(i, i + 12));
    if (raw) { out.push(...Buffer.from(raw[1], 'hex')); i += raw[0].length; continue; }
    if (named && kind.write.has(named[0])) { out.push(kind.write.get(named[0])); i += named[0].length; continue; }
    const c = plain[i++];
    for (const one of kind.write.has(c) ? [c] : LOOSE[c]?.find(l => [...l].every(x => kind.write.has(x))) ?? c.normalize('NFD').replace(/[\u0300-\u036f]/g, '')) {
      if (!kind.write.has(one)) throw new Error(`The game has no letter for “${c}”.`);
      out.push(kind.write.get(one));
    }
  }
  return Buffer.from([...out, 0xff]);
}

// Sunshine: a bank of messages (.bmg) in one byte a letter; 1A starts an order with its length after it.
function readBank(data) {
  let info = -1, text = -1;
  for (let at = 0x20; at + 8 <= data.length && data.readUInt32BE(at + 4); at += data.readUInt32BE(at + 4)) { const kind = data.toString('latin1', at, at + 4); if (kind === 'INF1') info = at; if (kind === 'DAT1') text = at; }
  if (info < 0 || text < 0) return [];
  const out = [], size = data.readUInt16BE(info + 10);
  for (let i = 0; i < data.readUInt16BE(info + 8); i++) {
    let line = '';
    for (let at = text + 8 + data.readUInt32BE(info + 16 + i * size); at < data.length && data[at];) if (data[at] === 0x1a) { const n = Math.max(2, data[at + 1]); line += hex(data.subarray(at, at + n)); at += n; } else line += String.fromCharCode(data[at++]);
    out.push(line);
  }
  return out;
}
const bankLine = text => {
  const line = String(text).replace(/\r/g, '').replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/…/g, '...').replace(/\[#((?:[0-9A-Fa-f]{2})+)\]/g, (_, h) => Buffer.from(h, 'hex').toString('latin1'));
  const odd = [...line].find(c => c.charCodeAt(0) > 255);
  if (odd) throw new Error(`The game has no letter for “${odd}”.`);
  return line;
};

// Galaxy: Nebula's own form of the messages (NMSG, and NTBL for their names): each is a row of runs of text and orders.
const ORDERS = { '1:0': 'wait', '1:1': 'page', '1:2': 'middle', '1:3': 'center', '3': 'icon', '4:0': 'small', '4:1': 'normal', '4:2': 'large', '5:0': 'player', '9:5': 'race_time', '9': 'best_time', '6': 'number', '7': 'string', '2:0': 'sound', '10:0': 'font', '255:0': 'color' };
function readGalaxy(bank, names) {
  const u = k => bank.readUInt32LE(k), lists = [2, 4, 6, 8, 10, 12, 14].map(i => ({ count: u(i * 4), at: u(i * 4 + 4) })), [messages, , , runs, orders, letters, units] = lists;
  if (bank.toString('latin1', 0, 4) !== 'NMSG' || names.toString('latin1', 0, 4) !== 'NTBL') throw new Error('The game\'s messages have an unknown form.');
  const plain = (first, count) => { let out = ''; for (let i = 0; i < count; i++) out += String.fromCodePoint(u(letters.at + (first + i) * 4)); return out; };
  const ids = new Map(), rows = names.readUInt32LE(4), text = names.readUInt32LE(16);
  for (let i = 0; i < rows; i++) { const from = text + names.readUInt32LE(56 + i * 8); ids.set(names.readUInt32LE(60 + i * 8), names.toString('latin1', from, names.indexOf(0, from))); }
  const order = i => {
    const at = orders.at + i * 20, group = bank[at], tag = bank.readUInt16LE(at + 2), first = u(at + 4), count = u(at + 8), word = plain(u(at + 12), u(at + 16)), list = Array.from({ length: count }, (_, k) => bank.readUInt16LE(units.at + (first + k) * 2));
    const name = ORDERS[`${group}:${tag}`] || ORDERS[group];
    if (['page', 'middle', 'center', 'small', 'normal', 'large', 'player', 'race_time'].includes(name)) return name === 'player' && list.length && list[0] ? `[player_name ${list[0]}]` : `[${name}]`;
    if (name === 'icon') return `[icon ${tag}]`;
    if (name === 'color' && list.length === 1 && list[0] % 256 === 0) return `[color ${list[0] / 256}]`;
    if (name === 'wait' && list.length === 1) return `[wait ${list[0]}]`;
    if ((name === 'sound' || name === 'font') && word) return `[${name} ${word}]`;
    return `[tag ${[group, tag, ...list].join(' ')}]`;
  };
  return Array.from({ length: messages.count }, (_, i) => {
    const at = messages.at + i * 36, first = u(at);
    let out = '';
    for (let r = first; r < first + u(at + 4); r++) { const run = runs.at + r * 12; out += u(run) === 0 ? plain(u(run + 4), u(run + 8)).replace(/\[/g, '[[') : order(u(run + 4)); }
    return { id: ids.get(i) || '', text: out };
  });
}
module.exports = { N64, DS, readLetters, writeLetters, readBank, bankLine, readGalaxy };
