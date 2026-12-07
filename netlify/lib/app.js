const express = require('express');
const Database = require('better-sqlite3');
const path = require('path');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const nodemailer = require('nodemailer');
const fs = require('fs');
const { getStore } = require('@netlify/blobs');
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY || 'sk_test_mock'); // Fallback to mock key if not set

const app = express();
const PORT = process.env.PORT || 3001;

// Middleware
app.use((req, res, next) => {
    if (/\/webhook\/?$/.test(req.path) && !/webhooks/.test(req.path)) {
        return express.raw({ type: '*/*', limit: '1mb' })(req, res, next);
    }
    return express.json()(req, res, next);
});

// CORS Middleware
app.use((req, res, next) => {
    res.header('Access-Control-Allow-Origin', '*');
    res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization, X-Admin-Password');
    res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') {
        return res.sendStatus(200);
    }
    next();
});

// Rewrite for Netlify Functions
app.use((req, res, next) => {
    if (req.url.startsWith('/.netlify/functions/api')) {
        req.url = req.url.replace('/.netlify/functions/api', '/api');
    }
    next();
});

// Initialize Nodemailer with Gmail, Custom SMTP, or Ethereal test account
let transporter;
if (process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD) {
    transporter = nodemailer.createTransport({
        service: 'gmail',
        auth: {
            user: process.env.GMAIL_USER,
            pass: process.env.GMAIL_APP_PASSWORD
        }
    });
    console.log('Gmail SMTP Email Transporter configured.');
} else if (process.env.SMTP_HOST) {
    transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: process.env.SMTP_PORT || 587,
        secure: process.env.SMTP_SECURE === 'true',
        auth: {
            user: process.env.SMTP_USER,
            pass: process.env.SMTP_PASS
        }
    });
    console.log('Real SMTP Email configured.');
} else {
    nodemailer.createTestAccount((err, account) => {
        if (err) {
            console.error('Failed to create a testing account. ' + err.message);
            return;
        }
        console.log('Ethereal Email account generated successfully.');
        transporter = nodemailer.createTransport({
            host: account.smtp.host,
            port: account.smtp.port,
            secure: account.smtp.secure,
            auth: {
                user: account.user,
                pass: account.pass
            }
        });
    });
}

// Helper: Send Welcome & Initial Temporary Password Email
async function sendInitialTempPasswordEmail(name, recipientEmail, tempPassword) {
    if (!transporter) return false;
    const sender = process.env.GMAIL_USER 
        ? `"FIT IS A MUST Support" <${process.env.GMAIL_USER}>` 
        : (process.env.SMTP_FROM_EMAIL || '"FIT IS A MUST Team" <noreply@fitisamust.com>');

    const mailOptions = {
        from: sender,
        to: recipientEmail,
        subject: 'Welcome to FIT IS A MUST - Your Temporary Password',
        html: `
            <div style="font-family: Arial, sans-serif; background: #0f172a; color: #ffffff; padding: 30px; border-radius: 10px; max-width: 500px; margin: 0 auto;">
                <h2 style="color: #38bdf8; text-align: center; margin-top: 0;">Welcome, ${name || 'Member'}! 💪</h2>
                <p style="color: #cbd5e1; font-size: 0.95rem;">Thank you for joining FIT IS A MUST. Your temporary password to log in to member portal content is:</p>
                <div style="background: rgba(168, 85, 247, 0.15); border: 1px solid rgba(168, 85, 247, 0.4); padding: 16px; border-radius: 8px; font-size: 1.4rem; text-align: center; letter-spacing: 2px; font-weight: bold; color: #c084fc; margin: 20px 0;">
                    ${tempPassword}
                </div>
                <p style="color: #94a3b8; font-size: 0.85rem; text-align: center;">
                    Please log in using this temporary password. You will be prompted to set a new password upon login.
                </p>
            </div>
        `,
        text: `Hi ${name || 'Member'},\n\nWelcome to FIT IS A MUST! Your temporary login password is: ${tempPassword}\n\nPlease log in at fitisamust.com using this password.`
    };

    return new Promise((resolve) => {
        transporter.sendMail(mailOptions, (error, info) => {
            if (error) {
                console.error('Error sending welcome email:', error);
                return resolve(false);
            }
            console.log('Welcome email sent successfully: %s', info.messageId);
            if (nodemailer.getTestMessageUrl(info)) console.log('Preview URL: %s', nodemailer.getTestMessageUrl(info));
            resolve(true);
        });
    });
}

// Helper: Send Password Recovery & Temporary Password Email
async function sendPasswordRecoveryEmail(recipientEmail, tempPassword, resetToken) {
    if (!transporter) return false;
    const sender = process.env.GMAIL_USER 
        ? `"FIT IS A MUST Support" <${process.env.GMAIL_USER}>` 
        : (process.env.SMTP_FROM_EMAIL || '"FIT IS A MUST Team" <noreply@fitisamust.com>');
    
    const resetUrl = `https://fitisamust.com/reset-password.html?token=${resetToken}`;

    const mailOptions = {
        from: sender,
        to: recipientEmail,
        subject: 'FIT IS A MUST - Password Reset & Recovery',
        html: `
            <div style="font-family: Arial, sans-serif; background: #0f172a; color: #ffffff; padding: 30px; border-radius: 10px; max-width: 500px; margin: 0 auto;">
                <h2 style="color: #38bdf8; text-align: center; margin-top: 0;">Password Reset Request 🔑</h2>
                <p style="color: #cbd5e1; font-size: 0.95rem;">We received a request to recover your password. Here is your temporary login password:</p>
                <div style="background: rgba(239, 68, 68, 0.15); border: 1px solid rgba(239, 68, 68, 0.4); padding: 16px; border-radius: 8px; font-size: 1.4rem; text-align: center; letter-spacing: 2px; font-weight: bold; color: #f87171; margin: 20px 0;">
                    ${tempPassword}
                </div>
                <p style="color: #cbd5e1; font-size: 0.9rem; text-align: center; margin-bottom: 25px;">
                    Or click the direct reset link below:
                </p>
                <div style="text-align: center; margin-bottom: 25px;">
                    <a href="${resetUrl}" style="background: #38bdf8; color: #0f172a; padding: 12px 24px; border-radius: 6px; font-weight: bold; text-decoration: none; display: inline-block;">
                        Reset Password Now
                    </a>
                </div>
                <p style="color: #94a3b8; font-size: 0.8rem; text-align: center;">
                    If you did not request this, please ignore this email or contact support.
                </p>
            </div>
        `,
        text: `FIT IS A MUST Password Reset Request\n\nYour temporary password is: ${tempPassword}\n\nReset link: ${resetUrl}`
    };

    return new Promise((resolve) => {
        transporter.sendMail(mailOptions, (error, info) => {
            if (error) {
                console.error('Error sending password recovery email:', error);
                return resolve(false);
            }
            console.log('Password recovery email sent: %s', info.messageId);
            if (nodemailer.getTestMessageUrl(info)) console.log('Preview URL: %s', nodemailer.getTestMessageUrl(info));
            resolve(true);
        });
    });
}

// Initialize SQLite Database (Netlify Serverless workaround)
const dbPath = path.join('/tmp', 'database.sqlite');
try {
    const possiblePaths = [
        path.join(__dirname, '../../database.sqlite'),
        path.join(__dirname, '../database.sqlite'),
        path.join(__dirname, 'database.sqlite'),
        path.join(process.cwd(), 'database.sqlite')
    ];
    let foundBundledDb = null;
    for (const p of possiblePaths) {
        if (fs.existsSync(p)) {
            foundBundledDb = p;
            break;
        }
    }

    if (foundBundledDb) {
        const bundledStat = fs.statSync(foundBundledDb);
        const tmpStat = fs.existsSync(dbPath) ? fs.statSync(dbPath) : null;
        if (!tmpStat || tmpStat.size === 0 || bundledStat.mtimeMs > tmpStat.mtimeMs) {
            fs.copyFileSync(foundBundledDb, dbPath);
            console.log(`Copied database from ${foundBundledDb} to ${dbPath}`);
        }
    }
} catch (e) {
    console.error("DB init copy error:", e);
}
const db = new Database(dbPath, { verbose: console.log });

console.log('Connected to the SQLite database.');

// Create members table if it doesn't exist
db.exec(`CREATE TABLE IF NOT EXISTS members (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password TEXT NOT NULL,
    purchase_date DATETIME DEFAULT CURRENT_TIMESTAMP
)`);

// Attempt to add password column to older tables (ignoring errors if it already exists)
try {
    db.exec(`ALTER TABLE members ADD COLUMN password TEXT`);
} catch (e) {
    // Ignore, column likely exists
}

try {
    db.exec(`ALTER TABLE members ADD COLUMN reset_token TEXT`);
    db.exec(`ALTER TABLE members ADD COLUMN reset_token_expires DATETIME`);
} catch (e) {
    // Ignore
}

try {
    db.exec(`ALTER TABLE members ADD COLUMN requires_password_change BOOLEAN DEFAULT 0`);
} catch (e) {
    // Ignore
}

try {
    db.exec(`ALTER TABLE members ADD COLUMN is_moderator BOOLEAN DEFAULT 0`);
} catch (e) {
    // Ignore
}

try {
    db.exec(`ALTER TABLE members ADD COLUMN forum_username TEXT`);
    db.exec(`ALTER TABLE members ADD COLUMN forum_password TEXT`);
} catch (e) {
    // Ignore
}

