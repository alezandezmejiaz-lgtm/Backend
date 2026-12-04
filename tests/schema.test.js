// Solo lectura (RUN_DB_TESTS=1): compara la base 3.2 con el SQL oficial del DERCAS 7.4.3.
// Comprueba tablas, columnas, tipos, nulabilidad, unicidad, claves foráneas y nombres de CHECK;
// no compara las expresiones internas de los CHECK.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, describe, it } from 'node:test';

const enabled = process.env.RUN_DB_TESTS === '1';
const DATABASE = 'licoreria_junin_currinchero_v32';

// Separa por comas de primer nivel (fuera de paréntesis).
function splitDefinitions(body) {
  const parts = [''];
  let depth = 0;
  for (const char of body) {
    if (char === '(') depth += 1;
    if (char === ')') depth -= 1;
    if (char === ',' && depth === 0) parts.push('');
    else parts[parts.length - 1] += char;
  }
  return parts.map((part) => part.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

function expectedSchema() {
  const dercas = readFileSync(new URL('../docs/DERCAS.md', import.meta.url), 'utf8');
  const sql = dercas.slice(dercas.indexOf('### 7.4.3.')).split('```sql')[1].split('```')[0].replace(/--.*$/gm, '');

  const schema = { columns: [], unique: [], foreignKeys: [], checks: [], tables: [] };
  for (const [, table, body] of sql.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)\s*\(([\s\S]*?)\)\s*ENGINE=InnoDB;/g)) {
    schema.tables.push(table);
    const definitions = splitDefinitions(body);
    const compositeKey = definitions
      .map((d) => /^PRIMARY KEY \(([^)]*)\)/i.exec(d)?.[1])
      .find(Boolean)
      ?.split(',')
      .map((c) => c.trim());

    for (const definition of definitions) {
      if (/^PRIMARY KEY/i.test(definition)) continue;
      const constraint = /^CONSTRAINT (\w+) (CHECK|FOREIGN KEY)/i.exec(definition);
      if (constraint) {
        if (constraint[2].toUpperCase() === 'CHECK') schema.checks.push(constraint[1]);
        else {
          const [, column, target, targetColumn] = /\((\w+)\) REFERENCES (\w+)\s*\((\w+)\)/i.exec(definition);
          schema.foreignKeys.push(`${table}.${column}>${target}.${targetColumn}`);
        }
        continue;
      }

      const [, column, rawType, rest] = /^(\w+) (ENUM ?\([^)]*\)|\w+(?:\([^)]*\))?)(.*)$/i.exec(definition);
      let type = rawType.toLowerCase().replace(/\s/g, '');
      if (type === 'boolean') type = 'tinyint(1)';
      const required = /NOT NULL|PRIMARY KEY/i.test(rest) || compositeKey?.includes(column);
      schema.columns.push(`${table}.${column} ${type} ${required ? 'NOT NULL' : 'NULL'}`);
      if (/UNIQUE/i.test(rest)) schema.unique.push(`${table}.${column}`);
    }
  }
  return schema;
}

describe('estructura real frente al SQL del DERCAS', { skip: enabled ? false : 'defina RUN_DB_TESTS=1' }, () => {
  let sequelize;
  after(async () => sequelize?.close());

  it('coincide en 21 tablas, 8 ENUM, columnas y restricciones', async () => {
    process.env.DB_NAME = DATABASE;
    ({ default: sequelize } = await import('../src/config/database.js'));
    assert.equal(sequelize.getDatabaseName(), DATABASE);
    const select = async (sql) => (await sequelize.query(sql))[0];
    const sorted = (values) => values.map(String).sort();
    const expected = expectedSchema();

    assert.equal(expected.tables.length, 21);
    assert.equal(expected.columns.filter((c) => c.includes(' enum(')).length, 8);

    const tables = await select(
      "SELECT table_name AS t FROM information_schema.tables WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE'"
    );
    assert.deepEqual(sorted(tables.map((r) => r.t)), sorted(expected.tables));

    const columns = await select(
      'SELECT table_name AS t, column_name AS c, column_type AS type, is_nullable AS n FROM information_schema.columns WHERE table_schema = DATABASE()'
    );
    assert.deepEqual(
      sorted(columns.map((r) => `${r.t}.${r.c} ${String(r.type)} ${r.n === 'YES' ? 'NULL' : 'NOT NULL'}`)),
      sorted(expected.columns)
    );

    const unique = await select(
      "SELECT s.table_name AS t, s.column_name AS c FROM information_schema.statistics s WHERE s.table_schema = DATABASE() AND s.non_unique = 0 AND s.index_name <> 'PRIMARY'"
    );
    assert.deepEqual(sorted(unique.map((r) => `${r.t}.${r.c}`)), sorted(expected.unique));

    const foreignKeys = await select(
      'SELECT table_name AS t, column_name AS c, referenced_table_name AS rt, referenced_column_name AS rc FROM information_schema.key_column_usage WHERE table_schema = DATABASE() AND referenced_table_name IS NOT NULL'
    );
    assert.deepEqual(sorted(foreignKeys.map((r) => `${r.t}.${r.c}>${r.rt}.${r.rc}`)), sorted(expected.foreignKeys));

    const checks = await select(
      "SELECT constraint_name AS name FROM information_schema.table_constraints WHERE table_schema = DATABASE() AND constraint_type = 'CHECK'"
    );
    assert.deepEqual(sorted(checks.map((r) => r.name)), sorted(expected.checks));
  });
});
