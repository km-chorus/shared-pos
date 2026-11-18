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
      { index: true, element: <Navigate to="/dashboard" replace /> },
      { path: 'dashboard', element: <DashboardPage /> },
      {
        path: 'products',
        children: [
          { index: true, element: <ProductListPage /> },
          { path: 'new', element: <ProductFormPage /> },
          { path: ':productId', element: <ProductDetailsPage /> },
          { path: ':productId/edit', element: <ProductEditRoute /> },
        ],
      },
      {
        path: 'stock',
        children: [
          { index: true, element: <StockPage /> },
          { path: 'receive', element: <ReceiveStockPage /> },
          { path: 'adjust', element: <AdjustStockPage /> },
        ],
      },
      {
        path: 'batches',
        children: [
          { index: true, element: <BatchesPage /> },
          { path: ':batchId', element: <BatchDetailsPage /> },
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
          { index: true, element: <ReportsPage /> },
          { path: ':reportId', element: <ReportPage /> },
        ],
      },
      {
        path: 'settings',
        children: [
          { index: true, element: <Navigate to="/settings/business" replace /> },
          { path: ':sectionId', element: <SettingsPage /> },
        ],
      },
      ...navigationItems
        .filter(({ path }) => !builtPages.has(path))
        .map(({ path }) => ({ path: path.slice(1), element: <PlaceholderPage path={path} /> })),
      { path: '*', element: <NotFoundPage /> },
    ],
  },
]);