// Attempt to add meal_type column to older tables
try {
    db.exec(`ALTER TABLE food_logs ADD COLUMN meal_type TEXT DEFAULT 'Breakfast'`);
} catch (e) {
    // Ignore, column likely exists
}

// Create Member Dashboard Tables
db.exec(`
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
`);

// Seed default site settings, videos, and blogs if not already populated
(function seedSiteContent() {
    try {
        const defaultSettings = {
            admin_password_hash: bcrypt.hashSync(process.env.ADMIN_PASSWORD || 'Password123!', 10),
            hero_heading_prefix: 'Unlock the Secrets in',
            hero_heading_highlight: 'The Ultimate Guide',
            hero_description: 'Everything you need to know, packed into one comprehensive eBook. Purchase now to unlock exclusive member-only access to community and bonus materials.',
            social_twitter: '#',
            social_youtube: '#',
            social_instagram: '#',
            social_discord: '#'
        };

        const insertSetting = db.prepare('INSERT OR IGNORE INTO site_settings (key, value) VALUES (?, ?)');
        for (const [key, val] of Object.entries(defaultSettings)) {
            insertSetting.run(key, val);
        }

        const videoCount = db.prepare('SELECT COUNT(*) as count FROM site_videos').get().count;
        if (videoCount === 0) {
            const insertVideo = db.prepare('INSERT INTO site_videos (title, description, video_url, sort_order) VALUES (?, ?, ?, ?)');
            insertVideo.run('Placeholder Video Title 1', 'A brief description of what this video covers.', '#', 1);
            insertVideo.run('Placeholder Video Title 2', 'A brief description of what this video covers.', '#', 2);
            insertVideo.run('Placeholder Video Title 3', 'A brief description of what this video covers.', '#', 3);
        }

        const blogCount = db.prepare('SELECT COUNT(*) as count FROM site_blogs').get().count;
        if (blogCount === 0) {
            const insertBlog = db.prepare('INSERT INTO site_blogs (tag, title, excerpt, content, author) VALUES (?, ?, ?, ?, ?)');
            insertBlog.run(
                'Update',
                'Placeholder Blog Title 1',
                'A short excerpt from the blog post giving readers a taste of the content inside.',
                'Welcome to our first update! Use the Site Editor tab to write and publish full articles, workout guides, and nutrition deep dives for your readers.',
                'FIT IS A MUST Team'
            );
            insertBlog.run(
                'Tutorial',
                'Placeholder Blog Title 2',
                'A short excerpt from the blog post giving readers a taste of the content inside.',
                'Consistency in tracking your daily nutrition and macros is the foundation of sustainable progress. Here is how to make the most of your member dashboard and macro goals.',
                'FIT IS A MUST Team'
            );
            insertBlog.run(
                'News',
                'Placeholder Blog Title 3',
                'A short excerpt from the blog post giving readers a taste of the content inside.',
                'Stay tuned for new community challenges, video breakdowns, and exclusive member resources coming soon to FIT IS A MUST.',
                'FIT IS A MUST Team'
            );
        }
    } catch (err) {
        console.error('Error seeding default site content:', err.message);
    }
})();

// ---------------------------------------------------------------------------
// Durable member storage (Netlify Database / Postgres)
//
// The SQLite file above lives in /tmp and is reset on every cold start, so it
// cannot be the source of truth for paying members. Member accounts are stored
// in Netlify Database and mirrored into SQLite so the existing queries (forum
// joins, dashboards, etc.) keep working unchanged.
// ---------------------------------------------------------------------------
let pgDb = null;
function getPg() {
    if (pgDb) return pgDb;
    try {
        const { getDatabase } = require('@netlify/database');
        pgDb = getDatabase();
    } catch (err) {
        console.warn('Netlify Database unavailable, member data will not persist:', err.message);
        pgDb = null;
    }
    return pgDb;
}

const MEMBER_COLUMNS = ['id', 'name', 'email', 'password', 'purchase_date', 'reset_token', 'reset_token_expires', 'requires_password_change', 'is_moderator', 'forum_username', 'forum_password'];

function toSqliteDate(value) {
    if (!value) return null;
    const d = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(d.getTime())) return String(value);
    return d.toISOString().replace('T', ' ').slice(0, 19);
}

function mirrorMemberToSqlite(row) {
    if (!row) return;
    db.prepare(`INSERT OR REPLACE INTO members (id, name, email, password, purchase_date, reset_token, reset_token_expires, requires_password_change, is_moderator, forum_username, forum_password)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        row.id,
        row.name,
        row.email,
        row.password,
        toSqliteDate(row.purchase_date) || toSqliteDate(new Date()),
        row.reset_token || null,
        row.reset_token_expires || null,
        row.requires_password_change ? 1 : 0,
        row.is_moderator ? 1 : 0,
        row.forum_username || null,
        row.forum_password || null
    );
}

let initialMemberImport = null;
async function importBundledMembersOnce() {
    const pg = getPg();
    if (!pg) return;
    if (!initialMemberImport) {
        initialMemberImport = (async () => {
            // Carry over any members that only exist in the bundled SQLite file.
            // Existing Postgres rows always win (ON CONFLICT DO NOTHING).
            const localMembers = db.prepare(`SELECT ${MEMBER_COLUMNS.join(', ')} FROM members`).all();
            for (const m of localMembers) {
                await pg.sql`
                    INSERT INTO members (id, name, email, password, purchase_date, reset_token, reset_token_expires, requires_password_change, is_moderator, forum_username, forum_password)
                    VALUES (${m.id}, ${m.name}, ${m.email}, ${m.password || ''}, ${m.purchase_date ? new Date(m.purchase_date.replace(' ', 'T') + 'Z') : new Date()}, ${m.reset_token || null}, ${m.reset_token_expires || null}, ${!!m.requires_password_change}, ${!!m.is_moderator}, ${m.forum_username || null}, ${m.forum_password || null})
                    ON CONFLICT DO NOTHING`;
            }
            await pg.sql`SELECT setval(pg_get_serial_sequence('members', 'id'), GREATEST((SELECT COALESCE(MAX(id), 0) FROM members), 1))`;
        })().catch((err) => {
            initialMemberImport = null;
            throw err;
        });
    }
    return initialMemberImport;
}

let lastMemberSync = 0;
async function syncMembersFromPg(force = false) {
    const pg = getPg();
    if (!pg) return;
    if (!force && Date.now() - lastMemberSync < 3000) return;
    await importBundledMembersOnce();
    const rows = await pg.sql`SELECT * FROM members ORDER BY id ASC`;
    const tx = db.transaction((list) => { for (const r of list) mirrorMemberToSqlite(r); });
    tx(rows);
    lastMemberSync = Date.now();
}

// Write the current SQLite state of a member back to Postgres.
async function persistMember(memberId) {
    const pg = getPg();
    if (!pg || !memberId) return;
    const m = db.prepare(`SELECT ${MEMBER_COLUMNS.join(', ')} FROM members WHERE id = ?`).get(memberId);
    if (!m) return;
    try {
        await pg.sql`
            UPDATE members SET
                name = ${m.name},
                email = ${m.email},
                password = ${m.password || ''},
                reset_token = ${m.reset_token || null},
                reset_token_expires = ${m.reset_token_expires || null},
                requires_password_change = ${!!m.requires_password_change},
                is_moderator = ${!!m.is_moderator},
                forum_username = ${m.forum_username || null},
                forum_password = ${m.forum_password || null}
            WHERE id = ${m.id}`;
    } catch (err) {
        console.error('Failed to persist member to Netlify Database:', err.message);
    }
}

// Make sure every API request sees up-to-date member accounts.
const FORCE_SYNC_PATHS = /\/api\/(login|force-password-change|forgot-password|reset-password|checkout-session|forum|member\/forum-settings)/;
app.use(async (req, res, next) => {
    try {
        await syncMembersFromPg(FORCE_SYNC_PATHS.test(req.url));
    } catch (err) {
        console.error('Member sync from Netlify Database failed:', err.cause?.message || err.message);
    }
    next();
});

// ---------------------------------------------------------------------------
// Stripe: eBook purchase -> member access
// ---------------------------------------------------------------------------
const EBOOK_PRICE_CENTS = 2999; // $29.99

function stripeConfigured() {
    return !!process.env.STRIPE_SECRET_KEY;
}

// Demo checkout is used only when STRIPE_SECRET_KEY is missing, and never on the
// production site (so nobody can get free access on fitisamust.com).
function isProductionRequest(req) {
    if (process.env.CONTEXT === 'production') return true;
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();
    return host === 'fitisamust.com' || host === 'www.fitisamust.com';
}
function mockCheckoutAllowed(req) {
    return !stripeConfigured() && !isProductionRequest(req);
}

function getSiteOrigin(req) {
    if (req.headers.origin) return req.headers.origin;
    const host = req.headers['x-forwarded-host'] || req.headers.host;
    if (host) return `${req.headers['x-forwarded-proto'] || 'https'}://${host}`;
    return process.env.URL || 'https://fitisamust.com';
}

// Creates the member account (if needed) for a paid Checkout Session.
// Safe to call multiple times for the same session (webhook + success page).
async function fulfillCheckoutSession(session) {
    if (!session || session.payment_status !== 'paid') {
        return { paid: false };
    }
    const email = (session.customer_details?.email || session.customer_email || '').trim();
    const name = (session.customer_details?.name || '').trim() || 'Valued Member';
    if (!email) throw new Error('Checkout session has no customer email.');

    const pg = getPg();
    if (!pg) throw new Error('Member database is unavailable.');

    await importBundledMembersOnce();

    // Find or create the member account.
    let [member] = await pg.sql`SELECT * FROM members WHERE LOWER(email) = LOWER(${email}) LIMIT 1`;
    let created = false;
    let tempPassword = null;
    if (!member) {
        tempPassword = crypto.randomBytes(5).toString('hex');
        const hashedPassword = bcrypt.hashSync(tempPassword, 10);
        const inserted = await pg.sql`
            INSERT INTO members (name, email, password, requires_password_change)
            VALUES (${name}, ${email}, ${hashedPassword}, ${true})
            ON CONFLICT (email) DO NOTHING
            RETURNING *`;
        if (inserted.length) {
            member = inserted[0];
            created = true;
        } else {
            [member] = await pg.sql`SELECT * FROM members WHERE email = ${email} LIMIT 1`;
            tempPassword = null;
        }
    }

    // Record the purchase exactly once.
    const recorded = await pg.sql`
        INSERT INTO purchases (stripe_session_id, member_id, email, amount_total, currency)
        VALUES (${session.id}, ${member.id}, ${email}, ${session.amount_total ?? null}, ${session.currency || null})
        ON CONFLICT (stripe_session_id) DO NOTHING
        RETURNING id`;

    mirrorMemberToSqlite(member);

    if (created) {
        console.log(`Created member ${member.id} for Stripe session ${session.id}`);
        sendInitialTempPasswordEmail(member.name, member.email, tempPassword).catch((err) => console.error('Welcome email failed:', err.message));
    } else if (recorded.length) {
        console.log(`Recorded additional purchase for existing member ${member.id}`);
    }

    return { paid: true, member, created };
}

// Stripe Checkout Endpoint
app.post('/api/create-checkout-session', async (req, res) => {
    if (!stripeConfigured()) {
        if (mockCheckoutAllowed(req)) {
            return res.json({ id: null, url: '/mock-checkout.html', mock: true });
        }
        return res.status(503).json({ error: 'Payments are not configured yet. Please try again later.' });
    }
    try {
        const origin = getSiteOrigin(req);
        const lineItem = process.env.STRIPE_PRICE_ID
            ? { price: process.env.STRIPE_PRICE_ID, quantity: 1 }
            : {
                price_data: {
                    currency: 'usd',
                    product_data: {
                        name: 'FIT IS A MUST - The Ultimate Guide',
                        description: 'eBook and Lifetime Member Access',
                    },
                    unit_amount: EBOOK_PRICE_CENTS,
                },
                quantity: 1,
            };

        const session = await stripe.checkout.sessions.create({
            line_items: [lineItem],
            mode: 'payment',
            customer_creation: 'always',
            billing_address_collection: 'auto',
            success_url: `${origin}/success.html?session_id={CHECKOUT_SESSION_ID}`,
            cancel_url: `${origin}/cancel.html`,
        });

        res.json({ id: session.id, url: session.url });
    } catch (err) {
        console.error('Error creating checkout session:', err.message);
        res.status(500).json({ error: 'Failed to create checkout session.' });
    }
});

// Success page verification: confirms payment with Stripe, grants access and
// returns a one-time link so a brand-new member can set their password right away.
async function buildAccessResponse(member, sessionCreatedMs) {
    let setupUrl = null;
    const sessionAgeMs = Date.now() - sessionCreatedMs;
    if (member.requires_password_change && sessionAgeMs < 24 * 60 * 60 * 1000) {
        const token = crypto.randomBytes(24).toString('hex');
        const expires = new Date(Date.now() + 60 * 60 * 1000).toISOString();
        db.prepare('UPDATE members SET reset_token = ?, reset_token_expires = ? WHERE id = ?').run(token, expires, member.id);
        await persistMember(member.id);
        setupUrl = `/reset-password.html?token=${token}&welcome=1`;
    }
    return {
        status: 'paid',
        email: member.email,
        name: member.name,
        newMember: !!member.requires_password_change,
        setupUrl
    };
}

// DEMO ONLY: simulates a successful Stripe payment while STRIPE_SECRET_KEY is unset.
app.post('/api/mock-checkout/complete', async (req, res) => {
    setNoCacheHeaders(res);
    if (!mockCheckoutAllowed(req)) {
        return res.status(403).json({ error: 'Demo checkout is disabled.' });
    }
    const email = String(req.body?.email || '').trim();
    const name = String(req.body?.name || '').trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return res.status(400).json({ error: 'Please enter a valid email address.' });
    }
    try {
        const fakeSession = {
            id: `cs_mock_${crypto.randomBytes(12).toString('hex')}`,
            payment_status: 'paid',
            customer_details: { email, name },
            amount_total: EBOOK_PRICE_CENTS,
            currency: 'usd'
        };
        await fulfillCheckoutSession(fakeSession);
        res.json({ success: true, redirectUrl: `/success.html?session_id=${fakeSession.id}` });
    } catch (err) {
        console.error('Demo checkout failed:', err.cause?.message || err.message);
        res.status(500).json({ error: 'Demo checkout failed.' });
    }
});

