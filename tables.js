'use strict';
// The changes a level has in a game's tables (project.tables: { path: { row: { column: value } } }), each checked against
// what the table can hold. A table: { path, key, columns: [{ name, type: 'int' | 'float' | 'text', min, max, options, fixed }], rows }.
function changesOf(tables, tableOf) {
  const out = [];
  for (const [path, rows] of Object.entries(tables || {})) {
    if (!rows || !Object.keys(rows).length) continue;
    const table = tableOf(path), columns = new Map(table.columns.map(c => [c.name, c]));
    for (const [index, cells] of Object.entries(rows)) for (const [name, value] of Object.entries(cells)) {
      const column = columns.get(name), row = table.rows[Number(index)];
      if (!column || column.fixed || !row) throw new Error(`${path} has no ${name} to change in row ${index}.`);
      const { type, min = -Infinity, max = Infinity } = column;
      if (type === 'text' ? typeof value !== 'string' || value.length > 4000 : !Number.isFinite(value) || value < min || value > max || type === 'int' && !Number.isInteger(value)) throw new Error(`${name} in ${path} cannot be ${JSON.stringify(value)}.`);
      if (value !== row[name]) out.push({ path, table, row: Number(index), name, value, column });
    }
  }
  return out;
}
const int = (name, min, max, more = {}) => ({ name, type: 'int', min, max, ...more });
module.exports = { changesOf, int };
