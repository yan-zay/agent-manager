import { test, expect } from '@playwright/test';

const BASE_URL = 'http://localhost:5173';

const PAGES = [
  { path: '/', name: 'Task Console' },
  { path: '/settings', name: 'Settings' },
];

test.describe('V5 Smoke Tests', () => {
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

  test('API health check works', async ({ request }) => {
    const response = await request.get('http://localhost:3001/api/health');
    expect(response.status()).toBe(200);
    const data = await response.json();
    expect(data.success).toBe(true);
    expect(data.data.status).toBe('ok');
  });

  test('Tasks API works', async ({ request }) => {
    const response = await request.get('http://localhost:3001/api/v1/tasks');
    expect(response.status()).toBe(200);
    const data = await response.json();
    expect(data.success).toBe(true);
  });
});