app.get('/api/checkout-session/:sessionId', async (req, res) => {
    setNoCacheHeaders(res);
    const { sessionId } = req.params;
    if (!/^cs_[A-Za-z0-9_]+$/.test(sessionId || '')) {
        return res.status(400).json({ error: 'Invalid checkout session.' });
    }

    if (sessionId.startsWith('cs_mock_')) {
        if (!mockCheckoutAllowed(req)) return res.status(403).json({ error: 'Demo checkout is disabled.' });
        try {
            const pg = getPg();
            const [row] = await pg.sql`
                SELECT m.*, p.created_at AS purchased_at FROM purchases p
                JOIN members m ON m.id = p.member_id
                WHERE p.stripe_session_id = ${sessionId} LIMIT 1`;
            if (!row) return res.status(404).json({ error: 'Checkout session not found.' });
            mirrorMemberToSqlite(row);
            return res.json({ ...(await buildAccessResponse(row, new Date(row.purchased_at).getTime())), mock: true });
        } catch (err) {
            console.error('Demo session verification failed:', err.message);
            return res.status(500).json({ error: 'Could not verify your demo purchase.' });
        }
    }

    if (!stripeConfigured()) {
        return res.status(503).json({ error: 'Payments are not configured.' });
    }
    try {
        const session = await stripe.checkout.sessions.retrieve(sessionId);
        const result = await fulfillCheckoutSession(session);
        if (!result.paid) {
            return res.json({ status: 'pending', message: 'Payment has not completed yet.' });
        }
        res.json(await buildAccessResponse(result.member, session.created * 1000));
    } catch (err) {
        console.error('Checkout session verification failed:', err.message);
        res.status(500).json({ error: 'Could not verify your payment. Please contact support.' });
    }
});

// Stripe Webhook Endpoint (point a Stripe webhook for checkout.session.completed
// and checkout.session.async_payment_succeeded at /api/webhook)
app.post('/api/webhook', async (req, res) => {
    if (!stripeConfigured()) return res.status(503).json({ error: 'Payments are not configured.' });
    try {
        let sessionId;
        let eventType;
        if (process.env.STRIPE_WEBHOOK_SECRET) {
            const event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], process.env.STRIPE_WEBHOOK_SECRET);
            eventType = event.type;
            sessionId = event.data?.object?.id;
        } else {
            // Without a signing secret, never trust the payload: re-fetch the session from Stripe below.
            const payload = JSON.parse(Buffer.isBuffer(req.body) ? req.body.toString('utf8') : (typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {})));
            eventType = payload.type;
            sessionId = payload.data?.object?.id;
        }

        if ((eventType === 'checkout.session.completed' || eventType === 'checkout.session.async_payment_succeeded') && sessionId) {
            const session = await stripe.checkout.sessions.retrieve(sessionId);
            await fulfillCheckoutSession(session);
        }
        res.json({ received: true });
    } catch (err) {
        console.error('Stripe webhook error:', err.message);
        res.status(400).json({ error: 'Webhook processing failed.' });
    }
});

// Login Endpoint
app.post('/api/login', (req, res) => {
    const { email, password } = req.body;
    
    if (!email || !password) {
        return res.status(400).json({ error: 'Email and password are required.' });
    }

    try {
        const stmt = db.prepare(`SELECT * FROM members WHERE email = ?`);
        const user = stmt.get(email);
        
        if (!user) {
            return res.status(403).json({ error: 'Invalid email or password.' });
        }
        
        const isMatch = bcrypt.compareSync(password, user.password || '');
        if (!isMatch) {
            return res.status(403).json({ error: 'Invalid email or password.' });
        }
        
        if (user.requires_password_change) {
            return res.status(403).json({ requiresPasswordChange: true, email: user.email, tempPassword: password, message: 'Please create a new password.' });
        }
        
        console.log(`User ${email} successfully logged in.`);
        res.status(200).json({ message: 'Login successful!', user: { id: user.id, name: user.name, email: user.email } });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Internal server error.' });
    }
});

