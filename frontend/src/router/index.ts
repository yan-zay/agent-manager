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
      path: '/projects',
      name: 'projects',
      component: () => import('../views/ProjectsView.vue'),
    },
    {
      path: '/requirements',
      name: 'requirements',
      component: () => import('../views/RequirementsView.vue'),
    },
    {
      path: '/requirements/new',
      name: 'new-requirement',
      component: () => import('../views/NewRequirementView.vue'),
    },
    {
      path: '/dispatcher',
      name: 'dispatcher',
      component: () => import('../views/DispatcherView.vue'),
    },
    {
      path: '/dispatcher/runs',
      name: 'dispatcher-runs',
      component: () => import('../views/DispatcherRunsView.vue'),
    },
    {
      path: '/dispatcher/runs/:runId',
      name: 'dispatcher-run-detail',
      component: () => import('../views/DispatcherRunDetailView.vue'),
      props: true,
    },
    {
      path: '/settings',
      name: 'settings',
      component: () => import('../views/SettingsView.vue'),
    },
    {
      path: '/settings/dispatcher',
      name: 'dispatcher-settings',
      component: () => import('../views/DispatcherSettingsView.vue'),
    },
    {
      path: '/alerts',
      name: 'alerts',
      component: () => import('../views/AlertsView.vue'),
    },
    {
      path: '/preflight',
      name: 'preflight',
      component: () => import('../views/PreflightView.vue'),
    },
    {
      path: '/:pathMatch(.*)*',
      name: 'not-found',
      component: () => import('../views/NotFoundView.vue'),
    },
  ],
});

export default router;
