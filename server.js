// Local development server: serves the static site + API on http://localhost:3001
// Uses TURSO_DATABASE_URL from .env if set, otherwise the local database.sqlite file.
require('dotenv').config();
const path = require('path');
const express = require('express');
const app = require('./lib/app');

const PORT = process.env.PORT || 3001;

app.use(express.static(path.join(__dirname)));

app.listen(PORT, () => {
    console.log(`Server is running on http://localhost:${PORT}`);
});