// Force Password Change
app.post('/api/force-password-change', async (req, res) => {
    const { email, tempPassword, newPassword } = req.body;
    if (!email || !tempPassword || !newPassword) return res.status(400).json({ error: 'All fields are required.' });

    try {
        const user = db.prepare(`SELECT * FROM members WHERE email = ?`).get(email);
        if (!user) return res.status(403).json({ error: 'Invalid credentials.' });

        const isMatch = bcrypt.compareSync(tempPassword, user.password || '');
        if (!isMatch || !user.requires_password_change) {
            return res.status(403).json({ error: 'Invalid credentials or change not required.' });
        }

        const salt = bcrypt.genSaltSync(10);
        const hashedPassword = bcrypt.hashSync(newPassword, salt);

        db.prepare(`UPDATE members SET password = ?, requires_password_change = 0 WHERE email = ?`).run(hashedPassword, email);
        await persistMember(user.id);

        res.json({ message: 'Password updated successfully!', user: { id: user.id, name: user.name, email: user.email } });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Internal server error.' });
    }
});

// Forgot Password
app.post('/api/forgot-password', async (req, res) => {
    const { email } = req.body;
    if (!email) return res.status(400).json({ error: 'Email is required' });

    try {
        const user = db.prepare('SELECT id, name FROM members WHERE email = ?').get(email);
        if (!user) {
            return res.json({ message: 'If an account with that email exists, a password recovery email has been sent.' });
        }

        const tempPassword = crypto.randomBytes(4).toString('hex');
        const salt = bcrypt.genSaltSync(10);
        const hashedPassword = bcrypt.hashSync(tempPassword, salt);
        const token = crypto.randomBytes(20).toString('hex');
        const expires = new Date(Date.now() + 3600000).toISOString(); // 1 hour

        db.prepare('UPDATE members SET password = ?, requires_password_change = 1, reset_token = ?, reset_token_expires = ? WHERE id = ?').run(hashedPassword, token, expires, user.id);
        await persistMember(user.id);

        await sendPasswordRecoveryEmail(email, tempPassword, token);

        res.json({ message: 'If an account with that email exists, a password recovery email has been sent.' });
    } catch (err) {
        console.error('Forgot password error:', err);
        res.status(500).json({ error: 'Internal server error.' });
    }
});

// Reset Password
app.post('/api/reset-password', async (req, res) => {
    const { token, newPassword } = req.body;
    if (!token || !newPassword) return res.status(400).json({ error: 'Token and new password are required' });

    try {
        const user = db.prepare('SELECT id, name, email FROM members WHERE reset_token = ? AND reset_token_expires > ?').get(token, new Date().toISOString());
        
        if (!user) {
            return res.status(400).json({ error: 'Invalid or expired password reset token.' });
        }

        const salt = bcrypt.genSaltSync(10);
        const hashedPassword = bcrypt.hashSync(newPassword, salt);

        db.prepare('UPDATE members SET password = ?, requires_password_change = 0, reset_token = NULL, reset_token_expires = NULL WHERE id = ?').run(hashedPassword, user.id);
        await persistMember(user.id);

        res.json({ message: 'Password has been successfully reset. You may now log in.', user: { id: user.id, name: user.name, email: user.email } });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Internal server error.' });
    }
});

// --- Dashboard Endpoints ---

