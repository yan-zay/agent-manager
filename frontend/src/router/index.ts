import { createRouter, createWebHistory } from 'vue-router';

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', redirect: '/issues' },
    { path: '/issues', name: 'issues', component: () => import('../views/IssuesView.vue') },
    { path: '/issues/:id', name: 'issue-detail', component: () => import('../views/IssueDetailView.vue') },
  ],
});

export default router;
