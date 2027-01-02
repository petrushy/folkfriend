import Vue from 'vue';
import VueRouter from 'vue-router';
import { createNavigation } from '@/js/navigation.mjs';
import Search from '@/views/Search.vue';
import Donate from '@/views/Donate.vue';
import Notes from '@/views/Notes.vue';
import Results from '@/views/Results.vue';
import SessionAnalysis from '@/views/SessionAnalysis.vue';
import Tune from '@/views/Tune.vue';
import Tuner from '@/views/Tuner.vue';
import Settings from '@/views/Settings.vue';
import History from '@/views/History.vue';
import Favourites from '@/views/Favourites.vue';
import Sets from '@/views/Sets.vue';
import Places from '@/views/Places.vue';
import News from '@/views/News.vue';
import Help from '@/views/Help.vue';
import Install from '@/views/Install.vue';

Vue.use(VueRouter);

const routes = [{
    path: '/',
    name: 'search',
    component: Search
}, {
    path: '/notes',
    name: 'notes',
    component: Notes
}, {
    path: '/results',
    name: 'results',
    component: Results
}, {
    path: '/session-analysis',
    name: 'session-analysis',
    component: SessionAnalysis
}, {
    path: '/tune',
    name: 'tune',
    component: Tune,
    props: route => ({
        tuneID: route.query.tuneID || route.params.tuneID || '',
        displayName: route.query.displayName || route.params.displayName || '',
        settingID: route.query.settingID || route.params.settingID || '',
        fromSearch: route.query.fromSearch === '1',
    })
}, {
    path: '/history',
    name: 'history',
    component: History
}, {
    path: '/favourites',
    name: 'favourites',
    component: Favourites
}, {
    path: '/sets',
    name: 'sets',
    component: Sets
}, {
    path: '/places',
    name: 'places',
    component: Places
}, {
    path: '/tuner',
    name: 'tuner',
    component: Tuner
}, {
    path: '/settings',
    name: 'settings',
    component: Settings
}, {
    path: '/news',
    name: 'news',
    component: News
}, {
    path: '/help',
    name: 'help',
    component: Help,
}, {
    path: '/install',
    name: 'install',
    component: Install,
}, {
    path: '/donate',
    name: 'donate',
    component: Donate
}];

// What the app bar's back arrow goes by; see js/navigation.mjs.
export const backState = Vue.observable({ canGoBack: false, previous: '' });

const router = new VueRouter({
    mode: process.env.VUE_APP_IOS === 'true' ? 'hash' : 'history',
    // eslint-disable-next-line no-undef
    base: process.env.BASE_URL,
    routes,
    scrollBehavior: (to, from, saved) => navigation.scrollBehavior(to, from, saved),
});

export const navigation = createNavigation({ router, state: backState });

export default router;
