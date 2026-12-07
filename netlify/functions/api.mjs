// Netlify Function (v2) that serves the Express API in netlify/lib/app.js.
// Requests reach it via the /api/* rewrite in netlify.toml.
import serverless from 'serverless-http';
import app from '../lib/app.js';

const expressHandler = serverless(app);

export default async (req) => {
    const url = new URL(req.url);
    const headers = {};
    req.headers.forEach((value, key) => { headers[key] = value; });

    const multiValueQueryStringParameters = {};
    for (const [key, value] of url.searchParams) {
        (multiValueQueryStringParameters[key] ||= []).push(value);
    }

    const bodyBuffer = ['GET', 'HEAD'].includes(req.method) ? null : Buffer.from(await req.arrayBuffer());

    const result = await expressHandler({
        httpMethod: req.method,
        path: url.pathname,
        headers,
        queryStringParameters: Object.fromEntries(url.searchParams),
        multiValueQueryStringParameters,
        body: bodyBuffer && bodyBuffer.length ? bodyBuffer.toString('base64') : null,
        isBase64Encoded: true,
        requestContext: {}
    }, {});

    const responseHeaders = new Headers();
    for (const [key, value] of Object.entries(result.headers || {})) {
        if (value !== undefined) responseHeaders.set(key, String(value));
    }
    for (const [key, values] of Object.entries(result.multiValueHeaders || {})) {
        responseHeaders.delete(key);
        for (const value of values) responseHeaders.append(key, String(value));
    }

    const status = result.statusCode || 200;
    const noBody = req.method === 'HEAD' || status === 204 || status === 304;
    const body = noBody || result.body == null
        ? null
        : (result.isBase64Encoded ? Buffer.from(result.body, 'base64') : result.body);

    return new Response(body, { status, headers: responseHeaders });
};
