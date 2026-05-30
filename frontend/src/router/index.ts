import { createRouter, createWebHistory } from 'vue-router';

const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: '/',
      name: 'dashboard',
      component: () => import('../views/DashboardView.vue'),
    },
    {
      path: '/issues',
      name: 'issues',
      component: () => import('../views/IssuesView.vue'),
    },
    {
      path: '/issues/:id',
      name: 'issue-detail',
      component: () => import('../views/IssueDetailView.vue'),
      props: true,
    },
    {
      path: '/workers',
      name: 'workers',
      component: () => import('../views/WorkerPoolView.vue'),
    },
    {
      path: '/logs',
      name: 'logs',
      component: () => import('../views/LogViewerView.vue'),
    },
    {
      path: '/settings',
      name: 'settings',
      component: () => import('../views/SettingsView.vue'),
    },
    {
      path: '/requirements/new',
      name: 'new-requirement',
      component: () => import('../views/NewRequirementView.vue'),
    },
  ],
});

export default router;
