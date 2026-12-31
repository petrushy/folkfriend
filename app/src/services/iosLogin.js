// Google sign-in and Dropbox in the iOS app, where a popup cannot work.
// Imported by main.js; does nothing in a browser.
import { Capacitor, registerPlugin } from '@capacitor/core';
import { GoogleAuthProvider, signInWithCredential } from 'firebase/auth';
import store from './store.js';
import { useNativeLogin } from './dropbox.js';
import { codeFromLogin, googleIdToken } from './webLogin.mjs';

// Of the iOS app in the Firebase project. Public, like the web configuration.
const GOOGLE_CLIENT_ID = process.env.VUE_APP_GOOGLE_IOS_CLIENT_ID
    || '253027926478-t4iu651sjdkifot770v5sf37fr19prf0.apps.googleusercontent.com';

export function startIosLogin() {
    if (!Capacitor.isNativePlatform() || !Capacitor.isPluginAvailable('WebLogin')) return;
    const plugin = registerPlugin('WebLogin');
    const open = options => plugin.open(options);
    useNativeLogin(request => codeFromLogin(open, request));
    store.useNativeSignIn(async auth => {
        if (!GOOGLE_CLIENT_ID) throw new Error('Google sign-in is not set up in this build.');
        const idToken = await googleIdToken(open, GOOGLE_CLIENT_ID);
        await signInWithCredential(auth, GoogleAuthProvider.credential(idToken));
    });
}