// Update Intake Profile
app.post('/api/intake', (req, res) => {
    const { memberId, gender, age, height, weight, activityLevel, goal } = req.body;
    try {
        const weightKg = weight * 0.453592;
        const heightCm = height * 2.54;
        let bmr = (10 * weightKg) + (6.25 * heightCm) - (5 * age);
        bmr += (gender === 'Male') ? 5 : -161;

        let activityMultiplier = 1.2;
        if (activityLevel === 'Lightly Active') activityMultiplier = 1.375;
        else if (activityLevel === 'Moderately Active') activityMultiplier = 1.55;
        else if (activityLevel === 'Very Active') activityMultiplier = 1.725;

        let tdee = bmr * activityMultiplier;

        let targetCal = tdee;
        if (goal === 'Fat Loss') targetCal -= 500;
        else if (goal === 'Muscle Gain') targetCal += 300;
        
        targetCal = Math.round(targetCal);
        const targetPro = Math.round(weight); // 1g per lb
        const targetFat = Math.round((targetCal * 0.25) / 9);
        const targetCarb = Math.round((targetCal - (targetPro * 4) - (targetFat * 9)) / 4);

        const stmt = db.prepare(`
            INSERT OR REPLACE INTO intake_profiles (member_id, gender, age, height, weight, activity_level, goal, target_cal, target_pro, target_carb, target_fat)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        stmt.run(memberId, gender, age, height, weight, activityLevel, goal, targetCal, targetPro, targetCarb, targetFat);

        res.json({ message: 'Intake profile saved successfully' });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to update intake profile.' });
    }
});

// Get Dashboard Data
app.get('/api/dashboard/:memberId', (req, res) => {
    const { memberId } = req.params;
    const clientDate = req.query.date || req.query.log_date;
    try {
        const member = db.prepare('SELECT name, email FROM members WHERE id = ?').get(memberId);
        if (!member) return res.status(404).json({ error: 'Member not found' });

        const goals = db.prepare('SELECT * FROM goals WHERE member_id = ? ORDER BY created_at DESC LIMIT 1').get(memberId);
        const intake_profile = db.prepare('SELECT * FROM intake_profiles WHERE member_id = ?').get(memberId);
        
        let food_logs;
        if (clientDate) {
            food_logs = db.prepare(`SELECT * FROM food_logs WHERE member_id = ? AND (log_date = ? OR log_date = DATE('now', 'localtime') OR log_date = DATE('now')) ORDER BY id ASC`).all(memberId, clientDate);
        } else {
            food_logs = db.prepare(`SELECT * FROM food_logs WHERE member_id = ? AND (log_date = DATE('now', 'localtime') OR log_date = DATE('now')) ORDER BY id ASC`).all(memberId);
        }
        
        // Fetch historical weight logs
        const weight_logs = db.prepare('SELECT * FROM weight_logs WHERE member_id = ? ORDER BY log_date DESC, id DESC').all(memberId);

        // Fetch macro totals
        const weekly_macros = db.prepare(`
            SELECT SUM(calories) as cal, SUM(protein) as pro, SUM(carbs) as carb, SUM(fat) as fat 
            FROM food_logs 
            WHERE member_id = ? AND log_date >= DATE('now', 'localtime', '-7 days')
        `).get(memberId) || { cal: 0, pro: 0, carb: 0, fat: 0 };

        const yearly_macros = db.prepare(`
            SELECT SUM(calories) as cal, SUM(protein) as pro, SUM(carbs) as carb, SUM(fat) as fat 
            FROM food_logs 
            WHERE member_id = ?
        `).get(memberId) || { cal: 0, pro: 0, carb: 0, fat: 0 };

        res.json({ member, goals, intake_profile, food_logs, weight_logs, weekly_macros, yearly_macros });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to fetch dashboard data.' });
    }
});

// Search Global Foods
app.get('/api/food/search', (req, res) => {
    const query = req.query.q;
    if (!query) return res.json([]);
    try {
        const altQuery = query.toLowerCase().replace(/pilsberry|pillsberry|pilsbury/g, 'pillsbury');
        const stmt = db.prepare(`SELECT * FROM global_foods WHERE name LIKE ? OR name LIKE ? LIMIT 50`);
        const foods = stmt.all(`%${query}%`, `%${altQuery}%`);
        res.json(foods);
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to search foods.' });
    }
});

// Fetch Previously Logged Foods for Member History
app.get('/api/food/history/:memberId', (req, res) => {
    const { memberId } = req.params;
    try {
        const history = db.prepare(`
            SELECT food_name, calories, protein, carbs, fat, meal_type, MAX(id) as last_id
            FROM food_logs
            WHERE member_id = ?
            GROUP BY LOWER(food_name)
            ORDER BY last_id DESC
            LIMIT 50
        `).all(memberId);
        res.json(history);
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to fetch food history.' });
    }
});

// AI Food Macro Estimator (Gemini AI Integration)
app.post('/api/food/ai-estimate', async (req, res) => {
    const { query } = req.body;
    if (!query || !query.trim()) {
        return res.status(400).json({ error: 'Food query string is required.' });
    }

    const cleanQuery = query.trim();
    const apiKey = process.env.GEMINI_API_KEY;
    const geminiBase = (process.env.GOOGLE_GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');

    if (apiKey) {
        try {
            const promptText = `Act as an expert nutritionist. Provide accurate nutritional estimates for standard 1 serving of "${cleanQuery}". Respond ONLY with valid, unformatted raw JSON matching this exact structure with numeric values: {"name": "${cleanQuery} (1 serving)", "calories": 250, "protein": 15, "carbs": 30, "fat": 8}. Do not include markdown code block formatting or backticks.`;

            const geminiRes = await fetch(`${geminiBase}/v1beta/models/gemini-3-flash-preview:generateContent`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
                body: JSON.stringify({
                    contents: [{
                        parts: [{ text: promptText }]
                    }],
                    generationConfig: {
                        responseMimeType: "application/json"
                    }
                })
            });

            if (geminiRes.ok) {
                const geminiData = await geminiRes.json();
                const rawText = geminiData.candidates?.[0]?.content?.parts?.[0]?.text;
                if (rawText) {
                    const cleanJson = rawText.replace(/```json|```/g, '').trim();
                    const parsed = JSON.parse(cleanJson);
                    return res.json({
                        success: true,
                        source: 'Google Gemini AI',
                        name: parsed.name || `${cleanQuery} (1 serving)`,
                        calories: Math.round(Number(parsed.calories) || 0),
                        protein: Math.round(Number(parsed.protein) || 0),
                        carbs: Math.round(Number(parsed.carbs) || 0),
                        fat: Math.round(Number(parsed.fat) || 0)
                    });
                }
            }
        } catch (err) {
            console.error('Gemini API call error:', err);
        }
    }

    // Heuristic fallback if GEMINI_API_KEY is not set or API error occurs
    const formattedName = cleanQuery.charAt(0).toUpperCase() + cleanQuery.slice(1);
    res.json({
        success: true,
        source: 'Nutritional Heuristic',
        name: `${formattedName} (1 serving)`,
        calories: 250,
        protein: 12,
        carbs: 30,
        fat: 9
    });
});

// Update Goal
app.post('/api/goals', (req, res) => {
    const { memberId, goalType, targetValue, currentValue } = req.body;
    try {
        const stmt = db.prepare('INSERT INTO goals (member_id, goal_type, target_value, current_value) VALUES (?, ?, ?, ?)');
        stmt.run(memberId, goalType, targetValue, currentValue || 0);
        res.json({ message: 'Goal updated successfully' });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to update goal.' });
    }
});

// Log Food
app.post('/api/food', (req, res) => {
    const { memberId, foodName, calories, protein, carbs, fat, mealType, logDate } = req.body;
    try {
        const todayStr = new Date().toISOString().split('T')[0];
        const targetDate = logDate || todayStr;
        const stmt = db.prepare("INSERT INTO food_logs (member_id, food_name, calories, protein, carbs, fat, meal_type, log_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
        const result = stmt.run(memberId, foodName, calories, protein, carbs, fat, mealType || 'Breakfast', targetDate);
        res.json({ message: 'Food logged successfully', id: result.lastInsertRowid });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to log food.' });
    }
});

// Delete Food
app.delete('/api/food/:id', (req, res) => {
    const { id } = req.params;
    try {
        const stmt = db.prepare('DELETE FROM food_logs WHERE id = ?');
        stmt.run(id);
        res.json({ message: 'Food deleted successfully' });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to delete food.' });
    }
});

// Update Food
app.put('/api/food/:id', (req, res) => {
    const { id } = req.params;
    const { foodName, calories, protein, carbs, fat, mealType } = req.body;
    try {
        const stmt = db.prepare('UPDATE food_logs SET food_name = ?, calories = ?, protein = ?, carbs = ?, fat = ?, meal_type = ? WHERE id = ?');
        stmt.run(foodName, calories, protein, carbs, fat, mealType, id);
        res.json({ message: 'Food updated successfully' });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to update food.' });
    }
});

function recordDailyWeight(memberId, weightVal, source) {
    const todayLog = db.prepare("SELECT id, weight FROM weight_logs WHERE member_id = ? AND log_date = DATE('now', 'localtime') ORDER BY id DESC LIMIT 1").get(memberId);
    if (todayLog) {
        db.prepare("UPDATE weight_logs SET weight = ?, source = COALESCE(?, source) WHERE id = ?").run(weightVal, source || 'Manual Input', todayLog.id);
    } else {
        db.prepare("INSERT INTO weight_logs (member_id, weight, log_date, source) VALUES (?, ?, DATE('now', 'localtime'), ?)").run(memberId, weightVal, source || 'Manual Input');
    }
    db.prepare('UPDATE intake_profiles SET weight = ? WHERE member_id = ?').run(weightVal, memberId);
}

// Log Weight
app.post('/api/weight', (req, res) => {
    const { memberId, weight, source } = req.body;
    try {
        const weightVal = parseFloat(weight);
        recordDailyWeight(memberId, weightVal, source || 'Manual Input');
        res.json({ message: 'Weight logged successfully' });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to log weight.' });
    }
});

app.put('/api/weight/:id', (req, res) => {
    const { weight, memberId, source } = req.body;
    try {
        const weightVal = parseFloat(weight);
        const logId = req.params.id;
        const stmt = db.prepare('UPDATE weight_logs SET weight = ?, source = COALESCE(?, source) WHERE id = ?');
        stmt.run(weightVal, source || 'Manual Input', logId);

        let targetMemberId = memberId;
        if (!targetMemberId) {
            const log = db.prepare('SELECT member_id FROM weight_logs WHERE id = ?').get(logId);
            if (log) targetMemberId = log.member_id;
        }
        if (targetMemberId) {
            db.prepare('UPDATE intake_profiles SET weight = ? WHERE member_id = ?').run(weightVal, targetMemberId);
        }
        res.json({ message: 'Weight updated successfully' });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to update weight.' });
    }
});

app.delete('/api/weight/:id', (req, res) => {
    try {
        const stmt = db.prepare('DELETE FROM weight_logs WHERE id = ?');
        stmt.run(req.params.id);
        res.json({ message: 'Weight deleted successfully' });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to delete weight.' });
    }
});

// --- Integrations & Automatic Scale / Health Webhooks ---

// Get Member Integrations
app.get('/api/integrations/:memberId', (req, res) => {
    try {
        const rows = db.prepare('SELECT provider, status, last_synced_at FROM member_integrations WHERE member_id = ?').all(req.params.memberId);
        res.json({ integrations: rows });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to fetch integrations.' });
    }
});

// Update / Connect Integration
app.post('/api/integrations/connect', (req, res) => {
    const { memberId, provider } = req.body;
    if (!memberId || !provider) return res.status(400).json({ error: 'memberId and provider required.' });
    try {
        const stmt = db.prepare(`
            INSERT INTO member_integrations (member_id, provider, status, last_synced_at)
            VALUES (?, ?, 'active', CURRENT_TIMESTAMP)
            ON CONFLICT(member_id, provider) DO UPDATE SET status = 'active', last_synced_at = CURRENT_TIMESTAMP
        `);
        stmt.run(memberId, provider);
        res.json({ message: `Successfully connected ${provider}`, provider });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to connect integration.' });
    }
});

// Direct Health App / Bluetooth / Scale Sync Endpoint
app.post('/api/integrations/sync-weight', (req, res) => {
    const { memberId, weight, provider } = req.body;
    if (!memberId || !weight) return res.status(400).json({ error: 'memberId and weight required.' });
    try {
        const weightVal = parseFloat(weight);
        recordDailyWeight(memberId, weightVal, provider || 'Wearable Sync');

        if (provider) {
            const intStmt = db.prepare(`
                INSERT INTO member_integrations (member_id, provider, status, last_synced_at)
                VALUES (?, ?, 'active', CURRENT_TIMESTAMP)
                ON CONFLICT(member_id, provider) DO UPDATE SET status = 'active', last_synced_at = CURRENT_TIMESTAMP
            `);
            intStmt.run(memberId, provider);
        }

        res.json({ message: 'Weight synced successfully via integration!', weight: weightVal });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to sync weight.' });
    }
});

// Google Fit / Health Connect Pull Endpoint
app.post('/api/integrations/google-fit/pull', async (req, res) => {
    const { memberId, accessToken, weight } = req.body;
    const targetMemberId = memberId || 3;

    try {
        let weightVal = null;
        let token = accessToken;

        if (!token) {
            const row = db.prepare("SELECT access_token FROM member_integrations WHERE member_id = ? AND provider LIKE '%Google%'").get(targetMemberId);
            if (row) token = row.access_token;
        }

        // 1. Direct weight value passed from Health Connect client bridge
        if (weight) {
            weightVal = parseFloat(weight);
        } else if (req.body.point || req.body.weightInKg || req.body.weight_lbs) {
            // Parse payload
            const parsed = parseScaleWeightPayload(req);
            weightVal = parsed.weightVal;
        } else if (token) {
            // Fetch from Google Fitness REST API
            const startTimeNs = (Date.now() - 86400000) * 1000000; // Last 24h
            const endTimeNs = Date.now() * 1000000;
            const datasetId = `${startTimeNs}-${endTimeNs}`;
            const fitUrl = `https://www.googleapis.com/fitness/v1/users/me/dataSources/derived:com.google.weight:com.google.android.gms:merge_weight/datasets/${datasetId}`;
            
            const googleRes = await fetch(fitUrl, {
                headers: { 'Authorization': `Bearer ${token}` }
            });

            if (googleRes.ok) {
                const fitData = await googleRes.json();
                if (fitData.point && fitData.point.length > 0) {
                    const lastPt = fitData.point[fitData.point.length - 1];
                    const fpVal = lastPt.value?.[0]?.fpVal;
                    if (fpVal) {
                        weightVal = fpVal < 250 ? fpVal * 2.20462 : fpVal;
                    }
                }
            }
        }


        if (weightVal && weightVal > 0) {
            const finalWeight = parseFloat(weightVal.toFixed(1));
            recordDailyWeight(targetMemberId, finalWeight, 'Google Fit / Health Connect');

            db.prepare(`
                INSERT INTO member_integrations (member_id, provider, status, last_synced_at)
                VALUES (?, 'Google Fit / Health Connect', 'active', CURRENT_TIMESTAMP)
                ON CONFLICT(member_id, provider) DO UPDATE SET status = 'active', last_synced_at = CURRENT_TIMESTAMP
            `).run(targetMemberId);

            return res.json({
                success: true,
                message: 'Successfully pulled weight reading from Google Health / Google Fit!',
                weight: finalWeight,
                provider: 'Google Fit / Health Connect'
            });
        }

        return res.status(400).json({
            success: false,
            message: 'No weight reading payload or active Google Fit OAuth access token provided. Please enter your morning scale weight reading to sync.'
        });
    } catch (err) {
        console.error('Google Fit Pull Error:', err.message);
        res.status(500).json({ error: 'Failed to pull Google Fit weight data.' });
    }
});

