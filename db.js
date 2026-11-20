// Postgres (Supabase) connection with a small MySQL-style helper:
//   const [rows] = await db.query('SELECT ... WHERE id = ?', [id])        -> SELECT returns [rows]
//   const [r]    = await db.query('INSERT INTO ...')                       -> r.insertId, r.affectedRows
const { Pool, types } = require('pg');
types.setTypeParser(20, v => parseInt(v, 10)); // bigint (COUNT/SUM) -> number
types.setTypeParser(1700, parseFloat);         // numeric (AVG/ROUND) -> number
types.setTypeParser(1082, v => v);             // date -> 'YYYY-MM-DD' (no timezone shifting)

const url = process.env.DATABASE_URL || '';
const pool = new Pool({
    connectionString: url,
    ssl: /localhost|127\.0\.0\.1/.test(url) ? false : { rejectUnauthorized: false },
    max: 3 // keep small: every serverless instance has its own pool
});
pool.on('error', e => console.error('Postgres pool error:', e.message));

async function query(sql, params = []) {
    let i = 0;
    let text = sql.replace(/\?/g, () => '$' + (++i));
    if (/^\s*INSERT/i.test(text) && !/RETURNING/i.test(text)) text += ' RETURNING *';
    const r = await pool.query(text, params);
    if (r.command === 'SELECT') return [r.rows];
    return [{ insertId: r.rows[0] && r.rows[0].id, affectedRows: r.rowCount }];
}
module.exports = { query, pool };
