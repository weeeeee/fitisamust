// Database adapter: hosted Turso (libSQL) in production, local SQLite file for development.
//
// Uses @libsql/client/web (pure JS, no native binaries) so Netlify Functions
// can bundle it cleanly. For local dev without TURSO_DATABASE_URL, server.js
// injects a local @libsql/client file client via setClient().

const { createClient } = require('@libsql/client/web');

let client = null;
let isRemote = false;

function initFromEnv() {
    if (client) return client;
    const url = (process.env.TURSO_DATABASE_URL || '').trim();
    if (!url) {
        throw new Error('TURSO_DATABASE_URL is not set. Add TURSO_DATABASE_URL and TURSO_AUTH_TOKEN in Netlify environment variables.');
    }
    isRemote = !url.startsWith('file:');
    client = createClient({
        url,
        authToken: process.env.TURSO_AUTH_TOKEN,
        intMode: 'number',
    });
    console.log(`Database: ${isRemote ? 'Turso (hosted)' : url}`);
    return client;
}

function setClient(customClient, remote = false) {
    client = customClient;
    isRemote = remote;
}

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
    setClient,
    get isRemote() {
        return isRemote;
    },
    prepare(sql) {
        return {
            async get(...params) {
                const res = await initFromEnv().execute({ sql, args: normalizeArgs(params) });
                return toObjects(res)[0];
            },
            async all(...params) {
                const res = await initFromEnv().execute({ sql, args: normalizeArgs(params) });
                return toObjects(res);
            },
            async run(...params) {
                const res = await initFromEnv().execute({ sql, args: normalizeArgs(params) });
                return {
                    changes: res.rowsAffected,
                    lastInsertRowid: res.lastInsertRowid === undefined ? undefined : Number(res.lastInsertRowid),
                };
            },
        };
    },
    async exec(sql) {
        await initFromEnv().executeMultiple(sql);
    },
    async batch(statements) {
        const c = initFromEnv();
        const formatted = statements.map((s) => ({
            sql: s.sql,
            args: normalizeArgs(s.args || []),
        }));
        await c.batch(formatted, 'write');
    },
};

module.exports = db;