// --- Garmin Connect & Scale Webhook Engine ---

// Verification endpoint for Garmin Connect / Google Health APIs
app.get(['/api/webhooks/garmin', '/api/webhooks/weight', '/api/webhooks/google-fit', '/api/webhooks/google-health'], (req, res) => {
    if (req.query['hub.challenge']) {
        return res.send(req.query['hub.challenge']);
    }
    res.json({ status: 'active', service: 'Garmin / Google Health Connect Weight Webhook Listener' });
});

function parseScaleWeightPayload(req) {
    const body = req.body || {};
    const query = req.query || {};

    let memberId = body.memberId || body.member_id || query.memberId || query.member_id;
    let email = body.email || query.email;
    let userId = body.userId || body.user_id || body.garmin_id || query.userId;
    let source = body.source || query.source || body.provider || query.provider;

    if (!source) {
        const path = req.path || req.originalUrl || '';
        if (path.includes('google') || path.includes('fit')) {
            source = 'Google Fit / Health Connect';
        } else {
            source = 'Garmin Connect';
        }
    }

    let weightVal = null;

    // Check Garmin Health API bodyComps array
    if (body.bodyComps && Array.isArray(body.bodyComps) && body.bodyComps.length > 0) {
        const comp = body.bodyComps[0];
        if (comp.userId && !userId) userId = comp.userId;
        if (comp.weightInGrams) {
            weightVal = comp.weightInGrams / 453.59237;
        } else if (comp.weightInKg) {
            weightVal = comp.weightInKg * 2.20462;
        } else if (comp.weight) {
            weightVal = parseFloat(comp.weight);
        }
    }

    // Check Google Fit / Health Connect dataset points
    if (!weightVal && body.point && Array.isArray(body.point) && body.point.length > 0) {
        const p = body.point[0];
        if (p.value && Array.isArray(p.value) && p.value.length > 0) {
            const val = p.value[0];
            if (val.fpVal) {
                weightVal = val.fpVal * 2.20462;
            }
        }
    }
    if (!weightVal && body.weight && typeof body.weight === 'object') {
        if (body.weight.inPounds || body.weight.in_lbs) {
            weightVal = parseFloat(body.weight.inPounds || body.weight.in_lbs);
        } else if (body.weight.inKilograms || body.weight.in_kg) {
            weightVal = parseFloat(body.weight.inKilograms || body.weight.in_kg) * 2.20462;
        }
    }

    // Direct properties
    if (!weightVal) {
        if (body.weightInGrams || query.weightInGrams) {
            weightVal = parseFloat(body.weightInGrams || query.weightInGrams) / 453.59237;
        } else if (body.weightInKg || body.weight_kg || query.weightInKg) {
            weightVal = parseFloat(body.weightInKg || body.weight_kg || query.weightInKg) * 2.20462;
        } else if (body.weight_lbs || (body.weight && typeof body.weight !== 'object') || query.weight) {
            let w = parseFloat(body.weight_lbs || body.weight || query.weight);
            const unit = (body.unit || query.unit || '').toLowerCase();
            if (unit === 'kg' || unit === 'kilograms') {
                w = w * 2.20462;
            }
            weightVal = w;
        }
    }

    return {
        memberId: memberId ? parseInt(memberId, 10) : null,
        email,
        userId,
        source,
        weightVal: weightVal && !isNaN(weightVal) && weightVal > 0 ? parseFloat(weightVal.toFixed(1)) : null
    };
}

// Webhook Endpoint (Accepts automated weight payloads from Garmin Connect, Google Fit, Withings, Terra API, Fitbit, Apple Health)
app.post(['/api/webhooks/garmin', '/api/webhooks/weight', '/api/webhooks/google-fit', '/api/webhooks/google-health'], (req, res) => {
    try {
        const { memberId, email, source, weightVal } = parseScaleWeightPayload(req);

        let targetMemberId = memberId;
        if (!targetMemberId && email) {
            const user = db.prepare('SELECT id FROM members WHERE email = ?').get(email);
            if (user) targetMemberId = user.id;
        }
        if (!targetMemberId) {
            const defaultUser = db.prepare('SELECT id FROM members ORDER BY id ASC LIMIT 1').get();
            targetMemberId = defaultUser ? defaultUser.id : 3;
        }

        if (weightVal && weightVal > 0) {
            recordDailyWeight(targetMemberId, weightVal, source || 'Google Fit / Health Connect');

            const intStmt = db.prepare(`
                INSERT INTO member_integrations (member_id, provider, status, last_synced_at)
                VALUES (?, ?, 'active', CURRENT_TIMESTAMP)
                ON CONFLICT(member_id, provider) DO UPDATE SET status = 'active', last_synced_at = CURRENT_TIMESTAMP
            `);
            intStmt.run(targetMemberId, source || 'Google Fit / Health Connect');

            return res.json({ success: true, message: `${source || 'Google Health'} scale weight synced successfully`, memberId: targetMemberId, weight: weightVal });
        } else {
            return res.json({ success: true, message: 'Webhook active (no new scale weight payload)' });
        }
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Webhook processing failed.' });
    }
});

// --- Forum Endpoints ---

// Get member forum settings
app.get('/api/member/forum-settings/:memberId', (req, res) => {
    try {
        const member = db.prepare('SELECT id, name, email, forum_username, forum_password FROM members WHERE id = ?').get(req.params.memberId);
        if (!member) return res.status(404).json({ error: 'Member not found.' });
        res.json({
            forum_username: member.forum_username || '',
            has_forum_password: !!member.forum_password
        });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to fetch forum settings.' });
    }
});

// Update member forum settings (username & password)
app.post('/api/member/forum-settings', async (req, res) => {
    const { memberId, forumUsername, forumPassword } = req.body;
    if (!memberId || !forumUsername || !forumPassword) {
        return res.status(400).json({ error: 'Member ID, Forum Username, and Forum Password are required.' });
    }

    try {
        const existing = db.prepare('SELECT id FROM members WHERE forum_username = ? AND id != ?').get(forumUsername, memberId);
        if (existing) {
            return res.status(409).json({ error: 'This Forum Username is already taken by another member.' });
        }

        const salt = bcrypt.genSaltSync(10);
        const hashedPassword = bcrypt.hashSync(forumPassword, salt);

        db.prepare('UPDATE members SET forum_username = ?, forum_password = ? WHERE id = ?').run(forumUsername, hashedPassword, memberId);
        await persistMember(memberId);
        res.json({ message: 'Forum credentials updated successfully!', forumUsername });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to update forum credentials.' });
    }
});

// Verify forum password access for forum gate
app.post('/api/forum/verify-access', (req, res) => {
    const { memberId, forumUsername, forumPassword } = req.body;
    if (!memberId || !forumUsername || !forumPassword) {
        return res.status(400).json({ error: 'Member ID, Forum Username, and Forum Password are required.' });
    }

    try {
        const member = db.prepare('SELECT id, name, email, forum_username, forum_password, is_moderator FROM members WHERE id = ?').get(memberId);
        if (!member) return res.status(403).json({ error: 'Member account not found.' });
        if (!member.forum_username || !member.forum_password) {
            return res.status(403).json({ error: 'Forum credentials not configured. Please set them in Member Settings first.' });
        }

        if (member.forum_username.toLowerCase() !== forumUsername.toLowerCase()) {
            return res.status(403).json({ error: 'Invalid Forum Username.' });
        }

        const isMatch = bcrypt.compareSync(forumPassword, member.forum_password);
        if (!isMatch) {
            return res.status(403).json({ error: 'Invalid Forum Password.' });
        }

        res.json({
            success: true,
            member: {
                id: member.id,
                name: member.name,
                forum_username: member.forum_username,
                is_moderator: !!member.is_moderator
            }
        });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to verify forum access.' });
    }
});

// Get Forum Threads (Optionally filter by category)
app.get('/api/forum/threads', (req, res) => {
    const category = req.query.category;
    try {
        let threads;
        if (category && category !== 'All') {
            threads = db.prepare(`
                SELECT ft.*, m.name as author_name, COALESCE(m.forum_username, m.name) as author_username,
                       (SELECT COUNT(*) FROM forum_replies fr WHERE fr.thread_id = ft.id) as reply_count
                FROM forum_threads ft
                JOIN members m ON ft.member_id = m.id
                WHERE ft.category = ?
                ORDER BY ft.created_at DESC
            `).all(category);
        } else {
            threads = db.prepare(`
                SELECT ft.*, m.name as author_name, COALESCE(m.forum_username, m.name) as author_username,
                       (SELECT COUNT(*) FROM forum_replies fr WHERE fr.thread_id = ft.id) as reply_count
                FROM forum_threads ft
                JOIN members m ON ft.member_id = m.id
                ORDER BY ft.created_at DESC
            `).all();
        }
        res.json(threads);
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to fetch forum threads.' });
    }
});

// Get Single Thread with Replies
app.get('/api/forum/threads/:id', (req, res) => {
    try {
        const thread = db.prepare(`
            SELECT ft.*, m.name as author_name, COALESCE(m.forum_username, m.name) as author_username
            FROM forum_threads ft
            JOIN members m ON ft.member_id = m.id
            WHERE ft.id = ?
        `).get(req.params.id);

        if (!thread) return res.status(404).json({ error: 'Thread not found.' });

        const replies = db.prepare(`
            SELECT fr.*, m.name as author_name, COALESCE(m.forum_username, m.name) as author_username
            FROM forum_replies fr
            JOIN members m ON fr.member_id = m.id
            WHERE fr.thread_id = ?
            ORDER BY fr.created_at ASC
        `).all(req.params.id);

        res.json({ thread, replies });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to fetch thread detail.' });
    }
});

