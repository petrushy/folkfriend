// Where Back goes, on every page. Tested by test/navigation.test.mjs.
//
// The browser's history cannot say what is behind the current entry: it may be
// another page of the app, another web site, or nothing. So each entry the app
// makes carries, in `history.state`, how many steps Back can take and still
// show what led here:
//
//   ffDepth  0 for a page opened from the menu, or the first page of a visit;
//            one more for every page opened from another.
//   ffPrev   the address of the page before, when ffDepth > 0.
//
// Kept in the entry itself, it survives a reload and a trip to another site.

// Where Back leads from a page that was opened with nothing behind it, such as
// a tune from a shared link. Pages in the menu need none: they are the top.
export function parentOf(route) {
    switch (route.name) {
    case 'tune':
    case 'results':
    case 'notes':
    case 'history':
        return { name: 'search' };
    case 'sets':
        if (route.query.edit && route.query.setID) return { name: 'sets', query: { setID: route.query.setID } };
        return route.query.edit || route.query.setID ? { name: 'sets' } : null;
    default:
        return null;
    }
}

// Whether a step between two addresses shows a different page, which starts at
// its top. Elsewhere the query only adjusts the page that is already there.
export function isNewPage(to, from) {
    if (to.name !== from.name) return true;
    return to.name === 'tune' || to.name === 'sets';
}

const RESTORE_LIMIT_MS = 3000;

// `state` is what the app bar shows; pass a reactive object.
export function createNavigation({ router, state, win = window }) {
    let depth = 0;
    let menuClick = false;
    let popping = false;
    let restored = false;
    let scrollRun = 0;

    const stamped = () => {
        const s = win.history.state;
        return s && Number.isInteger(s.ffDepth) ? s : null;
    };
    const stamp = (ffDepth, ffPrev) => {
        win.history.replaceState({ ...win.history.state, ffDepth, ffPrev }, '');
    };
    const show = route => { state.canGoBack = depth > 0 || !!parentOf(route); };

    // Registered before the router's own listener, so that it runs first.
    win.addEventListener('popstate', () => {
        popping = true;
        win.setTimeout(() => {
            popping = false;
            // A page that refused to be left (unsaved changes) had its entry
            // put back by the router, without the stamp.
            if (!stamped()) stamp(depth, state.previous);
        }, 0);
    });

    router.afterEach((to, from) => {
        const known = stamped();
        if (known) {
            // Back, Forward, a reload, or a replaced entry: where it was.
            depth = known.ffDepth;
            state.previous = known.ffPrev || '';
        } else {
            const opened = !popping && !menuClick && from.matched.length > 0;
            depth = opened ? depth + 1 : 0;
            state.previous = opened ? from.fullPath : '';
            stamp(depth, state.previous);
        }
        menuClick = false;
        show(to);
    });

    return {
        // Call as a menu entry is tapped, before the router follows it. The
        // router follows a link synchronously, so a tap that led nowhere
        // (already on that page) is forgotten straight after.
        fromMenu() {
            menuClick = true;
            win.setTimeout(() => { menuClick = false; }, 0);
        },
        // True while the browser is moving through its history.
        isPopping: () => popping,
        back() {
            if (depth > 0) { router.back(); return; }
            const parent = parentOf(router.currentRoute);
            if (parent) router.replace(parent).catch(() => {});
        },
        // To a page further up, such as a set's list: Back when that is the
        // page before, so the same two pages do not pile up in the history.
        async goUpTo(location) {
            if (depth > 0 && router.resolve(location).route.fullPath === state.previous) {
                router.back();
                return;
            }
            await router.push(location).catch(() => {});
        },
        // True when the page now showing was returned to, and is being put
        // back where the user had scrolled it.
        wasReturnedTo: () => restored,
        // For the router's scrollBehavior.
        scrollBehavior(to, from, saved) {
            const run = ++scrollRun;
            restored = !!saved;
            if (!saved) return isNewPage(to, from) ? { x: 0, y: 0 } : false;
            // The page is still loading, and a long list is only built as it
            // is scrolled: go as far down as there is, until it is far enough.
            return new Promise(resolve => {
                const started = Date.now();
                const finish = position => {
                    win.clearInterval(timer);
                    win.removeEventListener('wheel', stop);
                    win.removeEventListener('touchstart', stop);
                    resolve(position);
                };
                const stop = () => finish(false);
                const step = () => {
                    if (run !== scrollRun) { stop(); return; }
                    const reach = win.document.documentElement.scrollHeight - win.innerHeight;
                    if (reach >= saved.y) { finish(saved); return; }
                    win.scrollTo(0, Math.max(0, reach));
                    if (Date.now() - started > RESTORE_LIMIT_MS) stop();
                };
                const timer = win.setInterval(step, 50);
                win.addEventListener('wheel', stop, { passive: true });
                win.addEventListener('touchstart', stop, { passive: true });
                step();
            });
        },
    };
}
