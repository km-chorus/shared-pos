import { createHashRouter, Navigate, useParams } from 'react-router-dom';
import { AppLayout } from '../layouts/AppLayout.js';
import { NotFoundPage } from '../pages/NotFoundPage.js';
import { PlaceholderPage } from '../pages/PlaceholderPage.js';
import { navigationItems } from '../config/navigation.js';
import { edition } from '../edition/edition.js';
import { DashboardPage } from '../pages/Dashboard/DashboardPage.js';
import { ProductDetailsPage } from '../pages/Products/ProductDetailsPage.js';
import { ProductFormPage } from '../pages/Products/ProductFormPage.js';
import { ProductListPage } from '../pages/Products/ProductListPage.js';
import { InventoryProvider } from '../inventory/InventoryStore.js';
import { SettingsProvider } from '../settings/SettingsStore.js';
import { AdjustStockPage } from '../pages/Stock/AdjustStockPage.js';
import { ReceiveStockPage } from '../pages/Stock/ReceiveStockPage.js';
import { StockPage } from '../pages/Stock/StockPage.js';
import { BatchDetailsPage } from '../pages/Batches/BatchDetailsPage.js';
import { BatchesPage } from '../pages/Batches/BatchesPage.js';
import { CartProvider } from '../pages/Pos/CartContext.js';
import { PosPage } from '../pages/Pos/PosPage.js';
import { SaleDetailsPage } from '../pages/Sales/SaleDetailsPage.js';
import { SalesHistoryPage } from '../pages/Sales/SalesHistoryPage.js';
import { ReportPage } from '../pages/Reports/ReportPage.js';
import { ReportsPage } from '../pages/Reports/ReportsPage.js';
import { SettingsPage } from '../pages/Settings/SettingsPage.js';
import { AccountPage, HomeRoute, OwnerOnly } from './RoleRoutes.js';

/** Pages that are built; every other navigation item still shows its placeholder. */
const builtPages = new Set(['/dashboard', '/products', '/stock', '/batches', '/pos', '/sales', '/reports', '/settings']);

/** A fresh form per product, so moving from one edit page to another never keeps the previous values. */
function ProductEditRoute() {
  const { productId } = useParams();
  return <ProductFormPage key={productId} />;
}

export const router = createHashRouter([
  {
    path: '/',
    // Inventory state (products, batches, movements) lives above the routes so it survives moving between the list, details and form pages.
    element: <SettingsProvider><InventoryProvider><CartProvider><AppLayout /></CartProvider></InventoryProvider></SettingsProvider>,
    children: [
      // The owner opens on the dashboard, an attendant on the till. Owner-only pages send attendants to the till.
      { index: true, element: <HomeRoute /> },
      { path: 'dashboard', element: <OwnerOnly><DashboardPage /></OwnerOnly> },
      { path: 'account', element: <AccountPage /> },
      {
        path: 'products',
        children: [
          { index: true, element: <ProductListPage /> },
          { path: 'new', element: <OwnerOnly><ProductFormPage /></OwnerOnly> },
          { path: ':productId', element: <ProductDetailsPage /> },
          { path: ':productId/edit', element: <OwnerOnly><ProductEditRoute /></OwnerOnly> },
        ],
      },
      {
        path: 'stock',
        children: [
          { index: true, element: <StockPage /> },
          { path: 'receive', element: <OwnerOnly><ReceiveStockPage /></OwnerOnly> },
          { path: 'adjust', element: <OwnerOnly><AdjustStockPage /></OwnerOnly> },
        ],
      },
      {
        path: 'batches',
        children: [
          { index: true, element: <OwnerOnly><BatchesPage /></OwnerOnly> },
          { path: ':batchId', element: <OwnerOnly><BatchDetailsPage /></OwnerOnly> },
        ],
      },
      { path: 'pos', element: <PosPage /> },
      {
        path: 'sales',
        children: [
          { index: true, element: <SalesHistoryPage /> },
          { path: ':saleId', element: <SaleDetailsPage /> },
        ],
      },
      {
        path: 'reports',
        children: [
          { index: true, element: <OwnerOnly><ReportsPage /></OwnerOnly> },
          { path: ':reportId', element: <OwnerOnly><ReportPage /></OwnerOnly> },
        ],
      },
      {
        path: 'settings',
        children: [
          { index: true, element: <OwnerOnly><Navigate to="/settings/business" replace /></OwnerOnly> },
          { path: ':sectionId', element: <OwnerOnly><SettingsPage /></OwnerOnly> },
        ],
      },
      ...navigationItems
        .filter(({ path }) => !builtPages.has(path))
        .map(({ path }) => ({ path: path.slice(1), element: <PlaceholderPage path={path} /> })),
      { path: '*', element: <NotFoundPage /> },
    ],
  },
]);
