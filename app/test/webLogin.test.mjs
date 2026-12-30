// Signing in from the iOS app: the system's login page instead of a popup.
//
// Run with:  node app/test/webLogin.test.mjs

import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { codeFromLogin, googleIdToken, GOOGLE_TOKEN_URL } from '../src/services/webLogin.mjs';

if (!globalThis.crypto) globalThis.crypto = webcrypto;

let passed = 0;
async function test(name, fn) { await fn(); passed++; console.log(`  ✓ ${name}`); }

const CLIENT = '123-abc.apps.googleusercontent.com';
const REDIRECT = 'com.googleusercontent.apps.123-abc:/oauth2redirect';
const answering = (fields, seen = []) => async request => {
    seen.push(request);
    const state = new URL(request.url).searchParams.get('state');
    return { url: `${request.scheme}:/oauth2redirect?${new URLSearchParams({ state, ...fields })}` };
};

await test('a Google sign-in trades the code for an identity, with the verifier the page was opened with', async () => {
    const opened = [], posted = [];
    const token = await googleIdToken(answering({ code: 'c1' }, opened), CLIENT, async (url, options) => {
        posted.push([url, options.body]);
        return { ok: true, json: async () => ({ id_token: 'who' }) };
    });
    assert.equal(token, 'who');
    const asked = new URL(opened[0].url).searchParams;
    assert.equal(opened[0].scheme, 'com.googleusercontent.apps.123-abc');
    assert.equal(asked.get('redirect_uri'), REDIRECT);
    const [url, body] = posted[0];
    assert.equal(url, GOOGLE_TOKEN_URL);
    assert.equal(body.get('code'), 'c1');
    assert.equal(body.get('redirect_uri'), REDIRECT);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body.get('code_verifier')));
    assert.equal(Buffer.from(digest).toString('base64url'), asked.get('code_challenge'));
});

await test('an answer to another request is refused before any token is asked for', async () => {
    await assert.rejects(googleIdToken(answering({ code: 'c1', state: 'other' }), CLIENT,
        () => assert.fail('no request may be made')), /did not match/);
});

await test('saying no on the page counts as cancelled, like closing it', async () => {
    const url = 'https://www.dropbox.com/oauth2/authorize?state=s';
    const redirect = 'db-key://2/token';
    await assert.rejects(codeFromLogin(answering({ error: 'access_denied' }), { url, redirect, state: 's' }),
        e => e.code === 'cancelled');
    const closed = Object.assign(new Error('Sign-in cancelled.'), { code: 'cancelled' });
    await assert.rejects(codeFromLogin(async () => { throw closed; }, { url, redirect, state: 's' }), closed);
});

await test('a Dropbox answer is read from its own kind of address', async () => {
    const code = await codeFromLogin(async ({ scheme }) => {
        assert.equal(scheme, 'db-key');
        return { url: 'db-key://2/token?state=s&code=c2' };
    }, { url: 'https://x', redirect: 'db-key://2/token', state: 's' });
    assert.equal(code, 'c2');
});

await test('a refused exchange is an error, not a sign-in', async () => {
    await assert.rejects(googleIdToken(answering({ code: 'c' }), CLIENT, async () => ({ ok: false, status: 400 })), /400/);
    await assert.rejects(googleIdToken(answering({ code: 'c' }), CLIENT, async () => ({ ok: true, json: async () => ({}) })), /no identity/);
});

console.log(`${passed} web login tests passed`);
