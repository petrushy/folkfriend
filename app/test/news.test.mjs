// The News posts and what counts as unseen (src/js/news.mjs).
//
// Run with:  node app/test/news.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { NEWS, parseSeen, unseenPosts } from '../src/js/news.mjs';

let passed = 0;
function test(name, fn) { fn(); passed++; console.log('  ✓ ' + name); }
const ids = posts => posts.map(p => p.id);

test('posts are newest first, with ids that only go up', () => {
    for (let i = 1; i < NEWS.length; i++) {
        assert.ok(NEWS[i - 1].id > NEWS[i].id, `id ${NEWS[i - 1].id} is above ${NEWS[i].id}`);
        assert.ok(NEWS[i - 1].date >= NEWS[i].date, `${NEWS[i - 1].date} is above ${NEWS[i].date}`);
    }
});

test('every post has a real date, a title and something to say', () => {
    for (const p of NEWS) {
        assert.ok(Number.isInteger(p.id) && p.id > 0);
        assert.equal(new Date(p.date).toISOString().slice(0, 10), p.date);
        assert.ok(p.title);
        assert.ok(p.intro || p.items.length, p.title);
        for (const item of p.items) assert.ok(item.name && item.text, p.title);
    }
});

test('every link opens a page the app has', () => {
    const router = readFileSync(new URL('../src/router/index.js', import.meta.url), 'utf8');
    const paths = [...router.matchAll(/path: '([^']+)'/g)].map(m => m[1]);
    for (const p of NEWS) for (const { to } of p.items) if (to) assert.ok(paths.includes(to), to);
});

test('a post is unseen until it, or a newer one, has been shown', () => {
    const posts = [{ id: 3 }, { id: 2 }, { id: 1 }];
    assert.deepEqual(ids(unseenPosts(posts, 1)), [3, 2]);
    assert.deepEqual(ids(unseenPosts(posts, 3)), []);
    assert.deepEqual(ids(unseenPosts(posts, 4)), [], 'seen in a newer build than this one');
});

test('a device that has never opened News gets only the newest as new', () => {
    assert.deepEqual(ids(unseenPosts([{ id: 3 }, { id: 2 }], null)), [3]);
});

test('a stored value that is not a number counts as never opened', () => {
    for (const raw of [null, '', 'NaN', '-1', '{}']) assert.equal(parseSeen(raw), null);
    assert.equal(parseSeen('11'), 11);
});

console.log(`\n${passed} passed`);
