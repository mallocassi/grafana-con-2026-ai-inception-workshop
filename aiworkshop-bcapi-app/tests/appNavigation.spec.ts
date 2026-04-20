import { test, expect } from './fixtures';
import { ROUTES } from '../src/constants';

test.describe('navigating app', () => {
  test('station list page should render successfully', async ({ gotoPage, page }) => {
    await gotoPage(`/${ROUTES.Stations}`);
    await expect(page.getByRole('combobox', { name: 'Bicing Data Source' })).toBeVisible();
  });

  test('station list should display stations', async ({ gotoPage, page }) => {
    await gotoPage(`/${ROUTES.Stations}`);
    await expect(page.getByRole('list', { name: 'Bicing stations' })).toBeVisible({ timeout: 10000 });
    const items = page.getByRole('listitem');
    await expect(items.first()).toBeVisible();
  });

  test('station list should have search input', async ({ gotoPage, page }) => {
    await gotoPage(`/${ROUTES.Stations}`);
    await expect(page.getByPlaceholder('Search by station name or address...')).toBeVisible({ timeout: 10000 });
  });

  test('map page should render successfully', async ({ gotoPage, page }) => {
    await gotoPage(`/${ROUTES.Map}`);
    await expect(page.getByRole('combobox', { name: 'Bicing Data Source' })).toBeVisible();
  });

  test('map page should show statistics', async ({ gotoPage, page }) => {
    await gotoPage(`/${ROUTES.Map}`);
    await expect(page.getByText('Fleet Statistics')).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('Infrastructure')).toBeVisible();
    await expect(page.getByText('Station Network')).toBeVisible();
  });
});