// Create New Thread
app.post('/api/forum/threads', (req, res) => {
    const { memberId, category, title, content } = req.body;
    if (!memberId || !category || !title || !content) {
        return res.status(400).json({ error: 'Category, title, and content are required.' });
    }

    if (!['General', 'Support'].includes(category)) {
        return res.status(400).json({ error: 'Category must be either General or Support.' });
    }

    try {
        const stmt = db.prepare('INSERT INTO forum_threads (member_id, category, title, content) VALUES (?, ?, ?, ?)');
        const result = stmt.run(memberId, category, title, content);
        res.status(201).json({ message: 'Thread created successfully!', threadId: result.lastInsertRowid });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to create thread.' });
    }
});

// Post Reply to Thread
app.post('/api/forum/threads/:id/replies', (req, res) => {
    const threadId = req.params.id;
    const { memberId, content } = req.body;
    if (!memberId || !content) {
        return res.status(400).json({ error: 'Member ID and content are required.' });
    }

    try {
        const thread = db.prepare('SELECT id FROM forum_threads WHERE id = ?').get(threadId);
        if (!thread) return res.status(404).json({ error: 'Thread not found.' });

        const stmt = db.prepare('INSERT INTO forum_replies (thread_id, member_id, content) VALUES (?, ?, ?)');
        const result = stmt.run(threadId, memberId, content);
        res.status(201).json({ message: 'Reply posted successfully!', replyId: result.lastInsertRowid });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to post reply.' });
    }
});

// Delete Thread (Moderator only)
app.delete('/api/forum/threads/:id', (req, res) => {
    const threadId = req.params.id;
    const { memberId } = req.body;
    if (!memberId) return res.status(400).json({ error: 'Member ID required.' });
    
    try {
        const member = db.prepare('SELECT is_moderator FROM members WHERE id = ?').get(memberId);
        if (!member || !member.is_moderator) {
            return res.status(403).json({ error: 'Permission denied. Moderators only.' });
        }
        
        db.prepare('DELETE FROM forum_threads WHERE id = ?').run(threadId);
        res.json({ message: 'Thread deleted successfully' });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to delete thread.' });
    }
});

// Delete Reply (Moderator only)
app.delete('/api/forum/replies/:id', (req, res) => {
    const replyId = req.params.id;
    const { memberId } = req.body;
    if (!memberId) return res.status(400).json({ error: 'Member ID required.' });
    
    try {
        const member = db.prepare('SELECT is_moderator FROM members WHERE id = ?').get(memberId);
        if (!member || !member.is_moderator) {
            return res.status(403).json({ error: 'Permission denied. Moderators only.' });
        }
        
        db.prepare('DELETE FROM forum_replies WHERE id = ?').run(replyId);
        res.json({ message: 'Reply deleted successfully' });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to delete reply.' });
    }
});

// --- Site Content & Password-Protected Admin Editor Endpoints ---

const SITE_CONTENT_STORE_NAME = 'fitisamust-site-content';
const SITE_CONTENT_BLOB_KEY = 'site-content-v1';
let inMemorySiteContent = null;

function getSiteContentStore(consistency) {
    try {
        return consistency
            ? getStore({ name: SITE_CONTENT_STORE_NAME, consistency })
            : getStore(SITE_CONTENT_STORE_NAME);
    } catch (err) {
        return null;
    }
}

async function readSiteContentBlob() {
    const strongStore = getSiteContentStore('strong');
    if (strongStore) {
        try {
            return { store: strongStore, data: await strongStore.get(SITE_CONTENT_BLOB_KEY, { type: 'json' }) };
        } catch (err) {
            if (err && err.name !== 'BlobsConsistencyError') {
                throw err;
            }
        }
    }
    const defaultStore = getSiteContentStore();
    if (!defaultStore) return { store: null, data: null };
    return { store: defaultStore, data: await defaultStore.get(SITE_CONTENT_BLOB_KEY, { type: 'json' }) };
}

function sortVideosList(videos) {
    return [...(videos || [])].sort((a, b) => {
        const orderDiff = (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0);
        if (orderDiff !== 0) return orderDiff;
        return (Number(a.id) || 0) - (Number(b.id) || 0);
    });
}

function sortBlogsList(blogs) {
    return [...(blogs || [])].sort((a, b) => (Number(b.id) || 0) - (Number(a.id) || 0));
}

function readSiteContentFromDb() {
    const settingRows = db.prepare('SELECT key, value FROM site_settings').all();
    const settings = {};
    let adminPasswordHash = null;
    for (const r of settingRows) {
        if (r.key === 'admin_password_hash') {
            adminPasswordHash = r.value;
        } else {
            settings[r.key] = r.value;
        }
    }
    const videos = db.prepare('SELECT * FROM site_videos ORDER BY sort_order ASC, id ASC').all();
    const blogs = db.prepare('SELECT * FROM site_blogs ORDER BY id DESC').all();
    return {
        updated_at: 0,
        admin_password_hash: adminPasswordHash,
        settings,
        videos: sortVideosList(videos),
        blogs: sortBlogsList(blogs)
    };
}

