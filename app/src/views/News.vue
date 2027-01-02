<template>
    <v-container class="viewContainerWrapper news">
        <h1 class="my-2">News</h1>
        <article v-for="post in posts" :key="post.id" class="newsPost">
            <div class="newsDate">
                <time :datetime="post.date">{{ post.date }}</time>
                <v-chip v-if="newIds.includes(post.id)" x-small color="primary" class="ml-2 newsNew">New</v-chip>
            </div>
            <h2 class="newsTitle">{{ post.title }}</h2>
            <p v-if="post.intro" class="newsIntro">{{ post.intro }}</p>
            <ul v-if="post.items.length" class="newsItems">
                <li v-for="item in post.items" :key="item.name">
                    <router-link v-if="item.to" :to="item.to" class="newsName">{{ item.name }}</router-link>
                    <span v-else class="newsName">{{ item.name }}</span>.
                    {{ item.text }}
                </li>
            </ul>
        </article>
    </v-container>
</template>

<script>
import eventBus from '@/eventBus.js';
import { NEWS } from '@/js/news.mjs';
import { markNewsSeen, newsState } from '@/services/news.js';

export default {
    name: 'NewsView',
    data: () => ({
        posts: NEWS,
        // As it was on opening: the page itself marks them seen.
        newIds: newsState.unseen.map(p => p.id),
    }),
    created() {
        eventBus.$emit('parentViewActivated');
        markNewsSeen();
    },
};
</script>

<style scoped>
.news {
    max-width: min(680px, 90vw);
}

.newsPost {
    padding: 16px 0 20px;
    border-top: 1px solid var(--ff-border);
}

.newsDate {
    display: flex;
    align-items: center;
    color: var(--ff-text-muted);
    font-size: 0.875rem;
}

.newsTitle {
    margin: 2px 0 8px;
    font-size: 1.25rem;
    font-weight: 500;
    line-height: 1.3;
}

.newsIntro {
    margin-bottom: 8px;
}

.newsItems li {
    margin-bottom: 6px;
}

.newsName {
    font-weight: bold;
}
</style>
