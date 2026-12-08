// Local development server: serves the static site + API on http://localhost:3001
// Uses TURSO_DATABASE_URL from .env if set, otherwise the local database.sqlite file.
require('dotenv').config();
const path = require('path');
const express = require('express');

if (!process.env.TURSO_DATABASE_URL) {
    const { createClient } = require('@libsql/client');
    const db = require('./lib/db');
    const localUrl = 'file:' + path.join(__dirname, 'database.sqlite').replace(/\\/g, '/');
    db.setClient(createClient({ url: localUrl, intMode: 'number' }), false);
    console.log(`Database: ${localUrl}`);
}

const app = require('./lib/app');
const PORT = process.env.PORT || 3001;

app.use(express.static(path.join(__dirname)));

app.listen(PORT, () => {
    console.log(`Server is running on http://localhost:${PORT}`);
});
