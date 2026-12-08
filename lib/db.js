// Database adapter: hosted Turso (libSQL) in production, local SQLite file for development.
//
// Exposes a small better-sqlite3-style API, but every query is async:
//   await db.prepare(sql).get(...params)   -> first row or undefined
//   await db.prepare(sql).all(...params)   -> array of rows
//   await db.prepare(sql).run(...params)   -> { changes, lastInsertRowid }
//   await db.exec(sqlScript)               -> runs one or more statements
//
// Configuration (environment variables):
//   TURSO_DATABASE_URL  e.g. libsql://fitisamust-yourname.turso.io
//   TURSO_AUTH_TOKEN    database auth token from Turso
// If TURSO_DATABASE_URL is not set, falls back to the local ./database.sqlite file.

const path = require('path');

const url = process.env.TURSO_DATABASE_URL
    || 'file:' + path.join(__dirname, '..', 'database.sqlite').replace(/\\/g, '/');
const isRemote = !url.startsWith('file:');

// The /web client is pure JS (HTTP), which avoids native modules in Netlify Functions.
const { createClient } = isRemote ? require('@libsql/client/web') : require('@libsql/client');

const client = createClient({
    url,
    authToken: process.env.TURSO_AUTH_TOKEN,
    intMode: 'number',
});

if (process.env.NETLIFY && !isRemote) {
    console.error('WARNING: TURSO_DATABASE_URL is not set. Data will NOT persist on Netlify.');
}
console.log(`Database: ${isRemote ? 'Turso (hosted)' : url}`);

// Accept both stmt.run(a, b) and stmt.run([a, b]) like better-sqlite3 does.
function normalizeArgs(params) {
    const args = params.length === 1 && Array.isArray(params[0]) ? params[0] : params;
    return args.map((v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v));
}

// Convert libSQL rows into plain JSON-friendly objects.
function toObjects(result) {
    return result.rows.map((row) => {
        const obj = {};
        result.columns.forEach((col, i) => {
            const val = row[i];
            obj[col] = typeof val === 'bigint' ? Number(val) : val;
        });
        return obj;
    });
}

const db = {
    client,
    isRemote,
    prepare(sql) {
        return {
            async get(...params) {
                const res = await client.execute({ sql, args: normalizeArgs(params) });
                return toObjects(res)[0];
            },
            async all(...params) {
                const res = await client.execute({ sql, args: normalizeArgs(params) });
                return toObjects(res);
            },
            async run(...params) {
                const res = await client.execute({ sql, args: normalizeArgs(params) });
                return {
                    changes: res.rowsAffected,
                    lastInsertRowid: res.lastInsertRowid === undefined ? undefined : Number(res.lastInsertRowid),
                };
            },
        };
    },
    async exec(sql) {
        await client.executeMultiple(sql);
    },
};

module.exports = db;
