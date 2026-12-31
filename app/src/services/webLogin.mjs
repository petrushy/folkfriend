// Signing in through the system's own login page (WebLoginPlugin.swift), for
// the iOS app. OAuth with PKCE and no secret: the page hands back a code, and
// only whoever made the verifier can trade it for a token.
import { base64url } from './dropboxClient.mjs';

export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';

const random = bytes => base64url(crypto.getRandomValues(new Uint8Array(bytes)));

function failure(message, code) {
    return Object.assign(new Error(message), { code });
}

// Opens `url` and returns the code it comes back with. `state` is the one in
// the url: an answer to some other request is refused.
export async function codeFromLogin(open, { url, redirect, state }) {
    const answer = new URL((await open({ url, scheme: redirect.split(':')[0] })).url);
    if (answer.searchParams.get('state') !== state) throw failure('The sign-in answer did not match.', 'failed');
    if (answer.searchParams.get('error') === 'access_denied') throw failure('Sign-in cancelled.', 'cancelled');
    const code = answer.searchParams.get('code');
    if (!code) throw failure('The sign-in page returned no code.', 'failed');
    return code;
}

// A Google ID token, which Firebase accepts as proof of who signed in.
// `clientId` is that of the iOS app; Google derives its redirect from it.
export async function googleIdToken(open, clientId, fetcher = (...args) => fetch(...args)) {
    const redirect = `${clientId.split('.').reverse().join('.')}:/oauth2redirect`;
    const verifier = random(48);
    const state = random(24);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    const code = await codeFromLogin(open, {
        redirect, state,
        url: `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
            client_id: clientId, redirect_uri: redirect, response_type: 'code', scope: 'openid email profile',
            state, code_challenge: base64url(new Uint8Array(digest)), code_challenge_method: 'S256',
        })}`,
    });
    const response = await fetcher(GOOGLE_TOKEN_URL, { method: 'POST', body: new URLSearchParams({
        grant_type: 'authorization_code', client_id: clientId, code, code_verifier: verifier, redirect_uri: redirect,
    }) });
    if (!response.ok) throw failure(`Google did not accept the sign-in (${response.status}).`, 'failed');
    const { id_token: idToken } = await response.json();
    if (!idToken) throw failure('Google returned no identity.', 'failed');
    return idToken;
}
