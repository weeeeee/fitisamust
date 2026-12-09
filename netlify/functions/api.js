// Netlify Function entry point: all /api/* requests are routed here (see netlify.toml).
// Data is stored in Turso; set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN in Netlify env vars.
const serverless = require('serverless-http');
const app = require('../../lib/app');

module.exports.handler = serverless(app, {
    binary: ['application/pdf', 'application/epub+zip', 'audio/*', 'image/*', 'application/octet-stream']
});