function syncSiteContentToDb(state) {
    try {
        const tx = db.transaction((s) => {
            if (s.admin_password_hash) {
                db.prepare("INSERT OR REPLACE INTO site_settings (key, value) VALUES ('admin_password_hash', ?)").run(s.admin_password_hash);
            }
            const upsertSetting = db.prepare('INSERT OR REPLACE INTO site_settings (key, value) VALUES (?, ?)');
            for (const [k, v] of Object.entries(s.settings || {})) {
                if (k !== 'admin_password_hash') {
                    upsertSetting.run(k, String(v));
                }
            }
            db.prepare('DELETE FROM site_videos').run();
            const insertVideo = db.prepare('INSERT INTO site_videos (id, title, description, video_url, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)');
            for (const v of s.videos || []) {
                insertVideo.run(v.id, v.title, v.description, v.video_url || '#', Number(v.sort_order) || 0, v.created_at || new Date().toISOString());
            }
            db.prepare('DELETE FROM site_blogs').run();
            const insertBlog = db.prepare('INSERT INTO site_blogs (id, tag, title, excerpt, content, author, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
            for (const b of s.blogs || []) {
                insertBlog.run(b.id, b.tag || 'Update', b.title, b.excerpt, b.content || b.excerpt, b.author || 'FIT IS A MUST Team', b.created_at || new Date().toISOString());
            }
        });
        tx(state);
    } catch (err) {
        console.warn('Local SQLite mirror sync skipped:', err.message);
    }
}

async function loadSiteContentState() {
    try {
        const { store, data: saved } = await readSiteContentBlob();
        if (store) {
            if (saved && typeof saved === 'object') {
                const blobState = {
                    updated_at: Number(saved.updated_at) || 0,
                    admin_password_hash: saved.admin_password_hash || null,
                    settings: saved.settings && typeof saved.settings === 'object' ? saved.settings : {},
                    videos: sortVideosList(Array.isArray(saved.videos) ? saved.videos : []),
                    blogs: sortBlogsList(Array.isArray(saved.blogs) ? saved.blogs : [])
                };
                if (inMemorySiteContent && inMemorySiteContent.updated_at > blobState.updated_at) {
                    return inMemorySiteContent;
                }
                inMemorySiteContent = blobState;
                return blobState;
            }
            const initial = readSiteContentFromDb();
            await store.setJSON(SITE_CONTENT_BLOB_KEY, initial);
            inMemorySiteContent = initial;
            return initial;
        }
    } catch (err) {
        console.error('Netlify Blobs read error, falling back to SQLite:', err.message);
    }
    return inMemorySiteContent || readSiteContentFromDb();
}

async function saveSiteContentState(state) {
    const normalized = {
        updated_at: Date.now(),
        admin_password_hash: state.admin_password_hash || null,
        settings: state.settings || {},
        videos: sortVideosList(state.videos || []),
        blogs: sortBlogsList(state.blogs || [])
    };

    const store = getSiteContentStore();
    if (store) {
        await store.setJSON(SITE_CONTENT_BLOB_KEY, normalized);
    }
    inMemorySiteContent = normalized;
    syncSiteContentToDb(normalized);
    return normalized;
}

function toPublicSiteContent(state) {
    return {
        updated_at: Number(state.updated_at) || 0,
        settings: state.settings || {},
        videos: sortVideosList(state.videos || []),
        blogs: sortBlogsList(state.blogs || [])
    };
}

function getRequestAdminPassword(req) {
    return (req.body && req.body.adminPassword) || req.headers['x-admin-password'] || '';
}

function setNoCacheHeaders(res) {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    res.set('Netlify-CDN-Cache-Control', 'no-store');
}

async function verifyAdminPassword(password) {
    if (!password) return false;
    try {
        if (process.env.ADMIN_PASSWORD && password === process.env.ADMIN_PASSWORD) {
            return true;
        }
        const state = await loadSiteContentState();
        const storedHash = state && state.admin_password_hash
            ? state.admin_password_hash
            : (db.prepare("SELECT value FROM site_settings WHERE key = 'admin_password_hash'").get()?.value || null);
        if (storedHash && bcrypt.compareSync(password, storedHash)) {
            return true;
        }
        // Fallback: also allow any moderator's member password
        const moderators = db.prepare("SELECT password FROM members WHERE is_moderator = 1").all();
        for (const mod of moderators) {
            if (mod.password && bcrypt.compareSync(password, mod.password)) {
                return true;
            }
        }
    } catch (err) {
        console.error('Admin password verification error:', err.message);
    }
    return false;
}

// Public: Get all site content (settings, videos, blogs)
app.get('/api/site-content', async (req, res) => {
    setNoCacheHeaders(res);
    try {
        const state = await loadSiteContentState();
        res.json(toPublicSiteContent(state));
    } catch (err) {
        console.error('Error fetching site content:', err.message);
        res.status(500).json({ error: 'Failed to fetch site content.' });
    }
});

// Verify Master Admin Password
app.post('/api/admin/verify', async (req, res) => {
    setNoCacheHeaders(res);
    const { password } = req.body || {};
    if (!password) {
        return res.status(400).json({ error: 'Password is required.' });
    }
    if (await verifyAdminPassword(password)) {
        return res.json({ success: true, message: 'Admin access unlocked.' });
    }
    return res.status(403).json({ error: 'Invalid admin password.' });
});

// Change Master Admin Password
app.post('/api/admin/change-password', async (req, res) => {
    setNoCacheHeaders(res);
    const { currentPassword, newPassword } = req.body || {};
    if (!currentPassword || !newPassword) {
        return res.status(400).json({ error: 'Current password and new password are required.' });
    }
    if (newPassword.length < 6) {
        return res.status(400).json({ error: 'New password must be at least 6 characters.' });
    }
    if (!(await verifyAdminPassword(currentPassword))) {
        return res.status(403).json({ error: 'Current admin password is incorrect.' });
    }
    try {
        const state = await loadSiteContentState();
        state.admin_password_hash = bcrypt.hashSync(newPassword, 10);
        await saveSiteContentState(state);
        res.json({ success: true, message: 'Master admin password updated successfully!' });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to update admin password.' });
    }
});

// Update Hero & Social Settings
app.put('/api/admin/settings', async (req, res) => {
    setNoCacheHeaders(res);
    const { settings } = req.body || {};
    const adminPassword = getRequestAdminPassword(req);
    if (!(await verifyAdminPassword(adminPassword))) {
        return res.status(403).json({ error: 'Unauthorized: Invalid admin password.' });
    }
    if (!settings || typeof settings !== 'object') {
        return res.status(400).json({ error: 'Settings object is required.' });
    }
    try {
        const allowedKeys = [
            'hero_heading_prefix',
            'hero_heading_highlight',
            'hero_description',
            'social_twitter',
            'social_youtube',
            'social_instagram',
            'social_discord'
        ];
        const state = await loadSiteContentState();
        for (const key of allowedKeys) {
            if (settings[key] !== undefined) {
                state.settings[key] = String(settings[key]).trim();
            }
        }
        const saved = await saveSiteContentState(state);
        res.json({
            success: true,
            message: 'Site settings updated successfully!',
            siteContent: toPublicSiteContent(saved)
        });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to update site settings.' });
    }
});

// Add New Video
app.post('/api/admin/videos', async (req, res) => {
    setNoCacheHeaders(res);
    const { title, description, video_url, sort_order } = req.body || {};
    const adminPassword = getRequestAdminPassword(req);
    if (!(await verifyAdminPassword(adminPassword))) {
        return res.status(403).json({ error: 'Unauthorized: Invalid admin password.' });
    }
    if (!title || !description) {
        return res.status(400).json({ error: 'Title and description are required.' });
    }
    try {
        const state = await loadSiteContentState();
        const nextId = Math.max(0, ...state.videos.map((v) => Number(v.id) || 0)) + 1;
        const video = {
            id: nextId,
            title: title.trim(),
            description: description.trim(),
            video_url: (video_url || '#').trim(),
            sort_order: Number(sort_order) || 0,
            created_at: new Date().toISOString()
        };
        state.videos.push(video);
        const saved = await saveSiteContentState(state);
        res.status(201).json({
            success: true,
            message: 'Video added successfully!',
            video,
            siteContent: toPublicSiteContent(saved)
        });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to add video.' });
    }
});

// Update Existing Video
app.put('/api/admin/videos/:id', async (req, res) => {
    setNoCacheHeaders(res);
    const { id } = req.params;
    const { title, description, video_url, sort_order } = req.body || {};
    const adminPassword = getRequestAdminPassword(req);
    if (!(await verifyAdminPassword(adminPassword))) {
        return res.status(403).json({ error: 'Unauthorized: Invalid admin password.' });
    }
    if (!title || !description) {
        return res.status(400).json({ error: 'Title and description are required.' });
    }
    try {
        const state = await loadSiteContentState();
        const idx = state.videos.findIndex((v) => Number(v.id) === Number(id));
        if (idx === -1) {
            return res.status(404).json({ error: 'Video not found.' });
        }
        state.videos[idx] = {
            ...state.videos[idx],
            title: title.trim(),
            description: description.trim(),
            video_url: (video_url || '#').trim(),
            sort_order: Number(sort_order) || 0
        };
        const saved = await saveSiteContentState(state);
        res.json({
            success: true,
            message: 'Video updated successfully!',
            video: state.videos[idx],
            siteContent: toPublicSiteContent(saved)
        });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to update video.' });
    }
});

// Delete Video
app.delete('/api/admin/videos/:id', async (req, res) => {
    setNoCacheHeaders(res);
    const { id } = req.params;
    const adminPassword = getRequestAdminPassword(req);
    if (!(await verifyAdminPassword(adminPassword))) {
        return res.status(403).json({ error: 'Unauthorized: Invalid admin password.' });
    }
    try {
        const state = await loadSiteContentState();
        state.videos = state.videos.filter((v) => Number(v.id) !== Number(id));
        const saved = await saveSiteContentState(state);
        res.json({
            success: true,
            message: 'Video deleted successfully!',
            siteContent: toPublicSiteContent(saved)
        });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to delete video.' });
    }
});

// Add New Blog Post
app.post('/api/admin/blogs', async (req, res) => {
    setNoCacheHeaders(res);
    const { tag, title, excerpt, content, author } = req.body || {};
    const adminPassword = getRequestAdminPassword(req);
    if (!(await verifyAdminPassword(adminPassword))) {
        return res.status(403).json({ error: 'Unauthorized: Invalid admin password.' });
    }
    if (!title || !excerpt) {
        return res.status(400).json({ error: 'Blog title and excerpt are required.' });
    }
    try {
        const state = await loadSiteContentState();
        const nextId = Math.max(0, ...state.blogs.map((b) => Number(b.id) || 0)) + 1;
        const blog = {
            id: nextId,
            tag: (tag || 'Update').trim(),
            title: title.trim(),
            excerpt: excerpt.trim(),
            content: (content || excerpt).trim(),
            author: (author || 'FIT IS A MUST Team').trim(),
            created_at: new Date().toISOString()
        };
        state.blogs.unshift(blog);
        const saved = await saveSiteContentState(state);
        res.status(201).json({
            success: true,
            message: 'Blog post published!',
            blog,
            siteContent: toPublicSiteContent(saved)
        });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to create blog post.' });
    }
});

// Update Existing Blog Post
app.put('/api/admin/blogs/:id', async (req, res) => {
    setNoCacheHeaders(res);
    const { id } = req.params;
    const { tag, title, excerpt, content, author } = req.body || {};
    const adminPassword = getRequestAdminPassword(req);
    if (!(await verifyAdminPassword(adminPassword))) {
        return res.status(403).json({ error: 'Unauthorized: Invalid admin password.' });
    }
    if (!title || !excerpt) {
        return res.status(400).json({ error: 'Blog title and excerpt are required.' });
    }
    try {
        const state = await loadSiteContentState();
        const idx = state.blogs.findIndex((b) => Number(b.id) === Number(id));
        if (idx === -1) {
            return res.status(404).json({ error: 'Blog post not found.' });
        }
        state.blogs[idx] = {
            ...state.blogs[idx],
            tag: (tag || 'Update').trim(),
            title: title.trim(),
            excerpt: excerpt.trim(),
            content: (content || excerpt).trim(),
            author: (author || 'FIT IS A MUST Team').trim()
        };
        const saved = await saveSiteContentState(state);
        res.json({
            success: true,
            message: 'Blog post updated!',
            blog: state.blogs[idx],
            siteContent: toPublicSiteContent(saved)
        });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to update blog post.' });
    }
});

// Delete Blog Post
app.delete('/api/admin/blogs/:id', async (req, res) => {
    setNoCacheHeaders(res);
    const { id } = req.params;
    const adminPassword = getRequestAdminPassword(req);
    if (!(await verifyAdminPassword(adminPassword))) {
        return res.status(403).json({ error: 'Unauthorized: Invalid admin password.' });
    }
    try {
        const state = await loadSiteContentState();
        state.blogs = state.blogs.filter((b) => Number(b.id) !== Number(id));
        const saved = await saveSiteContentState(state);
        res.json({
            success: true,
            message: 'Blog post deleted!',
            siteContent: toPublicSiteContent(saved)
        });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to delete blog post.' });
    }
});

// Express Error Handling Middleware to ensure JSON errors are always returned
app.use((err, req, res, next) => {
    console.error('API Error:', err);
    res.status(err.status || 500).json({
        error: err.message || 'An internal server error occurred.'
    });
});

module.exports = app;
