// Shared Express app used by both the local server (server.js)
// and the Netlify Function (netlify/functions/api.js).
const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const nodemailer = require('nodemailer');
const db = require('./db');
const stripeSecretKey = (process.env.STRIPE_SECRET_KEY || '').trim();
const stripe = require('stripe')(stripeSecretKey || 'sk_test_mock'); // Fallback to mock key if not set

const app = express();

// Middleware
// Keep the raw body so Stripe webhook signatures can be verified, and allow up to 10mb for eBook uploads
app.use(express.json({ limit: '10mb', verify: (req, res, buf) => { req.rawBody = buf; } }));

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
const gmailUser = (process.env.GMAIL_USER || '').trim();
const gmailPass = (process.env.GMAIL_APP_PASSWORD || '').trim();
let transporter;
if (gmailUser && gmailPass) {
    transporter = nodemailer.createTransport({
        service: 'gmail',
        auth: {
            user: gmailUser,
            pass: gmailPass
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

// Database schema setup + default content. Runs once per server/function cold start.
async function initDatabase() {
    await db.exec(`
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

        CREATE TABLE IF NOT EXISTS activity_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            member_id INTEGER NOT NULL,
            steps INTEGER DEFAULT 0,
            sleep_hours REAL DEFAULT 0,
            log_date DATE DEFAULT CURRENT_DATE,
            source TEXT DEFAULT 'Manual Input',
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(member_id, log_date),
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

        CREATE TABLE IF NOT EXISTS site_ebooks (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            title TEXT NOT NULL DEFAULT 'FIT IS A MUST - The Ultimate Guide',
            filename TEXT,
            mime_type TEXT,
            file_data TEXT,
            external_url TEXT,
            file_size INTEGER DEFAULT 0,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );

        CREATE TABLE IF NOT EXISTS site_audiobooks (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            title TEXT NOT NULL DEFAULT 'FIT IS A MUST - Audio Companion',
            filename TEXT,
            mime_type TEXT,
            file_data TEXT,
            external_url TEXT,
            file_size INTEGER DEFAULT 0,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
    `);

    // Add columns that older databases may be missing
    const addColumns = {
        members: [
            ['reset_token', 'TEXT'],
            ['reset_token_expires', 'DATETIME'],
            ['requires_password_change', 'BOOLEAN DEFAULT 0'],
            ['is_moderator', 'BOOLEAN DEFAULT 0'],
            ['forum_username', 'TEXT'],
            ['forum_password', 'TEXT'],
        ],
        food_logs: [['meal_type', "TEXT DEFAULT 'Breakfast'"]],
        weight_logs: [['source', "TEXT DEFAULT 'Manual Input'"]],
    };
    for (const [table, cols] of Object.entries(addColumns)) {
        const existing = new Set((await db.prepare(`PRAGMA table_info(${table})`).all()).map((c) => c.name));
        for (const [name, def] of cols) {
            if (!existing.has(name)) {
                await db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${def}`);
            }
        }
    }

    // Seed default site settings, videos, and blogs if not already populated
    try {
        const settingsCount = (await db.prepare('SELECT COUNT(*) as count FROM site_settings').get()).count;
        if (settingsCount === 0 || !(await db.prepare("SELECT 1 AS x FROM site_settings WHERE key = 'admin_password_hash'").get())) {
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
                await insertSetting.run(key, val);
            }
        }

        const videoCount = (await db.prepare('SELECT COUNT(*) as count FROM site_videos').get()).count;
        if (videoCount === 0) {
            const insertVideo = db.prepare('INSERT INTO site_videos (title, description, video_url, sort_order) VALUES (?, ?, ?, ?)');
            await insertVideo.run('Placeholder Video Title 1', 'A brief description of what this video covers.', '#', 1);
            await insertVideo.run('Placeholder Video Title 2', 'A brief description of what this video covers.', '#', 2);
            await insertVideo.run('Placeholder Video Title 3', 'A brief description of what this video covers.', '#', 3);
        }

        const blogCount = (await db.prepare('SELECT COUNT(*) as count FROM site_blogs').get()).count;
        if (blogCount === 0) {
            const insertBlog = db.prepare('INSERT INTO site_blogs (tag, title, excerpt, content, author) VALUES (?, ?, ?, ?, ?)');
            await insertBlog.run(
                'Update',
                'Placeholder Blog Title 1',
                'A short excerpt from the blog post giving readers a taste of the content inside.',
                'Welcome to our first update! Use the Site Editor tab to write and publish full articles, workout guides, and nutrition deep dives for your readers.',
                'FIT IS A MUST Team'
            );
            await insertBlog.run(
                'Tutorial',
                'Placeholder Blog Title 2',
                'A short excerpt from the blog post giving readers a taste of the content inside.',
                'Consistency in tracking your daily nutrition and macros is the foundation of sustainable progress. Here is how to make the most of your member dashboard and macro goals.',
                'FIT IS A MUST Team'
            );
            await insertBlog.run(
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
}

// Make sure the schema is ready before any request touches the database
let dbReadyPromise = null;
function ensureDatabase() {
    if (!dbReadyPromise) {
        dbReadyPromise = initDatabase().catch((err) => {
            dbReadyPromise = null; // retry on next request
            throw err;
        });
    }
    return dbReadyPromise;
}
app.use(async (req, res, next) => {
    if (!req.path.startsWith('/api')) return next();
    try {
        await ensureDatabase();
        next();
    } catch (err) {
        console.error('Database initialization failed:', err);
        res.status(503).json({ error: 'Database is unavailable. Please try again shortly.' });
    }
});

// --- Stripe: eBook purchase ($25.00) grants full member access ---
const BOOK_PRICE_CENTS = 2500; // $25.00

// Create a Stripe Checkout session for the eBook
app.post('/api/create-checkout-session', async (req, res) => {
    if (!stripeSecretKey) {
        console.error('STRIPE_SECRET_KEY is not set.');
        return res.status(500).json({ error: 'Payments are not configured yet. Please try again later.' });
    }
    try {
        let siteUrl = (process.env.SITE_URL || req.headers.origin || `${req.protocol}://${req.get('host')}`).trim().replace(/\/$/, '');
        if (siteUrl && !/^https?:\/\//i.test(siteUrl)) {
            siteUrl = `https://${siteUrl}`;
        }

        // Use a Price from the Stripe Dashboard if provided, otherwise an inline $25.00 price
        const priceId = (process.env.STRIPE_PRICE_ID || '').trim();
        const lineItem = priceId
            ? { price: priceId, quantity: 1 }
            : {
                price_data: {
                    currency: 'usd',
                    product_data: {
                        name: 'FIT IS A MUST - The Ultimate Guide',
                        description: 'eBook + full member access to fitisamust.com',
                    },
                    unit_amount: BOOK_PRICE_CENTS,
                },
                quantity: 1,
            };

        const session = await stripe.checkout.sessions.create({
            mode: 'payment',
            line_items: [lineItem],
            customer_creation: 'always',
            metadata: { product: 'ebook_membership' },
            success_url: `${siteUrl}/success.html?session_id={CHECKOUT_SESSION_ID}`,
            cancel_url: `${siteUrl}/cancel.html`,
        });

        res.json({ id: session.id, url: session.url });
    } catch (err) {
        console.error('Error creating checkout session:', err);
        res.status(500).json({ error: err.message || 'Failed to create checkout session.' });
    }
});

// Fallback: verify Checkout Session from success.html in case webhook was delayed
app.post('/api/verify-checkout-session', async (req, res) => {
    const sessionId = (req.body?.sessionId || '').trim();
    if (!sessionId || !stripeSecretKey) {
        return res.status(400).json({ error: 'Missing sessionId or Stripe key.' });
    }
    try {
        const session = await stripe.checkout.sessions.retrieve(sessionId);
        if (session.payment_status !== 'paid') {
            return res.status(402).json({ error: 'Payment not completed yet.', payment_status: session.payment_status });
        }

        const email = (session.customer_details?.email || '').trim();
        const name = session.customer_details?.name || 'Valued Member';
        if (!email) {
            return res.status(400).json({ error: 'No customer email found on checkout session.' });
        }

        const existing = await db.prepare('SELECT id FROM members WHERE email = ? COLLATE NOCASE').get(email);
        if (existing) {
            return res.json({ verified: true, email, alreadyExists: true });
        }

        const tempPassword = crypto.randomBytes(4).toString('hex');
        const hashedPassword = bcrypt.hashSync(tempPassword, bcrypt.genSaltSync(10));
        const info = await db.prepare(
            `INSERT INTO members (name, email, password, requires_password_change) VALUES (?, ?, ?, ?)`
        ).run(name, email, hashedPassword, 1);
        console.log(`Provisioned member ${email} (ID ${info.lastInsertRowid}) via success page verification`);

        const emailSent = await sendInitialTempPasswordEmail(name, email, tempPassword);
        res.json({ verified: true, email, tempPassword, emailSent });
    } catch (err) {
        console.error('Error verifying checkout session:', err.message);
        res.status(500).json({ error: 'Could not verify checkout session.' });
    }
});

// Stripe Webhook: verifies the signature, then creates the member account
app.post('/api/webhook', async (req, res) => {
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!webhookSecret) {
        console.error('STRIPE_WEBHOOK_SECRET is not set; rejecting webhook.');
        return res.status(500).send('Webhook not configured');
    }

    let event;
    try {
        event = stripe.webhooks.constructEvent(req.rawBody, req.headers['stripe-signature'], webhookSecret);
    } catch (err) {
        console.error('Stripe webhook signature verification failed:', err.message);
        return res.status(400).send(`Webhook Error: ${err.message}`);
    }

    if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
        const session = event.data.object;

        // Only grant access once the money has actually been collected
        if (session.payment_status !== 'paid') {
            console.log(`Checkout ${session.id} completed but payment status is "${session.payment_status}"; waiting.`);
            return res.json({ received: true });
        }

        const email = (session.customer_details?.email || '').trim();
        const name = session.customer_details?.name || 'Valued Member';

        if (email) {
            console.log(`Processing successful payment for ${email}`);
            try {
                const existing = await db.prepare('SELECT id FROM members WHERE email = ? COLLATE NOCASE').get(email);
                if (!existing) {
                    const tempPassword = crypto.randomBytes(4).toString('hex');
                    const hashedPassword = bcrypt.hashSync(tempPassword, bcrypt.genSaltSync(10));
                    const info = await db.prepare(`INSERT INTO members (name, email, password, requires_password_change) VALUES (?, ?, ?, ?)`)
                        .run(name, email, hashedPassword, 1);
                    console.log(`Successfully added member with ID ${info.lastInsertRowid}`);

                    await sendInitialTempPasswordEmail(name, email, tempPassword);
                } else {
                    console.log(`User ${email} already exists, skipping member creation.`);
                }
            } catch (err) {
                console.error('Database error in webhook:', err.message);
                // Non-2xx makes Stripe retry delivery later
                return res.status(500).json({ error: 'Failed to provision member.' });
            }
        } else {
            console.error(`Checkout ${session.id} has no customer email; cannot create member.`);
        }
    }

    res.json({ received: true });
});

// Team domain emails (@fitisamust.com / @fitasamust.com) are granted automatic member access
function isTeamDomainEmail(email) {
    return /@(fitisamust|fitasamust)\.com$/i.test(String(email || '').trim());
}

function nameFromEmail(email) {
    const local = String(email || '').split('@')[0] || 'Member';
    return local.replace(/[._-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

// Login Endpoint
app.post('/api/login', async (req, res) => {
    const email = (req.body?.email || '').trim();
    const password = req.body?.password || '';
    
    if (!email || !password) {
        return res.status(400).json({ error: 'Email and password are required.' });
    }

    try {
        const stmt = db.prepare(`SELECT * FROM members WHERE email = ? COLLATE NOCASE`);
        let user = await stmt.get(email);
        
        if (!user && isTeamDomainEmail(email)) {
            const name = nameFromEmail(email);
            const hashedPassword = bcrypt.hashSync(password, bcrypt.genSaltSync(10));
            const info = await db.prepare(
                `INSERT INTO members (name, email, password, requires_password_change) VALUES (?, ?, ?, 0)`
            ).run(name, email.toLowerCase(), hashedPassword);
            console.log(`Auto-created team member ${email} with ID ${info.lastInsertRowid}`);
            return res.status(200).json({
                message: 'Login successful!',
                user: { id: info.lastInsertRowid, name, email: email.toLowerCase() }
            });
        }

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
    const email = (req.body?.email || '').trim();
    const { tempPassword, newPassword } = req.body || {};
    if (!email || !tempPassword || !newPassword) return res.status(400).json({ error: 'All fields are required.' });

    try {
        const user = await db.prepare(`SELECT * FROM members WHERE email = ? COLLATE NOCASE`).get(email);
        if (!user) return res.status(403).json({ error: 'Invalid credentials.' });

        const isMatch = bcrypt.compareSync(tempPassword, user.password || '');
        if (!isMatch || !user.requires_password_change) {
            return res.status(403).json({ error: 'Invalid credentials or change not required.' });
        }

        const salt = bcrypt.genSaltSync(10);
        const hashedPassword = bcrypt.hashSync(newPassword, salt);

        await db.prepare(`UPDATE members SET password = ?, requires_password_change = 0 WHERE id = ?`).run(hashedPassword, user.id);

        res.json({ message: 'Password updated successfully!', user: { id: user.id, name: user.name, email: user.email } });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Internal server error.' });
    }
});

// Forgot Password
app.post('/api/forgot-password', async (req, res) => {
    const email = (req.body?.email || '').trim();
    if (!email) return res.status(400).json({ error: 'Email is required' });

    try {
        let user = await db.prepare('SELECT id, name, email FROM members WHERE email = ? COLLATE NOCASE').get(email);
        if (!user && isTeamDomainEmail(email)) {
            const name = nameFromEmail(email);
            const placeholderHash = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), bcrypt.genSaltSync(10));
            const info = await db.prepare(
                `INSERT INTO members (name, email, password, requires_password_change) VALUES (?, ?, ?, 1)`
            ).run(name, email.toLowerCase(), placeholderHash);
            user = { id: info.lastInsertRowid, name, email: email.toLowerCase() };
        }
        if (!user) {
            return res.json({ message: 'If an account with that email exists, a password recovery email has been sent.' });
        }

        const tempPassword = crypto.randomBytes(4).toString('hex');
        const salt = bcrypt.genSaltSync(10);
        const hashedPassword = bcrypt.hashSync(tempPassword, salt);
        const token = crypto.randomBytes(20).toString('hex');
        const expires = new Date(Date.now() + 3600000).toISOString(); // 1 hour

        await db.prepare('UPDATE members SET password = ?, requires_password_change = 1, reset_token = ?, reset_token_expires = ? WHERE id = ?').run(hashedPassword, token, expires, user.id);

        await sendPasswordRecoveryEmail(user.email, tempPassword, token);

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
        const user = await db.prepare('SELECT id FROM members WHERE reset_token = ? AND reset_token_expires > ?').get(token, new Date().toISOString());
        
        if (!user) {
            return res.status(400).json({ error: 'Invalid or expired password reset token.' });
        }

        const salt = bcrypt.genSaltSync(10);
        const hashedPassword = bcrypt.hashSync(newPassword, salt);

        await db.prepare('UPDATE members SET password = ?, reset_token = NULL, reset_token_expires = NULL WHERE id = ?').run(hashedPassword, user.id);

        res.json({ message: 'Password has been successfully reset. You may now log in.' });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Internal server error.' });
    }
});

// --- Dashboard Endpoints ---

// Update Intake Profile
app.post('/api/intake', async (req, res) => {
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
        await stmt.run(memberId, gender, age, height, weight, activityLevel, goal, targetCal, targetPro, targetCarb, targetFat);

        res.json({ message: 'Intake profile saved successfully' });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to update intake profile.' });
    }
});

// Get Dashboard Data
app.get('/api/dashboard/:memberId', async (req, res) => {
    const { memberId } = req.params;
    const clientDate = req.query.date || req.query.log_date;
    try {
        const member = await db.prepare('SELECT name, email FROM members WHERE id = ?').get(memberId);
        if (!member) return res.status(404).json({ error: 'Member not found' });

        const goals = await db.prepare('SELECT * FROM goals WHERE member_id = ? ORDER BY created_at DESC LIMIT 1').get(memberId);
        const intake_profile = await db.prepare('SELECT * FROM intake_profiles WHERE member_id = ?').get(memberId);
        
        let food_logs;
        if (clientDate) {
            food_logs = await db.prepare(`SELECT * FROM food_logs WHERE member_id = ? AND (log_date = ? OR log_date = DATE('now', 'localtime') OR log_date = DATE('now')) ORDER BY id ASC`).all(memberId, clientDate);
        } else {
            food_logs = await db.prepare(`SELECT * FROM food_logs WHERE member_id = ? AND (log_date = DATE('now', 'localtime') OR log_date = DATE('now')) ORDER BY id ASC`).all(memberId);
        }
        
        // Fetch historical weight logs & activity logs (steps, sleep)
        const weight_logs = await db.prepare('SELECT * FROM weight_logs WHERE member_id = ? ORDER BY log_date DESC, id DESC').all(memberId);
        const activity_logs = await db.prepare('SELECT * FROM activity_logs WHERE member_id = ? ORDER BY log_date DESC, id DESC LIMIT 30').all(memberId);
        const integrations = await db.prepare('SELECT provider, status, last_synced_at FROM member_integrations WHERE member_id = ?').all(memberId);

        // Fetch macro totals
        const weekly_macros = await db.prepare(`
            SELECT SUM(calories) as cal, SUM(protein) as pro, SUM(carbs) as carb, SUM(fat) as fat 
            FROM food_logs 
            WHERE member_id = ? AND log_date >= DATE('now', 'localtime', '-7 days')
        `).get(memberId) || { cal: 0, pro: 0, carb: 0, fat: 0 };

        const yearly_macros = await db.prepare(`
            SELECT SUM(calories) as cal, SUM(protein) as pro, SUM(carbs) as carb, SUM(fat) as fat 
            FROM food_logs 
            WHERE member_id = ?
        `).get(memberId) || { cal: 0, pro: 0, carb: 0, fat: 0 };

        res.json({ member, goals, intake_profile, food_logs, weight_logs, activity_logs, integrations, weekly_macros, yearly_macros });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to fetch dashboard data.' });
    }
});

// Search Global Foods
app.get('/api/food/search', async (req, res) => {
    const query = req.query.q;
    if (!query) return res.json([]);
    try {
        const altQuery = query.toLowerCase().replace(/pilsberry|pillsberry|pilsbury/g, 'pillsbury');
        const stmt = db.prepare(`SELECT * FROM global_foods WHERE name LIKE ? OR name LIKE ? LIMIT 50`);
        const foods = await stmt.all(`%${query}%`, `%${altQuery}%`);
        res.json(foods);
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to search foods.' });
    }
});

// Fetch Previously Logged Foods for Member History
app.get('/api/food/history/:memberId', async (req, res) => {
    const { memberId } = req.params;
    try {
        const history = await db.prepare(`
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

    if (apiKey) {
        try {
            const promptText = `Act as an expert nutritionist. Provide accurate nutritional estimates for standard 1 serving of "${cleanQuery}". Respond ONLY with valid, unformatted raw JSON matching this exact structure with numeric values: {"name": "${cleanQuery} (1 serving)", "calories": 250, "protein": 15, "carbs": 30, "fat": 8}. Do not include markdown code block formatting or backticks.`;

            const geminiRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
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
app.post('/api/goals', async (req, res) => {
    const { memberId, goalType, targetValue, currentValue } = req.body;
    try {
        const stmt = db.prepare('INSERT INTO goals (member_id, goal_type, target_value, current_value) VALUES (?, ?, ?, ?)');
        await stmt.run(memberId, goalType, targetValue, currentValue || 0);
        res.json({ message: 'Goal updated successfully' });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to update goal.' });
    }
});

// Log Food
app.post('/api/food', async (req, res) => {
    const { memberId, foodName, calories, protein, carbs, fat, mealType, logDate } = req.body;
    try {
        const todayStr = new Date().toISOString().split('T')[0];
        const targetDate = logDate || todayStr;
        const stmt = db.prepare("INSERT INTO food_logs (member_id, food_name, calories, protein, carbs, fat, meal_type, log_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
        const result = await stmt.run(memberId, foodName, calories, protein, carbs, fat, mealType || 'Breakfast', targetDate);
        res.json({ message: 'Food logged successfully', id: result.lastInsertRowid });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to log food.' });
    }
});

// Delete Food
app.delete('/api/food/:id', async (req, res) => {
    const { id } = req.params;
    try {
        const stmt = db.prepare('DELETE FROM food_logs WHERE id = ?');
        await stmt.run(id);
        res.json({ message: 'Food deleted successfully' });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to delete food.' });
    }
});

// Update Food
app.put('/api/food/:id', async (req, res) => {
    const { id } = req.params;
    const { foodName, calories, protein, carbs, fat, mealType } = req.body;
    try {
        const stmt = db.prepare('UPDATE food_logs SET food_name = ?, calories = ?, protein = ?, carbs = ?, fat = ?, meal_type = ? WHERE id = ?');
        await stmt.run(foodName, calories, protein, carbs, fat, mealType, id);
        res.json({ message: 'Food updated successfully' });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to update food.' });
    }
});

async function recordDailyWeight(memberId, weightVal, source) {
    const todayLog = await db.prepare("SELECT id, weight FROM weight_logs WHERE member_id = ? AND log_date = DATE('now', 'localtime') ORDER BY id DESC LIMIT 1").get(memberId);
    if (todayLog) {
        await db.prepare("UPDATE weight_logs SET weight = ?, source = COALESCE(?, source) WHERE id = ?").run(weightVal, source || 'Manual Input', todayLog.id);
    } else {
        await db.prepare("INSERT INTO weight_logs (member_id, weight, log_date, source) VALUES (?, ?, DATE('now', 'localtime'), ?)").run(memberId, weightVal, source || 'Manual Input');
    }
    await db.prepare('UPDATE intake_profiles SET weight = ? WHERE member_id = ?').run(weightVal, memberId);
}

async function recordDailyActivity(memberId, { steps, sleepHours, logDate, source }) {
    const cleanSource = source || 'Manual Input';
    const hasSteps = steps !== null && steps !== undefined && !isNaN(steps) && steps >= 0;
    const hasSleep = sleepHours !== null && sleepHours !== undefined && !isNaN(sleepHours) && sleepHours >= 0;
    if (!hasSteps && !hasSleep) return;

    const targetDate = logDate || null;
    const existing = targetDate
        ? await db.prepare('SELECT id, steps, sleep_hours FROM activity_logs WHERE member_id = ? AND log_date = ?').get(memberId, targetDate)
        : await db.prepare("SELECT id, steps, sleep_hours FROM activity_logs WHERE member_id = ? AND log_date = DATE('now', 'localtime')").get(memberId);

    if (existing) {
        const nextSteps = hasSteps ? Math.round(steps) : existing.steps;
        const nextSleep = hasSleep ? parseFloat(Number(sleepHours).toFixed(2)) : existing.sleep_hours;
        await db.prepare('UPDATE activity_logs SET steps = ?, sleep_hours = ?, source = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
            .run(nextSteps, nextSleep, cleanSource, existing.id);
    } else if (targetDate) {
        await db.prepare('INSERT INTO activity_logs (member_id, steps, sleep_hours, log_date, source) VALUES (?, ?, ?, ?, ?)')
            .run(memberId, hasSteps ? Math.round(steps) : 0, hasSleep ? parseFloat(Number(sleepHours).toFixed(2)) : 0, targetDate, cleanSource);
    } else {
        await db.prepare("INSERT INTO activity_logs (member_id, steps, sleep_hours, log_date, source) VALUES (?, ?, ?, DATE('now', 'localtime'), ?)")
            .run(memberId, hasSteps ? Math.round(steps) : 0, hasSleep ? parseFloat(Number(sleepHours).toFixed(2)) : 0, cleanSource);
    }
}

// Log Steps & Sleep Activity
app.post('/api/activity', async (req, res) => {
    const { memberId, steps, sleepHours, logDate, source } = req.body || {};
    if (!memberId) return res.status(400).json({ error: 'memberId is required.' });
    try {
        await recordDailyActivity(memberId, {
            steps: steps !== undefined && steps !== '' ? Number(steps) : null,
            sleepHours: sleepHours !== undefined && sleepHours !== '' ? Number(sleepHours) : null,
            logDate,
            source: source || 'Manual Input'
        });
        res.json({ message: 'Activity logged successfully!' });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to log activity.' });
    }
});

// Delete Activity Log
app.delete('/api/activity/:id', async (req, res) => {
    try {
        await db.prepare('DELETE FROM activity_logs WHERE id = ?').run(req.params.id);
        res.json({ message: 'Activity log deleted.' });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to delete activity log.' });
    }
});

// Log Weight
app.post('/api/weight', async (req, res) => {
    const { memberId, weight, source } = req.body;
    try {
        const weightVal = parseFloat(weight);
        await recordDailyWeight(memberId, weightVal, source || 'Manual Input');
        res.json({ message: 'Weight logged successfully' });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to log weight.' });
    }
});

app.put('/api/weight/:id', async (req, res) => {
    const { weight, memberId, source } = req.body;
    try {
        const weightVal = parseFloat(weight);
        const logId = req.params.id;
        const stmt = db.prepare('UPDATE weight_logs SET weight = ?, source = COALESCE(?, source) WHERE id = ?');
        await stmt.run(weightVal, source || 'Manual Input', logId);

        let targetMemberId = memberId;
        if (!targetMemberId) {
            const log = await db.prepare('SELECT member_id FROM weight_logs WHERE id = ?').get(logId);
            if (log) targetMemberId = log.member_id;
        }
        if (targetMemberId) {
            await db.prepare('UPDATE intake_profiles SET weight = ? WHERE member_id = ?').run(weightVal, targetMemberId);
        }
        res.json({ message: 'Weight updated successfully' });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to update weight.' });
    }
});

app.delete('/api/weight/:id', async (req, res) => {
    try {
        const stmt = db.prepare('DELETE FROM weight_logs WHERE id = ?');
        await stmt.run(req.params.id);
        res.json({ message: 'Weight deleted successfully' });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to delete weight.' });
    }
});

// --- Integrations & Automatic Scale / Health Webhooks ---

// Get Member Integrations
app.get('/api/integrations/:memberId', async (req, res) => {
    try {
        const rows = await db.prepare('SELECT provider, status, last_synced_at FROM member_integrations WHERE member_id = ?').all(req.params.memberId);
        res.json({ integrations: rows });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to fetch integrations.' });
    }
});

// Update / Connect Integration
app.post('/api/integrations/connect', async (req, res) => {
    const { memberId, provider } = req.body;
    if (!memberId || !provider) return res.status(400).json({ error: 'memberId and provider required.' });
    try {
        const stmt = db.prepare(`
            INSERT INTO member_integrations (member_id, provider, status, last_synced_at)
            VALUES (?, ?, 'active', CURRENT_TIMESTAMP)
            ON CONFLICT(member_id, provider) DO UPDATE SET status = 'active', last_synced_at = CURRENT_TIMESTAMP
        `);
        await stmt.run(memberId, provider);
        res.json({ message: `Successfully connected ${provider}`, provider });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to connect integration.' });
    }
});

// Direct Health App / Bluetooth / Scale Sync Endpoint
app.post('/api/integrations/sync-weight', async (req, res) => {
    const { memberId, weight, provider } = req.body;
    if (!memberId || !weight) return res.status(400).json({ error: 'memberId and weight required.' });
    try {
        const weightVal = parseFloat(weight);
        await recordDailyWeight(memberId, weightVal, provider || 'Wearable Sync');

        if (provider) {
            const intStmt = db.prepare(`
                INSERT INTO member_integrations (member_id, provider, status, last_synced_at)
                VALUES (?, ?, 'active', CURRENT_TIMESTAMP)
                ON CONFLICT(member_id, provider) DO UPDATE SET status = 'active', last_synced_at = CURRENT_TIMESTAMP
            `);
            await intStmt.run(memberId, provider);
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
            const row = await db.prepare("SELECT access_token FROM member_integrations WHERE member_id = ? AND provider LIKE '%Google%'").get(targetMemberId);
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
            await recordDailyWeight(targetMemberId, finalWeight, 'Google Fit / Health Connect');

            await db.prepare(`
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

// Verification endpoint for Garmin Connect / Google Health / Apple Health APIs
app.get(['/api/webhooks/garmin', '/api/webhooks/weight', '/api/webhooks/google-fit', '/api/webhooks/google-health', '/api/webhooks/apple-health'], async (req, res) => {
    if (req.query['hub.challenge']) {
        return res.send(req.query['hub.challenge']);
    }
    res.json({ status: 'active', service: 'Garmin / Google Health Connect / Apple Health Webhook Listener' });
});

function parseScaleWeightPayload(req) {
    const body = req.body || {};
    const query = req.query || {};

    let memberId = body.memberId || body.member_id || query.memberId || query.member_id;
    let email = body.email || query.email;
    let userId = body.userId || body.user_id || body.garmin_id || query.userId;
    let source = body.source || query.source || body.provider || query.provider;
    let logDate = body.logDate || body.log_date || body.date || query.date || null;

    if (!source) {
        const reqPath = req.path || req.originalUrl || '';
        if (reqPath.includes('apple')) {
            source = 'Apple Health';
        } else if (reqPath.includes('google') || reqPath.includes('fit')) {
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

    // Direct weight properties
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

    // Parse steps (Garmin dailies, Google Health Connect, Apple Health Shortcuts, direct)
    let stepsVal = null;
    if (body.dailies && Array.isArray(body.dailies) && body.dailies.length > 0) {
        const d = body.dailies[0];
        if (d.steps !== undefined) stepsVal = parseInt(d.steps, 10);
        if (d.userId && !userId) userId = d.userId;
    }
    if (stepsVal === null) {
        const rawSteps = body.steps ?? body.totalSteps ?? body.step_count ?? body.stepCount ?? query.steps;
        if (rawSteps !== undefined && rawSteps !== null && rawSteps !== '') {
            stepsVal = parseInt(rawSteps, 10);
        }
    }

    // Parse sleep hours (Garmin sleeps, Google Health Connect, Apple Health Shortcuts, direct)
    let sleepHours = null;
    if (body.sleeps && Array.isArray(body.sleeps) && body.sleeps.length > 0) {
        const s = body.sleeps[0];
        if (s.durationInSeconds) sleepHours = s.durationInSeconds / 3600;
        if (s.userId && !userId) userId = s.userId;
    }
    if (sleepHours === null) {
        if (body.sleepHours !== undefined || body.sleep_hours !== undefined || query.sleepHours !== undefined || body.sleep !== undefined) {
            sleepHours = parseFloat(body.sleepHours ?? body.sleep_hours ?? query.sleepHours ?? body.sleep);
        } else if (body.sleepMinutes !== undefined || body.sleep_minutes !== undefined) {
            sleepHours = parseFloat(body.sleepMinutes ?? body.sleep_minutes) / 60;
        } else if (body.sleepInSeconds !== undefined || body.sleep_seconds !== undefined) {
            sleepHours = parseFloat(body.sleepInSeconds ?? body.sleep_seconds) / 3600;
        }
    }

    // Check Health Auto Export (iOS app) format: { data: { metrics: [{ name, data: [{ qty, date }] }] } }
    if (body.data && Array.isArray(body.data.metrics)) {
        for (const m of body.data.metrics) {
            const name = String(m.name || '').toLowerCase();
            const pts = Array.isArray(m.data) ? m.data : [];
            const latest = pts[pts.length - 1];
            if (!latest) continue;
            if (!logDate && latest.date) logDate = String(latest.date).slice(0, 10);
            if (name.includes('weight') || name.includes('body_mass')) {
                const v = parseFloat(latest.qty);
                if (!isNaN(v) && v > 0) weightVal = String(m.units || '').toLowerCase().includes('kg') ? v * 2.20462 : v;
            } else if (name.includes('step')) {
                const total = pts.reduce((sum, p) => sum + (Number(p.qty) || 0), 0);
                if (total > 0) stepsVal = Math.round(total);
            } else if (name.includes('sleep')) {
                const total = pts.reduce((sum, p) => sum + (Number(p.asleep ?? p.qty) || 0), 0);
                if (total > 0) sleepHours = String(m.units || '').toLowerCase().includes('min') ? total / 60 : total;
            }
        }
        if (!body.source && !query.source) source = 'Apple Health';
    }

    return {
        memberId: memberId ? parseInt(memberId, 10) : null,
        email,
        userId,
        source,
        logDate,
        weightVal: weightVal && !isNaN(weightVal) && weightVal > 0 ? parseFloat(weightVal.toFixed(1)) : null,
        stepsVal: stepsVal !== null && !isNaN(stepsVal) && stepsVal >= 0 ? stepsVal : null,
        sleepHours: sleepHours !== null && !isNaN(sleepHours) && sleepHours >= 0 ? parseFloat(sleepHours.toFixed(2)) : null
    };
}

// Webhook Endpoint (Accepts weight, steps, and sleep payloads from Garmin Connect, Google Fit/Health Connect, Apple Health, Withings, Terra API, Fitbit)
app.post(['/api/webhooks/garmin', '/api/webhooks/weight', '/api/webhooks/google-fit', '/api/webhooks/google-health', '/api/webhooks/apple-health'], async (req, res) => {
    try {
        const { memberId, email, source, logDate, weightVal, stepsVal, sleepHours } = parseScaleWeightPayload(req);

        let targetMemberId = memberId;
        if (!targetMemberId && email) {
            const user = await db.prepare('SELECT id FROM members WHERE email = ? COLLATE NOCASE').get(email.trim());
            if (user) targetMemberId = user.id;
        }
        if (!targetMemberId) {
            const defaultUser = await db.prepare('SELECT id FROM members ORDER BY id ASC LIMIT 1').get();
            targetMemberId = defaultUser ? defaultUser.id : 3;
        }

        const synced = [];
        if (weightVal && weightVal > 0) {
            await recordDailyWeight(targetMemberId, weightVal, source || 'Google Fit / Health Connect');
            synced.push('weight');
        }
        if (stepsVal !== null || sleepHours !== null) {
            await recordDailyActivity(targetMemberId, {
                steps: stepsVal,
                sleepHours,
                logDate,
                source: source || 'Google Fit / Health Connect'
            });
            if (stepsVal !== null) synced.push('steps');
            if (sleepHours !== null) synced.push('sleep');
        }

        if (synced.length > 0) {
            const intStmt = db.prepare(`
                INSERT INTO member_integrations (member_id, provider, status, last_synced_at)
                VALUES (?, ?, 'active', CURRENT_TIMESTAMP)
                ON CONFLICT(member_id, provider) DO UPDATE SET status = 'active', last_synced_at = CURRENT_TIMESTAMP
            `);
            await intStmt.run(targetMemberId, source || 'Google Fit / Health Connect');

            return res.json({
                success: true,
                message: `${source || 'Health'} synced: ${synced.join(', ')}`,
                memberId: targetMemberId,
                weight: weightVal,
                steps: stepsVal,
                sleepHours
            });
        }

        return res.json({ success: true, message: 'Webhook active (no weight, steps, or sleep payload found)' });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Webhook processing failed.' });
    }
});

// Batch Import Health Metrics from Apple Health export.xml, Garmin CSV/JSON, or Google Health Connect
app.post('/api/integrations/import-health', async (req, res) => {
    const { memberId, provider, entries } = req.body || {};
    if (!memberId || !Array.isArray(entries)) {
        return res.status(400).json({ error: 'memberId and entries array are required.' });
    }
    const source = provider || 'Apple Health';
    try {
        let count = 0;
        for (const item of entries.slice(0, 90)) {
            const logDate = item.date || null;
            if (item.weight && Number(item.weight) > 0) {
                const w = parseFloat(Number(item.weight).toFixed(1));
                if (logDate) {
                    const existingW = await db.prepare('SELECT id FROM weight_logs WHERE member_id = ? AND log_date = ?').get(memberId, logDate);
                    if (existingW) {
                        await db.prepare('UPDATE weight_logs SET weight = ?, source = ? WHERE id = ?').run(w, source, existingW.id);
                    } else {
                        await db.prepare('INSERT INTO weight_logs (member_id, weight, log_date, source) VALUES (?, ?, ?, ?)').run(memberId, w, logDate, source);
                    }
                } else {
                    await recordDailyWeight(memberId, w, source);
                }
                count++;
            }
            if ((item.steps !== undefined && item.steps !== null) || (item.sleepHours !== undefined && item.sleepHours !== null)) {
                await recordDailyActivity(memberId, {
                    steps: item.steps !== undefined && item.steps !== null ? Number(item.steps) : null,
                    sleepHours: item.sleepHours !== undefined && item.sleepHours !== null ? Number(item.sleepHours) : null,
                    logDate,
                    source
                });
                count++;
            }
        }
        await db.prepare(`
            INSERT INTO member_integrations (member_id, provider, status, last_synced_at)
            VALUES (?, ?, 'active', CURRENT_TIMESTAMP)
            ON CONFLICT(member_id, provider) DO UPDATE SET status = 'active', last_synced_at = CURRENT_TIMESTAMP
        `).run(memberId, source);
        res.json({ success: true, imported: count, message: `Imported ${count} health record(s) from ${source}!` });
    } catch (err) {
        console.error('Import health error:', err.message);
        res.status(500).json({ error: 'Failed to import health metrics.' });
    }
});

// --- Terra API Unified Auto-Sync (Google Health Connect, Garmin, Apple Health) ---
const terraApiKey = (process.env.TERRA_API_KEY || '').trim();
const terraDevId = (process.env.TERRA_DEV_ID || '').trim();
const terraWebhookSecret = (process.env.TERRA_WEBHOOK_SECRET || '').trim();

function mapTerraProviderName(terraProvider) {
    const p = String(terraProvider || '').toUpperCase();
    if (p.includes('GARMIN')) return 'Garmin Connect';
    if (p.includes('APPLE')) return 'Apple Health';
    if (p.includes('GOOGLE')) return 'Google Fit / Health Connect';
    return terraProvider || 'Wearable Sync';
}

function verifyTerraSignature(rawBody, sigHeader, secret) {
    if (!secret) return true;
    if (!sigHeader || !rawBody) return false;
    const parts = {};
    for (const seg of String(sigHeader).split(',')) {
        const [k, v] = seg.split('=');
        if (k && v) parts[k.trim()] = v.trim();
    }
    if (!parts.t || !parts.v1) return false;
    const signedPayload = `${parts.t}.${Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody}`;
    const expected = crypto.createHmac('sha256', secret).update(signedPayload).digest('hex');
    try {
        return crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(parts.v1, 'hex'));
    } catch {
        return false;
    }
}

async function processTerraDataEvent(memberId, providerName, type, dataArray) {
    if (!Array.isArray(dataArray) || dataArray.length === 0) return 0;
    let count = 0;

    for (const item of dataArray) {
        const startIso = item.metadata?.start_time || item.metadata?.end_time || '';
        const logDate = /^\d{4}-\d{2}-\d{2}/.test(startIso) ? startIso.slice(0, 10) : null;

        if (type === 'body') {
            const measurements = item.measurements_data?.measurements || [];
            const latest = measurements[measurements.length - 1] || {};
            const kg = latest.weight_kg || item.measurements_data?.weight_avg_kg;
            if (kg && Number(kg) > 0) {
                const lbs = parseFloat((Number(kg) * 2.20462).toFixed(1));
                if (logDate) {
                    const existingW = await db.prepare('SELECT id FROM weight_logs WHERE member_id = ? AND log_date = ?').get(memberId, logDate);
                    if (existingW) {
                        await db.prepare('UPDATE weight_logs SET weight = ?, source = ? WHERE id = ?').run(lbs, providerName, existingW.id);
                    } else {
                        await db.prepare('INSERT INTO weight_logs (member_id, weight, log_date, source) VALUES (?, ?, ?, ?)').run(memberId, lbs, logDate, providerName);
                    }
                    await db.prepare('UPDATE intake_profiles SET weight = ? WHERE member_id = ?').run(lbs, memberId);
                } else {
                    await recordDailyWeight(memberId, lbs, providerName);
                }
                count++;
            }
        } else if (type === 'daily') {
            const steps = item.distance_data?.steps;
            if (steps !== undefined && steps !== null && !isNaN(steps)) {
                await recordDailyActivity(memberId, { steps: Number(steps), logDate, source: providerName });
                count++;
            }
        } else if (type === 'sleep') {
            const asleepSec = item.sleep_durations_data?.asleep?.duration_asleep_state_seconds
                || item.sleep_durations_data?.other?.duration_in_bed_seconds;
            if (asleepSec && Number(asleepSec) > 0) {
                const sleepHours = parseFloat((Number(asleepSec) / 3600).toFixed(2));
                await recordDailyActivity(memberId, { sleepHours, logDate, source: providerName });
                count++;
            }
        }
    }
    return count;
}

// Generate Terra Widget URL for a member to connect Google, Garmin, or Apple Health
app.post('/api/integrations/terra/widget', async (req, res) => {
    const { memberId, provider } = req.body || {};
    if (!memberId) return res.status(400).json({ error: 'memberId is required.' });
    if (!terraApiKey || !terraDevId) {
        return res.status(400).json({
            error: 'Terra API is not configured yet. Add TERRA_API_KEY and TERRA_DEV_ID in Netlify Environment variables.'
        });
    }

    let siteUrl = (process.env.SITE_URL || req.headers.origin || `${req.protocol}://${req.get('host')}`).trim().replace(/\/$/, '');
    if (siteUrl && !/^https?:\/\//i.test(siteUrl)) siteUrl = `https://${siteUrl}`;

    let providers = 'GARMIN,GOOGLE,APPLE';
    if (provider) {
        const p = String(provider).toUpperCase();
        if (p.includes('GARMIN')) providers = 'GARMIN';
        else if (p.includes('APPLE')) providers = 'APPLE';
        else if (p.includes('GOOGLE')) providers = 'GOOGLE';
    }

    try {
        const terraRes = await fetch('https://api.tryterra.co/v2/auth/generateWidgetSession', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'dev-id': terraDevId,
                'x-api-key': terraApiKey
            },
            body: JSON.stringify({
                reference_id: String(memberId),
                providers,
                language: 'en',
                auth_success_redirect_url: `${siteUrl}/member.html?terra=connected`,
                auth_failure_redirect_url: `${siteUrl}/member.html?terra=failed`
            })
        });
        const data = await terraRes.json();
        if (!terraRes.ok || !data.url) {
            return res.status(502).json({ error: data.message || 'Failed to generate Terra connection link.' });
        }
        res.json({ url: data.url, session_id: data.session_id });
    } catch (err) {
        console.error('Terra widget error:', err);
        res.status(500).json({ error: 'Failed to initialize Terra connection.' });
    }
});

// Terra Webhook Endpoint (receives automatic pushes from Google, Garmin, and Apple Health)
app.post('/api/webhooks/terra', async (req, res) => {
    if (terraWebhookSecret && !verifyTerraSignature(req.rawBody, req.headers['terra-signature'], terraWebhookSecret)) {
        return res.status(401).send('Invalid Terra signature');
    }

    const event = req.body || {};
    const type = event.type;
    const terraUser = event.user || {};
    const terraUserId = terraUser.user_id;
    const providerName = mapTerraProviderName(terraUser.provider);

    try {
        let memberId = terraUser.reference_id ? parseInt(terraUser.reference_id, 10) : null;
        if (!memberId && terraUserId) {
            const row = await db.prepare('SELECT member_id FROM member_integrations WHERE external_id = ?').get(terraUserId);
            if (row) memberId = row.member_id;
        }
        if (!memberId) {
            return res.json({ received: true, skipped: 'No matching member' });
        }

        if (type === 'auth' && event.status === 'success' && terraUserId) {
            await db.prepare(`
                INSERT INTO member_integrations (member_id, provider, external_id, status, last_synced_at)
                VALUES (?, ?, ?, 'active', CURRENT_TIMESTAMP)
                ON CONFLICT(member_id, provider) DO UPDATE SET external_id = excluded.external_id, status = 'active', last_synced_at = CURRENT_TIMESTAMP
            `).run(memberId, providerName, terraUserId);
            return res.json({ received: true, connected: providerName });
        }

        if (type === 'deauth' && terraUserId) {
            await db.prepare("UPDATE member_integrations SET status = 'disconnected' WHERE external_id = ?").run(terraUserId);
            return res.json({ received: true, disconnected: providerName });
        }

        if (type === 'body' || type === 'daily' || type === 'sleep') {
            const syncedCount = await processTerraDataEvent(memberId, providerName, type, event.data);
            if (syncedCount > 0) {
                await db.prepare(`
                    INSERT INTO member_integrations (member_id, provider, external_id, status, last_synced_at)
                    VALUES (?, ?, ?, 'active', CURRENT_TIMESTAMP)
                    ON CONFLICT(member_id, provider) DO UPDATE SET external_id = COALESCE(excluded.external_id, member_integrations.external_id), status = 'active', last_synced_at = CURRENT_TIMESTAMP
                `).run(memberId, providerName, terraUserId || null);
            }
            return res.json({ received: true, syncedCount });
        }

        res.json({ received: true });
    } catch (err) {
        console.error('Terra webhook error:', err.message);
        res.status(500).json({ error: 'Terra webhook processing failed.' });
    }
});

// Pull latest today/yesterday data from Terra for connected providers on dashboard load
app.post('/api/integrations/terra/sync', async (req, res) => {
    const { memberId } = req.body || {};
    if (!memberId) return res.status(400).json({ error: 'memberId is required.' });
    if (!terraApiKey || !terraDevId) {
        return res.json({ synced: 0, configured: false });
    }

    try {
        const rows = await db.prepare(
            "SELECT provider, external_id FROM member_integrations WHERE member_id = ? AND status = 'active' AND external_id IS NOT NULL AND external_id != ''"
        ).all(memberId);

        if (rows.length === 0) {
            return res.json({ synced: 0, configured: true });
        }

        const endDate = new Date().toISOString().slice(0, 10);
        const startDate = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
        let totalSynced = 0;

        for (const row of rows) {
            for (const type of ['body', 'daily', 'sleep']) {
                const url = `https://api.tryterra.co/v2/${type}?user_id=${encodeURIComponent(row.external_id)}&start_date=${startDate}&end_date=${endDate}&to_webhook=false`;
                const r = await fetch(url, {
                    headers: { 'dev-id': terraDevId, 'x-api-key': terraApiKey }
                });
                if (!r.ok) continue;
                const payload = await r.json();
                totalSynced += await processTerraDataEvent(memberId, row.provider, type, payload.data);
            }
            await db.prepare('UPDATE member_integrations SET last_synced_at = CURRENT_TIMESTAMP WHERE member_id = ? AND provider = ?')
                .run(memberId, row.provider);
        }

        res.json({ synced: totalSynced, configured: true });
    } catch (err) {
        console.error('Terra auto-sync error:', err.message);
        res.status(500).json({ error: 'Failed to sync with Terra.' });
    }
});

// --- Forum Endpoints ---

// Get member forum settings
app.get('/api/member/forum-settings/:memberId', async (req, res) => {
    try {
        const member = await db.prepare('SELECT id, name, email, forum_username, forum_password FROM members WHERE id = ?').get(req.params.memberId);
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
        const existing = await db.prepare('SELECT id FROM members WHERE forum_username = ? AND id != ?').get(forumUsername, memberId);
        if (existing) {
            return res.status(409).json({ error: 'This Forum Username is already taken by another member.' });
        }

        const salt = bcrypt.genSaltSync(10);
        const hashedPassword = bcrypt.hashSync(forumPassword, salt);

        await db.prepare('UPDATE members SET forum_username = ?, forum_password = ? WHERE id = ?').run(forumUsername, hashedPassword, memberId);
        res.json({ message: 'Forum credentials updated successfully!', forumUsername });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to update forum credentials.' });
    }
});

// Verify forum password access for forum gate
app.post('/api/forum/verify-access', async (req, res) => {
    const { memberId, forumUsername, forumPassword } = req.body;
    if (!memberId || !forumUsername || !forumPassword) {
        return res.status(400).json({ error: 'Member ID, Forum Username, and Forum Password are required.' });
    }

    try {
        const member = await db.prepare('SELECT id, name, email, forum_username, forum_password, is_moderator FROM members WHERE id = ?').get(memberId);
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
app.get('/api/forum/threads', async (req, res) => {
    const category = req.query.category;
    try {
        let threads;
        if (category && category !== 'All') {
            threads = await db.prepare(`
                SELECT ft.*, m.name as author_name, COALESCE(m.forum_username, m.name) as author_username,
                       (SELECT COUNT(*) FROM forum_replies fr WHERE fr.thread_id = ft.id) as reply_count
                FROM forum_threads ft
                JOIN members m ON ft.member_id = m.id
                WHERE ft.category = ?
                ORDER BY ft.created_at DESC
            `).all(category);
        } else {
            threads = await db.prepare(`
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
app.get('/api/forum/threads/:id', async (req, res) => {
    try {
        const thread = await db.prepare(`
            SELECT ft.*, m.name as author_name, COALESCE(m.forum_username, m.name) as author_username
            FROM forum_threads ft
            JOIN members m ON ft.member_id = m.id
            WHERE ft.id = ?
        `).get(req.params.id);

        if (!thread) return res.status(404).json({ error: 'Thread not found.' });

        const replies = await db.prepare(`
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
app.post('/api/forum/threads', async (req, res) => {
    const { memberId, category, title, content } = req.body;
    if (!memberId || !category || !title || !content) {
        return res.status(400).json({ error: 'Category, title, and content are required.' });
    }

    if (!['General', 'Support'].includes(category)) {
        return res.status(400).json({ error: 'Category must be either General or Support.' });
    }

    try {
        const stmt = db.prepare('INSERT INTO forum_threads (member_id, category, title, content) VALUES (?, ?, ?, ?)');
        const result = await stmt.run(memberId, category, title, content);
        res.status(201).json({ message: 'Thread created successfully!', threadId: result.lastInsertRowid });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to create thread.' });
    }
});

// Post Reply to Thread
app.post('/api/forum/threads/:id/replies', async (req, res) => {
    const threadId = req.params.id;
    const { memberId, content } = req.body;
    if (!memberId || !content) {
        return res.status(400).json({ error: 'Member ID and content are required.' });
    }

    try {
        const thread = await db.prepare('SELECT id FROM forum_threads WHERE id = ?').get(threadId);
        if (!thread) return res.status(404).json({ error: 'Thread not found.' });

        const stmt = db.prepare('INSERT INTO forum_replies (thread_id, member_id, content) VALUES (?, ?, ?)');
        const result = await stmt.run(threadId, memberId, content);
        res.status(201).json({ message: 'Reply posted successfully!', replyId: result.lastInsertRowid });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to post reply.' });
    }
});

// Delete Thread (Moderator only)
app.delete('/api/forum/threads/:id', async (req, res) => {
    const threadId = req.params.id;
    const { memberId } = req.body;
    if (!memberId) return res.status(400).json({ error: 'Member ID required.' });
    
    try {
        const member = await db.prepare('SELECT is_moderator FROM members WHERE id = ?').get(memberId);
        if (!member || !member.is_moderator) {
            return res.status(403).json({ error: 'Permission denied. Moderators only.' });
        }
        
        await db.prepare('DELETE FROM forum_threads WHERE id = ?').run(threadId);
        res.json({ message: 'Thread deleted successfully' });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to delete thread.' });
    }
});

// Delete Reply (Moderator only)
app.delete('/api/forum/replies/:id', async (req, res) => {
    const replyId = req.params.id;
    const { memberId } = req.body;
    if (!memberId) return res.status(400).json({ error: 'Member ID required.' });
    
    try {
        const member = await db.prepare('SELECT is_moderator FROM members WHERE id = ?').get(memberId);
        if (!member || !member.is_moderator) {
            return res.status(403).json({ error: 'Permission denied. Moderators only.' });
        }
        
        await db.prepare('DELETE FROM forum_replies WHERE id = ?').run(replyId);
        res.json({ message: 'Reply deleted successfully' });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to delete reply.' });
    }
});

// --- Site Content & Password-Protected Admin Editor Endpoints ---

async function verifyAdminPassword(password) {
    if (!password) return false;
    try {
        if (process.env.ADMIN_PASSWORD && password === process.env.ADMIN_PASSWORD) {
            return true;
        }
        const row = await db.prepare("SELECT value FROM site_settings WHERE key = 'admin_password_hash'").get();
        if (row && row.value && bcrypt.compareSync(password, row.value)) {
            return true;
        }
        // Fallback: also allow any moderator's member password
        const moderators = await db.prepare("SELECT password FROM members WHERE is_moderator = 1").all();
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

async function getPublicSiteContentFromDb() {
    const settingRows = await db.prepare("SELECT key, value FROM site_settings WHERE key != 'admin_password_hash'").all();
    const settings = {};
    for (const r of settingRows) {
        settings[r.key] = r.value;
    }
    const videos = await db.prepare('SELECT * FROM site_videos ORDER BY sort_order ASC, id ASC').all();
    const blogs = await db.prepare('SELECT * FROM site_blogs ORDER BY id DESC').all();
    const ebookRow = await db.prepare(
        "SELECT title, filename, mime_type, external_url, file_size, updated_at, (file_data IS NOT NULL AND file_data != '') AS has_file FROM site_ebooks WHERE id = 1"
    ).get();
    const ebook = ebookRow && (ebookRow.has_file || ebookRow.external_url)
        ? {
            has_ebook: true,
            title: ebookRow.title || 'FIT IS A MUST - The Ultimate Guide',
            filename: ebookRow.filename || null,
            mime_type: ebookRow.mime_type || null,
            external_url: ebookRow.external_url || null,
            file_size: ebookRow.file_size || 0,
            updated_at: ebookRow.updated_at || null,
            source_type: ebookRow.has_file ? 'upload' : 'url'
        }
        : { has_ebook: false };
    const audioRow = await db.prepare(
        "SELECT title, filename, mime_type, external_url, file_size, updated_at, (file_data IS NOT NULL AND file_data != '') AS has_file FROM site_audiobooks WHERE id = 1"
    ).get();
    const audiobook = audioRow && (audioRow.has_file || audioRow.external_url)
        ? {
            has_audio: true,
            title: audioRow.title || 'FIT IS A MUST - Audio Companion',
            filename: audioRow.filename || null,
            mime_type: audioRow.mime_type || null,
            external_url: audioRow.external_url || null,
            file_size: audioRow.file_size || 0,
            updated_at: audioRow.updated_at || null,
            source_type: audioRow.has_file ? 'upload' : 'url'
        }
        : { has_audio: false };
    // Check Health Auto Export (iOS app) format: { data: { metrics: [{ name, data: [{ qty, date }] }] } }
    if (body.data && Array.isArray(body.data.metrics)) {
        for (const m of body.data.metrics) {
            const name = String(m.name || '').toLowerCase();
            const pts = Array.isArray(m.data) ? m.data : [];
            const latest = pts[pts.length - 1];
            if (!latest) continue;
            if (!logDate && latest.date) logDate = String(latest.date).slice(0, 10);
            if (name.includes('weight') || name.includes('body_mass')) {
                const v = parseFloat(latest.qty);
                if (!isNaN(v) && v > 0) weightVal = String(m.units || '').toLowerCase().includes('kg') ? v * 2.20462 : v;
            } else if (name.includes('step')) {
                const total = pts.reduce((sum, p) => sum + (Number(p.qty) || 0), 0);
                if (total > 0) stepsVal = Math.round(total);
            } else if (name.includes('sleep')) {
                const total = pts.reduce((sum, p) => sum + (Number(p.asleep ?? p.qty) || 0), 0);
                if (total > 0) sleepHours = String(m.units || '').toLowerCase().includes('min') ? total / 60 : total;
            }
        }
        if (!body.source && !query.source) source = 'Apple Health';
    }

    return { updated_at: Date.now(), settings, videos, blogs, ebook, audiobook };
}

function getRequestAdminPassword(req) {
    return (req.body && req.body.adminPassword) || req.headers['x-admin-password'] || '';
}

function setNoCacheHeaders(res) {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
}

// Public: Get all site content (settings, videos, blogs)
app.get('/api/site-content', async (req, res) => {
    setNoCacheHeaders(res);
    try {
        res.json(await getPublicSiteContentFromDb());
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

// Test Email Delivery (Admin)
app.post('/api/admin/test-email', async (req, res) => {
    setNoCacheHeaders(res);
    const adminPassword = getRequestAdminPassword(req);
    if (!await verifyAdminPassword(adminPassword)) {
        return res.status(403).json({ error: 'Unauthorized: Invalid admin password.' });
    }
    const to = (req.body?.to || '').trim();
    if (!to) {
        return res.status(400).json({ error: 'Recipient email address is required.' });
    }
    if (!gmailUser || !gmailPass) {
        return res.status(400).json({
            error: 'GMAIL_USER and/or GMAIL_APP_PASSWORD are not set in Netlify Environment variables.'
        });
    }
    try {
        await transporter.sendMail({
            from: `"FIT IS A MUST Support" <${gmailUser}>`,
            to,
            subject: 'FIT IS A MUST - Test Email Delivery',
            text: 'Your Gmail SMTP configuration on fitisamust.com is working!'
        });
        res.json({ success: true, message: `Test email sent to ${to}!` });
    } catch (err) {
        console.error('Test email failed:', err);
        res.status(500).json({ error: `Gmail SMTP error: ${err.message}` });
    }
});

// List All Members (Admin)
app.get('/api/admin/members', async (req, res) => {
    setNoCacheHeaders(res);
    const adminPassword = getRequestAdminPassword(req);
    if (!await verifyAdminPassword(adminPassword)) {
        return res.status(403).json({ error: 'Unauthorized: Invalid admin password.' });
    }
    try {
        const members = await db.prepare(
            'SELECT id, name, email, purchase_date, requires_password_change, is_moderator FROM members ORDER BY id DESC'
        ).all();
        res.json({ members });
    } catch (err) {
        console.error('Error fetching members:', err.message);
        res.status(500).json({ error: 'Failed to load members.' });
    }
});

// Manually Add Member & Send Welcome Email (Admin)
app.post('/api/admin/members', async (req, res) => {
    setNoCacheHeaders(res);
    const adminPassword = getRequestAdminPassword(req);
    if (!await verifyAdminPassword(adminPassword)) {
        return res.status(403).json({ error: 'Unauthorized: Invalid admin password.' });
    }
    const name = (req.body?.name || '').trim() || 'Valued Member';
    const email = (req.body?.email || '').trim();
    if (!email) {
        return res.status(400).json({ error: 'Member email is required.' });
    }
    try {
        const existing = await db.prepare('SELECT id FROM members WHERE email = ? COLLATE NOCASE').get(email);
        if (existing) {
            return res.status(409).json({ error: 'A member with this email already exists.' });
        }
        const tempPassword = crypto.randomBytes(4).toString('hex');
        const hashedPassword = bcrypt.hashSync(tempPassword, bcrypt.genSaltSync(10));
        const info = await db.prepare(
            'INSERT INTO members (name, email, password, requires_password_change) VALUES (?, ?, ?, 1)'
        ).run(name, email, hashedPassword);

        let emailSent = false;
        if (gmailUser && gmailPass) {
            emailSent = await sendInitialTempPasswordEmail(name, email, tempPassword);
        }
        const members = await db.prepare(
            'SELECT id, name, email, purchase_date, requires_password_change, is_moderator FROM members ORDER BY id DESC'
        ).all();
        res.status(201).json({
            success: true,
            id: info.lastInsertRowid,
            emailSent,
            message: emailSent
                ? `Added ${email} and sent welcome email!`
                : `Added ${email} (email not sent—check Gmail settings in Netlify).`,
            members
        });
    } catch (err) {
        console.error('Error adding member:', err.message);
        res.status(500).json({ error: 'Failed to add member.' });
    }
});

// Resend Welcome Email with Fresh Temporary Password (Admin)
app.post('/api/admin/members/:id/resend-welcome', async (req, res) => {
    setNoCacheHeaders(res);
    const adminPassword = getRequestAdminPassword(req);
    if (!await verifyAdminPassword(adminPassword)) {
        return res.status(403).json({ error: 'Unauthorized: Invalid admin password.' });
    }
    if (!gmailUser || !gmailPass) {
        return res.status(400).json({
            error: 'GMAIL_USER and/or GMAIL_APP_PASSWORD are not set in Netlify Environment variables.'
        });
    }
    try {
        const member = await db.prepare('SELECT id, name, email FROM members WHERE id = ?').get(req.params.id);
        if (!member) {
            return res.status(404).json({ error: 'Member not found.' });
        }
        const tempPassword = crypto.randomBytes(4).toString('hex');
        const hashedPassword = bcrypt.hashSync(tempPassword, bcrypt.genSaltSync(10));
        await db.prepare('UPDATE members SET password = ?, requires_password_change = 1 WHERE id = ?').run(hashedPassword, member.id);

        const sent = await sendInitialTempPasswordEmail(member.name, member.email, tempPassword);
        if (!sent) {
            return res.status(500).json({ error: `Failed to send email to ${member.email}. Check Gmail settings in Netlify.` });
        }
        res.json({ success: true, message: `Welcome email sent to ${member.email}!` });
    } catch (err) {
        console.error('Error resending welcome email:', err.message);
        res.status(500).json({ error: 'Failed to resend welcome email.' });
    }
});

// Sync missing paid buyers from Stripe Checkout Sessions into Turso (Admin)
app.post('/api/admin/sync-stripe-buyers', async (req, res) => {
    setNoCacheHeaders(res);
    const adminPassword = getRequestAdminPassword(req);
    if (!await verifyAdminPassword(adminPassword)) {
        return res.status(403).json({ error: 'Unauthorized: Invalid admin password.' });
    }
    if (!stripeSecretKey) {
        return res.status(400).json({ error: 'STRIPE_SECRET_KEY is not set in Netlify Environment variables.' });
    }

    const sendEmails = req.body?.sendEmails !== false;
    try {
        const sessions = await stripe.checkout.sessions.list({ limit: 100, status: 'complete' });
        let added = 0;
        let emailed = 0;
        let alreadyPresent = 0;

        for (const session of sessions.data || []) {
            if (session.payment_status !== 'paid') continue;
            const email = (session.customer_details?.email || '').trim();
            if (!email) continue;
            const name = session.customer_details?.name || 'Valued Member';

            const existing = await db.prepare('SELECT id FROM members WHERE email = ? COLLATE NOCASE').get(email);
            if (existing) {
                alreadyPresent++;
                continue;
            }

            const tempPassword = crypto.randomBytes(4).toString('hex');
            const hashedPassword = bcrypt.hashSync(tempPassword, bcrypt.genSaltSync(10));
            const purchaseDate = session.created ? new Date(session.created * 1000).toISOString() : null;
            await db.prepare(
                `INSERT INTO members (name, email, password, purchase_date, requires_password_change) VALUES (?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP), 1)`
            ).run(name, email, hashedPassword, purchaseDate);
            added++;

            if (sendEmails && gmailUser && gmailPass) {
                const sent = await sendInitialTempPasswordEmail(name, email, tempPassword);
                if (sent) emailed++;
            }
        }

        const members = await db.prepare(
            'SELECT id, name, email, purchase_date, requires_password_change, is_moderator FROM members ORDER BY id DESC'
        ).all();

        res.json({
            success: true,
            added,
            emailed,
            alreadyPresent,
            message: added > 0
                ? `Synced ${added} new buyer(s) from Stripe (${emailed} welcome email(s) sent).`
                : `All ${alreadyPresent} paid Stripe buyer(s) are already in the member list.`,
            members
        });
    } catch (err) {
        console.error('Error syncing Stripe buyers:', err);
        res.status(500).json({ error: err.message || 'Failed to sync buyers from Stripe.' });
    }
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
    if (!await verifyAdminPassword(currentPassword)) {
        return res.status(403).json({ error: 'Current admin password is incorrect.' });
    }
    try {
        const hash = bcrypt.hashSync(newPassword, 10);
        await db.prepare("INSERT OR REPLACE INTO site_settings (key, value) VALUES ('admin_password_hash', ?)").run(hash);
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
    if (!await verifyAdminPassword(adminPassword)) {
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
        const upsert = db.prepare('INSERT OR REPLACE INTO site_settings (key, value) VALUES (?, ?)');
        for (const key of allowedKeys) {
            if (settings[key] !== undefined) {
                await upsert.run(key, String(settings[key]).trim());
            }
        }
        res.json({
            success: true,
            message: 'Site settings updated successfully!',
            siteContent: await getPublicSiteContentFromDb()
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
    if (!await verifyAdminPassword(adminPassword)) {
        return res.status(403).json({ error: 'Unauthorized: Invalid admin password.' });
    }
    if (!title || !description) {
        return res.status(400).json({ error: 'Title and description are required.' });
    }
    try {
        const stmt = db.prepare('INSERT INTO site_videos (title, description, video_url, sort_order) VALUES (?, ?, ?, ?)');
        const result = await stmt.run(title.trim(), description.trim(), (video_url || '#').trim(), Number(sort_order) || 0);
        const video = await db.prepare('SELECT * FROM site_videos WHERE id = ?').get(result.lastInsertRowid);
        res.status(201).json({
            success: true,
            message: 'Video added successfully!',
            video,
            siteContent: await getPublicSiteContentFromDb()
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
    if (!await verifyAdminPassword(adminPassword)) {
        return res.status(403).json({ error: 'Unauthorized: Invalid admin password.' });
    }
    if (!title || !description) {
        return res.status(400).json({ error: 'Title and description are required.' });
    }
    try {
        const result = await db.prepare('UPDATE site_videos SET title = ?, description = ?, video_url = ?, sort_order = ? WHERE id = ?')
            .run(title.trim(), description.trim(), (video_url || '#').trim(), Number(sort_order) || 0, id);
        if (result.changes === 0) {
            return res.status(404).json({ error: 'Video not found.' });
        }
        const video = await db.prepare('SELECT * FROM site_videos WHERE id = ?').get(id);
        res.json({
            success: true,
            message: 'Video updated successfully!',
            video,
            siteContent: await getPublicSiteContentFromDb()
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
    if (!await verifyAdminPassword(adminPassword)) {
        return res.status(403).json({ error: 'Unauthorized: Invalid admin password.' });
    }
    try {
        await db.prepare('DELETE FROM site_videos WHERE id = ?').run(id);
        res.json({
            success: true,
            message: 'Video deleted successfully!',
            siteContent: await getPublicSiteContentFromDb()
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
    if (!await verifyAdminPassword(adminPassword)) {
        return res.status(403).json({ error: 'Unauthorized: Invalid admin password.' });
    }
    if (!title || !excerpt) {
        return res.status(400).json({ error: 'Blog title and excerpt are required.' });
    }
    try {
        const stmt = db.prepare('INSERT INTO site_blogs (tag, title, excerpt, content, author) VALUES (?, ?, ?, ?, ?)');
        const result = await stmt.run(
            (tag || 'Update').trim(),
            title.trim(),
            excerpt.trim(),
            (content || excerpt).trim(),
            (author || 'FIT IS A MUST Team').trim()
        );
        const blog = await db.prepare('SELECT * FROM site_blogs WHERE id = ?').get(result.lastInsertRowid);
        res.status(201).json({
            success: true,
            message: 'Blog post published!',
            blog,
            siteContent: await getPublicSiteContentFromDb()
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
    if (!await verifyAdminPassword(adminPassword)) {
        return res.status(403).json({ error: 'Unauthorized: Invalid admin password.' });
    }
    if (!title || !excerpt) {
        return res.status(400).json({ error: 'Blog title and excerpt are required.' });
    }
    try {
        const result = await db.prepare('UPDATE site_blogs SET tag = ?, title = ?, excerpt = ?, content = ?, author = ? WHERE id = ?')
            .run(
                (tag || 'Update').trim(),
                title.trim(),
                excerpt.trim(),
                (content || excerpt).trim(),
                (author || 'FIT IS A MUST Team').trim(),
                id
            );
        if (result.changes === 0) {
            return res.status(404).json({ error: 'Blog post not found.' });
        }
        const blog = await db.prepare('SELECT * FROM site_blogs WHERE id = ?').get(id);
        res.json({
            success: true,
            message: 'Blog post updated!',
            blog,
            siteContent: await getPublicSiteContentFromDb()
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
    if (!await verifyAdminPassword(adminPassword)) {
        return res.status(403).json({ error: 'Unauthorized: Invalid admin password.' });
    }
    try {
        await db.prepare('DELETE FROM site_blogs WHERE id = ?').run(id);
        res.json({
            success: true,
            message: 'Blog post deleted!',
            siteContent: await getPublicSiteContentFromDb()
        });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Failed to delete blog post.' });
    }
});

// Upload or Link eBook (Admin)
app.post('/api/admin/ebook', async (req, res) => {
    setNoCacheHeaders(res);
    const { title, filename, mimeType, fileDataBase64, externalUrl } = req.body || {};
    const adminPassword = getRequestAdminPassword(req);
    if (!await verifyAdminPassword(adminPassword)) {
        return res.status(403).json({ error: 'Unauthorized: Invalid admin password.' });
    }

    const cleanTitle = (title || 'FIT IS A MUST - The Ultimate Guide').trim();
    const cleanUrl = (externalUrl || '').trim();
    const cleanBase64 = (fileDataBase64 || '').trim();

    if (!cleanBase64 && !cleanUrl) {
        return res.status(400).json({ error: 'Please select an eBook file to upload or enter an eBook URL.' });
    }
    if (cleanUrl && !/^https?:\/\//i.test(cleanUrl)) {
        return res.status(400).json({ error: 'eBook URL must start with http:// or https://' });
    }

    let fileSize = 0;
    if (cleanBase64) {
        fileSize = Buffer.byteLength(cleanBase64, 'base64');
        if (fileSize > 4.2 * 1024 * 1024) {
            return res.status(413).json({ error: 'Uploaded file is too large (max 4 MB). For larger PDFs, paste a link in the External URL field.' });
        }
    }

    try {
        await db.prepare(`
            INSERT OR REPLACE INTO site_ebooks (id, title, filename, mime_type, file_data, external_url, file_size, updated_at)
            VALUES (1, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        `).run(
            cleanTitle,
            cleanBase64 ? (filename || 'fitisamust-ebook.pdf').trim() : null,
            cleanBase64 ? (mimeType || 'application/pdf').trim() : null,
            cleanBase64 || null,
            cleanBase64 ? null : cleanUrl,
            fileSize
        );
        res.json({
            success: true,
            message: 'eBook saved successfully!',
            siteContent: await getPublicSiteContentFromDb()
        });
    } catch (err) {
        console.error('Error saving eBook:', err.message);
        res.status(500).json({ error: 'Failed to save eBook.' });
    }
});

// Remove eBook (Admin)
app.delete('/api/admin/ebook', async (req, res) => {
    setNoCacheHeaders(res);
    const adminPassword = getRequestAdminPassword(req);
    if (!await verifyAdminPassword(adminPassword)) {
        return res.status(403).json({ error: 'Unauthorized: Invalid admin password.' });
    }
    try {
        await db.prepare('DELETE FROM site_ebooks WHERE id = 1').run();
        res.json({
            success: true,
            message: 'eBook removed.',
            siteContent: await getPublicSiteContentFromDb()
        });
    } catch (err) {
        console.error('Error removing eBook:', err.message);
        res.status(500).json({ error: 'Failed to remove eBook.' });
    }
});

// Download / Open eBook (Members or Admin)
app.get('/api/ebook/download', async (req, res) => {
    setNoCacheHeaders(res);
    try {
        const memberId = req.query.memberId;
        const adminPassword = req.query.adminPassword || req.headers['x-admin-password'];

        let authorized = false;
        if (adminPassword && await verifyAdminPassword(adminPassword)) {
            authorized = true;
        } else if (memberId) {
            const member = await db.prepare('SELECT id FROM members WHERE id = ?').get(memberId);
            if (member) authorized = true;
        }

        if (!authorized) {
            return res.status(403).json({ error: 'Member access required to download the eBook.' });
        }

        const row = await db.prepare('SELECT * FROM site_ebooks WHERE id = 1').get();
        if (!row || (!row.file_data && !row.external_url)) {
            return res.status(404).json({ error: 'No eBook has been uploaded yet.' });
        }

        if (row.external_url && !row.file_data) {
            return res.redirect(row.external_url);
        }

        const buf = Buffer.from(row.file_data, 'base64');
        const safeFilename = (row.filename || 'fitisamust-ebook.pdf').replace(/["\\r\\n]/g, '');
        const disposition = req.query.view === '1' ? 'inline' : 'attachment';
        res.set('Content-Type', row.mime_type || 'application/pdf');
        res.set('Content-Disposition', `${disposition}; filename="${safeFilename}"`);
        res.send(buf);
    } catch (err) {
        console.error('Error serving eBook:', err.message);
        res.status(500).json({ error: 'Failed to download eBook.' });
    }
});

// Upload or Link MP3 Audio (Admin)
app.post('/api/admin/audiobook', async (req, res) => {
    setNoCacheHeaders(res);
    const { title, filename, mimeType, fileDataBase64, externalUrl } = req.body || {};
    const adminPassword = getRequestAdminPassword(req);
    if (!await verifyAdminPassword(adminPassword)) {
        return res.status(403).json({ error: 'Unauthorized: Invalid admin password.' });
    }

    const cleanTitle = (title || 'FIT IS A MUST - Audio Companion').trim();
    const cleanUrl = (externalUrl || '').trim();
    const cleanBase64 = (fileDataBase64 || '').trim();

    if (!cleanBase64 && !cleanUrl) {
        return res.status(400).json({ error: 'Please select an MP3 file to upload or enter an audio URL.' });
    }
    if (cleanUrl && !/^https?:\/\//i.test(cleanUrl)) {
        return res.status(400).json({ error: 'Audio URL must start with http:// or https://' });
    }

    let fileSize = 0;
    if (cleanBase64) {
        fileSize = Buffer.byteLength(cleanBase64, 'base64');
        if (fileSize > 4.2 * 1024 * 1024) {
            return res.status(413).json({ error: 'Uploaded MP3 is too large (max 4 MB). For larger audio files, paste a link in the External URL field.' });
        }
    }

    try {
        await db.prepare(`
            INSERT OR REPLACE INTO site_audiobooks (id, title, filename, mime_type, file_data, external_url, file_size, updated_at)
            VALUES (1, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        `).run(
            cleanTitle,
            cleanBase64 ? (filename || 'fitisamust-audio.mp3').trim() : null,
            cleanBase64 ? (mimeType || 'audio/mpeg').trim() : null,
            cleanBase64 || null,
            cleanBase64 ? null : cleanUrl,
            fileSize
        );
        res.json({
            success: true,
            message: 'MP3 audio saved successfully!',
            siteContent: await getPublicSiteContentFromDb()
        });
    } catch (err) {
        console.error('Error saving MP3 audio:', err.message);
        res.status(500).json({ error: 'Failed to save MP3 audio.' });
    }
});

// Remove MP3 Audio (Admin)
app.delete('/api/admin/audiobook', async (req, res) => {
    setNoCacheHeaders(res);
    const adminPassword = getRequestAdminPassword(req);
    if (!await verifyAdminPassword(adminPassword)) {
        return res.status(403).json({ error: 'Unauthorized: Invalid admin password.' });
    }
    try {
        await db.prepare('DELETE FROM site_audiobooks WHERE id = 1').run();
        res.json({
            success: true,
            message: 'MP3 audio removed.',
            siteContent: await getPublicSiteContentFromDb()
        });
    } catch (err) {
        console.error('Error removing MP3 audio:', err.message);
        res.status(500).json({ error: 'Failed to remove MP3 audio.' });
    }
});

// Stream or Download MP3 Audio (Members or Admin)
app.get('/api/audiobook/stream', async (req, res) => {
    setNoCacheHeaders(res);
    try {
        const memberId = req.query.memberId;
        const adminPassword = req.query.adminPassword || req.headers['x-admin-password'];

        let authorized = false;
        if (adminPassword && await verifyAdminPassword(adminPassword)) {
            authorized = true;
        } else if (memberId) {
            const member = await db.prepare('SELECT id FROM members WHERE id = ?').get(memberId);
            if (member) authorized = true;
        }

        if (!authorized) {
            return res.status(403).json({ error: 'Member access required to listen to the audio.' });
        }

        const row = await db.prepare('SELECT * FROM site_audiobooks WHERE id = 1').get();
        if (!row || (!row.file_data && !row.external_url)) {
            return res.status(404).json({ error: 'No MP3 audio has been uploaded yet.' });
        }

        if (row.external_url && !row.file_data) {
            return res.redirect(row.external_url);
        }

        const buf = Buffer.from(row.file_data, 'base64');
        const safeFilename = (row.filename || 'fitisamust-audio.mp3').replace(/["\\r\\n]/g, '');
        const disposition = req.query.download === '1' ? 'attachment' : 'inline';
        res.set('Content-Type', row.mime_type || 'audio/mpeg');
        res.set('Content-Disposition', `${disposition}; filename="${safeFilename}"`);
        res.send(buf);
    } catch (err) {
        console.error('Error serving MP3 audio:', err.message);
        res.status(500).json({ error: 'Failed to load MP3 audio.' });
    }
});

// Import rows from local database.sqlite into hosted Turso DB (Admin)
const IMPORTABLE_TABLES = {
    members: ['id', 'name', 'email', 'password', 'purchase_date', 'reset_token', 'reset_token_expires', 'requires_password_change', 'forum_username', 'forum_password', 'is_moderator'],
    intake_profiles: ['id', 'member_id', 'gender', 'age', 'height', 'weight', 'activity_level', 'goal', 'target_cal', 'target_pro', 'target_carb', 'target_fat', 'created_at'],
    goals: ['id', 'member_id', 'goal_type', 'target_value', 'current_value', 'created_at'],
    food_logs: ['id', 'member_id', 'food_name', 'calories', 'protein', 'carbs', 'fat', 'meal_type', 'log_date'],
    weight_logs: ['id', 'member_id', 'weight', 'log_date', 'source'],
    member_integrations: ['id', 'member_id', 'provider', 'external_id', 'access_token', 'refresh_token', 'last_synced_at', 'status'],
    forum_threads: ['id', 'member_id', 'category', 'title', 'content', 'created_at'],
    forum_replies: ['id', 'thread_id', 'member_id', 'content', 'created_at'],
    site_settings: ['key', 'value'],
    site_videos: ['id', 'title', 'description', 'video_url', 'sort_order', 'created_at'],
    site_blogs: ['id', 'tag', 'title', 'excerpt', 'content', 'author', 'created_at'],
    global_foods: ['id', 'name', 'calories', 'protein', 'carbs', 'fat'],
};

app.post('/api/admin/import-database', async (req, res) => {
    setNoCacheHeaders(res);
    const { table, rows } = req.body || {};
    const adminPassword = getRequestAdminPassword(req);
    if (!await verifyAdminPassword(adminPassword)) {
        return res.status(403).json({ error: 'Unauthorized: Invalid admin password.' });
    }
    if (!table || !IMPORTABLE_TABLES[table]) {
        return res.status(400).json({ error: `Unsupported table: ${table}` });
    }
    if (!Array.isArray(rows)) {
        return res.status(400).json({ error: 'rows array is required.' });
    }
    if (rows.length === 0) {
        const countRow = await db.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).get();
        return res.json({ success: true, table, imported: 0, total: countRow ? countRow.count : 0 });
    }

    const allowedCols = IMPORTABLE_TABLES[table];
    const cols = allowedCols.filter((c) => Object.prototype.hasOwnProperty.call(rows[0], c));
    if (cols.length === 0) {
        return res.status(400).json({ error: `No matching columns found for ${table}.` });
    }

    const colList = cols.map((c) => `"${c}"`).join(', ');
    const placeholders = cols.map(() => '?').join(', ');
    const sql = `INSERT OR IGNORE INTO "${table}" (${colList}) VALUES (${placeholders})`;

    try {
        const statements = rows.map((row) => ({
            sql,
            args: cols.map((c) => (row[c] === undefined ? null : row[c])),
        }));
        await db.batch(statements);
        const countRow = await db.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).get();
        res.json({
            success: true,
            table,
            imported: rows.length,
            total: countRow ? countRow.count : rows.length
        });
    } catch (err) {
        console.error(`Error importing ${table}:`, err.message);
        res.status(500).json({ error: `Failed to import ${table}: ${err.message}` });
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
