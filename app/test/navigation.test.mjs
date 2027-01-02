// Where Back goes (src/js/navigation.mjs), on a stand-in for the browser's
// history. test/e2e/navigation.mjs does the same in a real browser.
//
// Run with:  node app/test/navigation.test.mjs

import assert from 'node:assert/strict';
import { createNavigation, parentOf, isNewPage } from '../src/js/navigation.mjs';

let passed = 0;
async function test(name, fn) { await fn(); passed++; console.log('  ✓ ' + name); }
const settle = () => new Promise(r => setTimeout(r, 5));

// A browser whose history starts on another site, and a router on top of it.
function visit(first) {
    const entries = [{ page: 'other site' }];
    let at = 0;
    let onPop;
    const hooks = [];
    const win = {
        setTimeout, addEventListener: (type, fn) => { if (type === 'popstate') onPop = fn; },
        history: {
            get state() { return entries[at].state || null; },
            replaceState(s) { entries[at].state = s; },
        },
    };
    const route = (name, query = {}) => ({
        name, query, matched: [{}], fullPath: `/${name}?${new URLSearchParams(query)}`,
    });
    const router = {
        currentRoute: { name: null, query: {}, matched: [], fullPath: '/' },
        afterEach: fn => hooks.push(fn),
        resolve: l => ({ route: route(l.name, l.query) }),
        _arrive(to) { const from = this.currentRoute; this.currentRoute = to; hooks.forEach(h => h(to, from)); },
        async push(l) {
            const to = route(l.name, l.query);
            entries.splice(at + 1, Infinity, { page: to, state: { key: String(Math.random()) } });
            at++;
            this._arrive(to);
        },
        async replace(l) { entries[at].page = route(l.name, l.query); this._arrive(entries[at].page); },
        back() {
            at--;
            if (entries[at].page === 'other site') { this.left = true; return; }
            onPop();
            this._arrive(entries[at].page);
        },
    };
    const state = { canGoBack: false, previous: '' };
    const nav = createNavigation({ router, state, win });
    entries.push({ page: route(first.name, first.query) });
    at = 1;
    router._arrive(entries[1].page);
    return { nav, router, state, entries, go: (name, query) => router.push({ name, query }) };
}

await test('the first page of a visit never leads back to another site', async () => {
    const v = visit({ name: 'tune', query: { tuneID: '1' } });
    assert.equal(v.state.canGoBack, true);
    v.nav.back(); await settle();
    assert.equal(v.router.currentRoute.name, 'search');
    assert.equal(v.router.left, undefined);
    assert.equal(v.state.canGoBack, false);
    v.nav.back();
    assert.equal(v.router.left, undefined, 'nor does a stray call');
});

await test('pages opened from each other are retraced, whatever they are', async () => {
    const v = visit({ name: 'favourites' });
    await v.go('tune', { tuneID: '1' });
    await v.go('places');
    assert.equal(v.state.canGoBack, true);
    v.nav.back(); await settle();
    assert.equal(v.router.currentRoute.name, 'tune');
    v.nav.back(); await settle();
    assert.equal(v.router.currentRoute.name, 'favourites');
    assert.equal(v.state.canGoBack, false);
});

await test('the menu starts afresh, and a menu tap that led nowhere is forgotten', async () => {
    const v = visit({ name: 'search' });
    await v.go('tune', { tuneID: '1' });
    v.nav.fromMenu(); await v.go('sets');
    assert.equal(v.state.canGoBack, false);
    v.nav.fromMenu(); await settle();
    await v.go('sets', { setID: 'a' });
    assert.equal(v.state.canGoBack, true);
});

await test('going up to the page before takes Back; to another page it opens it', async () => {
    const v = visit({ name: 'sets' });
    await v.go('sets', { setID: 'a' });
    const length = v.entries.length;
    await v.nav.goUpTo({ name: 'sets' }); await settle();
    assert.equal(v.entries.length, length);
    assert.equal(v.state.canGoBack, false);

    const w = visit({ name: 'tune', query: { tuneID: '1' } });
    await w.go('sets', { setID: 'a' });
    await w.nav.goUpTo({ name: 'sets' });
    assert.equal(w.router.currentRoute.fullPath, '/sets?');
    w.nav.back(); await settle();
    assert.equal(w.router.currentRoute.query.setID, 'a');
});

await test('an editor leads to its set, a set to the list', () => {
    assert.deepEqual(parentOf({ name: 'sets', query: { setID: 'a', edit: '1' } }), { name: 'sets', query: { setID: 'a' } });
    assert.deepEqual(parentOf({ name: 'sets', query: { edit: 'new' } }), { name: 'sets' });
    assert.deepEqual(parentOf({ name: 'sets', query: { setID: 'a' } }), { name: 'sets' });
    assert.equal(parentOf({ name: 'sets', query: {} }), null);
    assert.equal(parentOf({ name: 'favourites', query: {} }), null);
});

await test('a changed query keeps the scroll, except where it is another page', () => {
    assert.equal(isNewPage({ name: 'session-analysis' }, { name: 'session-analysis' }), false);
    assert.equal(isNewPage({ name: 'tune' }, { name: 'tune' }), true);
    assert.equal(isNewPage({ name: 'tune' }, { name: 'favourites' }), true);
});

console.log(`\n${passed} passed`);
