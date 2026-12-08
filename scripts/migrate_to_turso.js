// One-time migration script: copies all data from local database.sqlite
// into the hosted Turso database configured by TURSO_DATABASE_URL + TURSO_AUTH_TOKEN.
//
// Usage:
//   node scripts/migrate_to_turso.js
//
// Safe to re-run: uses INSERT OR IGNORE so existing rows in Turso are not overwritten.

require('dotenv').config();
const path = require('path');
const { createClient } = require('@libsql/client');
const { createClient: createWebClient } = require('@libsql/client/web');

const LOCAL_DB_PATH = path.join(__dirname, '..', 'database.sqlite').replace(/\\/g, '/');

const TABLES_IN_ORDER = [
    'members',
    'intake_profiles',
    'goals',
    'food_logs',
    'weight_logs',
    'member_integrations',
    'forum_threads',
    'forum_replies',
    'site_settings',
    'site_videos',
    'site_blogs',
    'global_foods',
];

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS members (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password TEXT NOT NULL,
    purchase_date DATETIME DEFAULT CURRENT_TIMESTAMP,
    reset_token TEXT,
    reset_token_expires DATETIME,
    requires_password_change BOOLEAN DEFAULT 0,
    forum_username TEXT,
    forum_password TEXT,
    is_moderator BOOLEAN DEFAULT 0
);
CREATE TABLE IF NOT EXISTS intake_profiles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    member_id INTEGER NOT NULL UNIQUE,
    gender TEXT NOT NULL,
    age INTEGER NOT NULL,
    height REAL NOT NULL,
    weight REAL NOT NULL,
    activity_level TEXT NOT NULL,
    goal TEXT NOT NULL,
    target_cal INTEGER NOT NULL,
    target_pro INTEGER NOT NULL,
    target_carb INTEGER NOT NULL,
    target_fat INTEGER NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(member_id) REFERENCES members(id)
);
CREATE TABLE IF NOT EXISTS goals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    member_id INTEGER NOT NULL,
    goal_type TEXT NOT NULL,
    target_value REAL NOT NULL,
    current_value REAL DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(member_id) REFERENCES members(id)
);
CREATE TABLE IF NOT EXISTS food_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    member_id INTEGER NOT NULL,
    food_name TEXT NOT NULL,
    calories INTEGER NOT NULL,
    protein INTEGER NOT NULL,
    carbs INTEGER NOT NULL,
    fat INTEGER NOT NULL,
    meal_type TEXT DEFAULT 'Breakfast',
    log_date DATE DEFAULT CURRENT_DATE,
    FOREIGN KEY(member_id) REFERENCES members(id)
);
CREATE TABLE IF NOT EXISTS weight_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    member_id INTEGER NOT NULL,
    weight REAL NOT NULL,
    log_date DATE DEFAULT CURRENT_DATE,
    source TEXT DEFAULT 'Manual Input',
    FOREIGN KEY(member_id) REFERENCES members(id)
);
CREATE TABLE IF NOT EXISTS member_integrations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    member_id INTEGER NOT NULL,
    provider TEXT NOT NULL,
    external_id TEXT,
    access_token TEXT,
    refresh_token TEXT,
    last_synced_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    status TEXT DEFAULT 'active',
    UNIQUE(member_id, provider),
    FOREIGN KEY(member_id) REFERENCES members(id)
);
CREATE TABLE IF NOT EXISTS forum_threads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    member_id INTEGER NOT NULL,
    category TEXT NOT NULL,
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(member_id) REFERENCES members(id)
);
CREATE TABLE IF NOT EXISTS forum_replies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    thread_id INTEGER NOT NULL,
    member_id INTEGER NOT NULL,
    content TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(thread_id) REFERENCES forum_threads(id) ON DELETE CASCADE,
    FOREIGN KEY(member_id) REFERENCES members(id)
);
CREATE TABLE IF NOT EXISTS global_foods (
    id TEXT PRIMARY KEY,
    name TEXT,
    calories INTEGER,
    protein INTEGER,
    carbs INTEGER,
    fat INTEGER
);
CREATE TABLE IF NOT EXISTS site_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS site_videos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    video_url TEXT NOT NULL DEFAULT '#',
    sort_order INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS site_blogs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tag TEXT NOT NULL DEFAULT 'Update',
    title TEXT NOT NULL,
    excerpt TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    author TEXT DEFAULT 'FIT IS A MUST Team',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
`;

async function migrate() {
    const targetUrl = process.env.TURSO_DATABASE_URL;
    const authToken = process.env.TURSO_AUTH_TOKEN;

    if (!targetUrl) {
        console.error('Error: TURSO_DATABASE_URL is not set.');
        console.error('Set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN in your .env file or environment, then re-run.');
        process.exit(1);
    }

    const isRemote = !targetUrl.startsWith('file:');
    if (isRemote && !authToken) {
        console.error('Error: TURSO_AUTH_TOKEN is required for remote Turso URLs.');
        process.exit(1);
    }

    const source = createClient({ url: `file:${LOCAL_DB_PATH}`, intMode: 'number' });
    const target = isRemote
        ? createWebClient({ url: targetUrl, authToken, intMode: 'number' })
        : createClient({ url: targetUrl, intMode: 'number' });

    console.log(`Source: file:${LOCAL_DB_PATH}`);
    console.log(`Target: ${isRemote ? targetUrl : targetUrl + ' (local test)'}`);

    await target.executeMultiple(SCHEMA_SQL);

    const BATCH_SIZE = 100;
    for (const table of TABLES_IN_ORDER) {
        const res = await source.execute(`SELECT * FROM "${table}"`);
        if (res.rows.length === 0) {
            console.log(`- ${table}: 0 rows (skipped)`);
            continue;
        }

        const cols = res.columns.map((c) => `"${c}"`).join(', ');
        const placeholders = res.columns.map(() => '?').join(', ');
        const sql = `INSERT OR IGNORE INTO "${table}" (${cols}) VALUES (${placeholders})`;

        for (let i = 0; i < res.rows.length; i += BATCH_SIZE) {
            const chunk = res.rows.slice(i, i + BATCH_SIZE).map((row) => ({
                sql,
                args: res.columns.map((_, idx) => {
                    const v = row[idx];
                    return v === undefined ? null : typeof v === 'bigint' ? Number(v) : v;
                }),
            }));
            await target.batch(chunk, 'write');
        }

        const targetCount = await target.execute(`SELECT COUNT(*) AS count FROM "${table}"`);
        console.log(`- ${table}: migrated ${res.rows.length} rows (target now has ${targetCount.rows[0][0]})`);
    }

    console.log('\nMigration complete!');
    await source.close();
    await target.close();
}

migrate().catch((err) => {
    console.error('Migration failed:', err);
    process.exit(1);
});
