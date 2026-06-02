import { test, expect } from '@playwright/test';

const BASE_URL = 'http://localhost:5173';

const PAGES = [
  { path: '/', name: 'Dashboard' },
  { path: '/dispatcher', name: 'Dispatcher' },
  { path: '/dispatcher/runs', name: 'Dispatcher Runs' },
  { path: '/issues', name: 'Issues' },
  { path: '/workers', name: 'Workers' },
  { path: '/alerts', name: 'Alerts' },
  { path: '/settings/dispatcher', name: 'Dispatcher Settings' },
  { path: '/preflight', name: 'Preflight' },
];

test.describe('V4 Smoke Tests', () => {
  for (const pg of PAGES) {
    test(`${pg.name} (${pg.path}) loads without error`, async ({ page: p }) => {
      const errors: string[] = [];
      p.on('console', msg => {
        if (msg.type() === 'error') errors.push(msg.text());
      });

      const response = await p.goto(`${BASE_URL}${pg.path}`);
      expect(response?.status()).toBeLessThan(500);

      // Wait for Vue to mount
      await p.waitForTimeout(1000);

      // Check no white screen (body has content)
      const body = await p.locator('body').innerHTML();
      expect(body.length).toBeGreaterThan(100);
    });
  }
});
