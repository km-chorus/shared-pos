-- SQLite baseline (2026-11-28): every table, index and integrity rule. Replaces the MySQL migrations, which are
-- kept in ../../mysql-legacy/migrations for the MySQL-to-SQLite migration tool.
-- CreateTable
CREATE TABLE "users" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "username" TEXT NOT NULL,
    "displayName" TEXT COLLATE NOCASE NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'OWNER',
    "ownerSlot" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "failedLoginCount" INTEGER NOT NULL DEFAULT 0,
    "lockedUntil" DATETIME,
    "lastLoginAt" DATETIME,
    "passwordChangedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "sessions" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" DATETIME NOT NULL,
    "revokedAt" DATETIME,
    "revokeReason" TEXT,
    CONSTRAINT "sessions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "business_settings" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT DEFAULT 1,
    "edition" TEXT NOT NULL,
    "businessName" TEXT NOT NULL,
    "address" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "gpsAddress" TEXT,
    "logoDataUrl" TEXT,
    "currencyCode" TEXT NOT NULL DEFAULT 'GHS',
    "timeZone" TEXT NOT NULL DEFAULT 'Africa/Accra',
    "preferences" JSONB NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "business_settings_single_row_chk" CHECK ("id" = 1)
);

-- CreateTable
CREATE TABLE "products" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT COLLATE NOCASE NOT NULL,
    "sku" TEXT NOT NULL,
    "barcode" TEXT,
    "brand" TEXT COLLATE NOCASE,
    "manufacturer" TEXT COLLATE NOCASE,
    "description" TEXT,
    "costPrice" DECIMAL NOT NULL,
    "sellingPrice" DECIMAL NOT NULL,
    "wholesalePrice" DECIMAL,
    "minimumSellingPrice" DECIMAL,
    "taxSetting" TEXT NOT NULL DEFAULT 'not-configured',
    "unit" TEXT NOT NULL,
    "reorderLevel" INTEGER NOT NULL,
    "minimumStockLevel" INTEGER NOT NULL DEFAULT 0,
    "trackBatches" BOOLEAN NOT NULL DEFAULT true,
    "trackExpiry" BOOLEAN NOT NULL DEFAULT true,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "packagingAmount" DECIMAL,
    "packagingUnit" TEXT,
    "imageFileName" TEXT,
    "imageThumbFileName" TEXT,
    "imageSha256" TEXT,
    "imageMimeType" TEXT,
    "imageWidth" INTEGER,
    "imageHeight" INTEGER,
    "imageBytes" INTEGER,
    "imageUpdatedAt" DATETIME,
    "genericName" TEXT COLLATE NOCASE,
    "dosageForm" TEXT,
    "dosageStrength" TEXT,
    "packSize" TEXT,
    "unitsPerPack" INTEGER,
    "prescriptionClass" TEXT,
    "productType" TEXT,
    "activeIngredient" TEXT,
    "concentration" TEXT,
    "formulation" TEXT,
    "nutrientGrade" TEXT,
    "application" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "products_cost_price_chk" CHECK ("costPrice" >= 0),
    CONSTRAINT "products_selling_price_chk" CHECK ("sellingPrice" > 0),
    CONSTRAINT "products_wholesale_price_chk" CHECK ("wholesalePrice" IS NULL OR "wholesalePrice" >= 0),
    CONSTRAINT "products_minimum_price_chk" CHECK ("minimumSellingPrice" IS NULL OR "minimumSellingPrice" >= 0),
    CONSTRAINT "products_levels_chk" CHECK ("reorderLevel" >= 0 AND "minimumStockLevel" >= 0),
    CONSTRAINT "products_packaging_chk" CHECK ("packagingAmount" IS NULL OR "packagingAmount" > 0),
    CONSTRAINT "products_units_per_pack_chk" CHECK ("unitsPerPack" IS NULL OR "unitsPerPack" > 0),
    CONSTRAINT "products_expiry_needs_batches_chk" CHECK ("trackExpiry" = 0 OR "trackBatches" = 1)
);

-- CreateTable
CREATE TABLE "product_batches" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "productId" TEXT NOT NULL,
    "batchNumber" TEXT COLLATE NOCASE,
    "initialQuantity" INTEGER NOT NULL DEFAULT 0,
    "quantityReceived" INTEGER NOT NULL,
    "quantityRemaining" INTEGER NOT NULL,
    "manufactureDate" DATETIME,
    "expiryDate" DATETIME,
    "unitCost" DECIMAL NOT NULL,
    "sellingPrice" DECIMAL,
    "supplierName" TEXT COLLATE NOCASE,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "receivedAt" DATETIME NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "product_batches_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "product_batches_remaining_chk" CHECK ("quantityRemaining" >= 0),
    CONSTRAINT "product_batches_received_chk" CHECK ("quantityReceived" >= 0),
    CONSTRAINT "product_batches_cost_chk" CHECK ("unitCost" >= 0),
    CONSTRAINT "product_batches_dates_chk" CHECK ("manufactureDate" IS NULL OR "expiryDate" IS NULL OR "expiryDate" > "manufactureDate"),
    CONSTRAINT "product_batches_initial_chk" CHECK ("initialQuantity" >= 0 AND "initialQuantity" <= "quantityReceived"),
    CONSTRAINT "product_batches_selling_price_chk" CHECK ("sellingPrice" IS NULL OR "sellingPrice" > 0)
);

-- CreateTable
CREATE TABLE "sales" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "receiptNumber" TEXT NOT NULL,
    "clientRequestId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'COMPLETED',
    "soldAt" DATETIME NOT NULL,
    "subtotal" DECIMAL NOT NULL,
    "discountTotal" DECIMAL NOT NULL DEFAULT 0,
    "totalAmount" DECIMAL NOT NULL,
    "amountReceived" DECIMAL NOT NULL,
    "changeGiven" DECIMAL NOT NULL DEFAULT 0,
    "cashierId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "sales_cashierId_fkey" FOREIGN KEY ("cashierId") REFERENCES "users" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "sales_amounts_chk" CHECK ("subtotal" >= 0 AND "discountTotal" >= 0 AND "totalAmount" >= 0 AND "amountReceived" >= 0 AND "changeGiven" >= 0),
    CONSTRAINT "sales_total_chk" CHECK (ROUND("totalAmount" * 100) = ROUND("subtotal" * 100) - ROUND("discountTotal" * 100))
);

-- CreateTable
CREATE TABLE "sale_items" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "saleId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "productName" TEXT COLLATE NOCASE NOT NULL,
    "sku" TEXT NOT NULL,
    "packaging" TEXT,
    "quantity" INTEGER NOT NULL,
    "unitPrice" DECIMAL NOT NULL,
    "unitCost" DECIMAL NOT NULL,
    "lineTotal" DECIMAL NOT NULL,
    CONSTRAINT "sale_items_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "sales" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "sale_items_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "sale_items_quantity_chk" CHECK ("quantity" > 0),
    CONSTRAINT "sale_items_amounts_chk" CHECK ("unitPrice" >= 0 AND "unitCost" >= 0 AND "lineTotal" >= 0)
);

-- CreateTable
CREATE TABLE "sale_item_allocations" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "saleItemId" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "batchNumber" TEXT,
    "expiryDate" DATETIME,
    "quantity" INTEGER NOT NULL,
    "unitCost" DECIMAL NOT NULL,
    CONSTRAINT "sale_item_allocations_saleItemId_fkey" FOREIGN KEY ("saleItemId") REFERENCES "sale_items" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "sale_item_allocations_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "product_batches" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "sale_item_allocations_quantity_chk" CHECK ("quantity" > 0),
    CONSTRAINT "sale_item_allocations_cost_chk" CHECK ("unitCost" >= 0)
);

-- CreateTable
CREATE TABLE "payments" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "saleId" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "amount" DECIMAL NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'CONFIRMED',
    "reference" TEXT COLLATE NOCASE,
    "paidAt" DATETIME NOT NULL,
    "confirmedById" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "payments_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "sales" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "payments_confirmedById_fkey" FOREIGN KEY ("confirmedById") REFERENCES "users" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "payments_amount_chk" CHECK ("amount" > 0)
);

-- CreateTable
CREATE TABLE "inventory_movements" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "productId" TEXT NOT NULL,
    "batchId" TEXT,
    "type" TEXT NOT NULL,
    "adjustmentType" TEXT,
    "quantityIn" INTEGER NOT NULL DEFAULT 0,
    "quantityOut" INTEGER NOT NULL DEFAULT 0,
    "previousStock" INTEGER NOT NULL,
    "newStock" INTEGER NOT NULL,
    "reference" TEXT NOT NULL,
    "saleId" TEXT,
    "supplierName" TEXT,
    "invoiceReference" TEXT,
    "unitCost" DECIMAL,
    "reason" TEXT,
    "actorId" TEXT,
    "occurredAt" DATETIME NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "inventory_movements_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "inventory_movements_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "product_batches" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "inventory_movements_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "sales" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "inventory_movements_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "inventory_movements_direction_chk" CHECK ("quantityIn" >= 0 AND "quantityOut" >= 0 AND ("quantityIn" > 0) <> ("quantityOut" > 0)),
    CONSTRAINT "inventory_movements_balance_chk" CHECK ("previousStock" >= 0 AND "newStock" >= 0 AND "newStock" = "previousStock" + "quantityIn" - "quantityOut"),
    CONSTRAINT "inventory_movements_type_direction_chk" CHECK (("type" IN ('STOCK_RECEIVED', 'STOCK_ADJUSTMENT_INCREASE') AND "quantityIn" > 0) OR ("type" IN ('STOCK_ADJUSTMENT_DECREASE', 'SALE') AND "quantityOut" > 0) OR "type" = 'REVERSAL'),
    CONSTRAINT "inventory_movements_adjustment_reason_chk" CHECK ("type" NOT IN ('STOCK_ADJUSTMENT_INCREASE', 'STOCK_ADJUSTMENT_DECREASE') OR ("adjustmentType" IS NOT NULL AND "reason" IS NOT NULL AND LENGTH(TRIM("reason")) > 0)),
    CONSTRAINT "inventory_movements_unit_cost_chk" CHECK ("unitCost" IS NULL OR "unitCost" >= 0)
);

-- CreateTable
CREATE TABLE "document_counters" (
    "name" TEXT NOT NULL PRIMARY KEY,
    "value" INTEGER NOT NULL,
    CONSTRAINT "document_counters_value_chk" CHECK ("value" >= 1)
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "occurredAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorId" TEXT,
    "action" TEXT NOT NULL,
    "entityType" TEXT,
    "entityId" TEXT,
    "outcome" TEXT NOT NULL,
    "details" JSONB,
    "requestId" TEXT,
    CONSTRAINT "audit_logs_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "installation" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT DEFAULT 1,
    "databaseId" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deviceSince" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "installation_single_row_chk" CHECK ("id" = 1)
);

-- CreateIndex
CREATE UNIQUE INDEX "users_username_key" ON "users"("username");

-- CreateIndex
CREATE UNIQUE INDEX "users_ownerSlot_key" ON "users"("ownerSlot");

-- CreateIndex
CREATE UNIQUE INDEX "sessions_tokenHash_key" ON "sessions"("tokenHash");

-- CreateIndex
CREATE INDEX "sessions_userId_revokedAt_idx" ON "sessions"("userId", "revokedAt");

-- CreateIndex
CREATE UNIQUE INDEX "products_sku_key" ON "products"("sku");

-- CreateIndex
CREATE UNIQUE INDEX "products_barcode_key" ON "products"("barcode");

-- CreateIndex
CREATE INDEX "products_name_idx" ON "products"("name");

-- CreateIndex
CREATE INDEX "products_status_idx" ON "products"("status");

-- CreateIndex
CREATE INDEX "products_status_name_idx" ON "products"("status", "name");

-- CreateIndex
CREATE INDEX "products_productType_name_idx" ON "products"("productType", "name");

-- CreateIndex
CREATE INDEX "products_prescriptionClass_name_idx" ON "products"("prescriptionClass", "name");

-- CreateIndex
CREATE INDEX "products_createdAt_idx" ON "products"("createdAt");

-- CreateIndex
CREATE INDEX "product_batches_productId_expiryDate_idx" ON "product_batches"("productId", "expiryDate");

-- CreateIndex
CREATE INDEX "product_batches_expiryDate_idx" ON "product_batches"("expiryDate");

-- CreateIndex
CREATE INDEX "product_batches_status_expiryDate_idx" ON "product_batches"("status", "expiryDate");

-- CreateIndex
CREATE INDEX "product_batches_receivedAt_idx" ON "product_batches"("receivedAt");

-- CreateIndex
CREATE UNIQUE INDEX "product_batches_productId_batchNumber_key" ON "product_batches"("productId", "batchNumber");

-- CreateIndex
CREATE UNIQUE INDEX "sales_receiptNumber_key" ON "sales"("receiptNumber");

-- CreateIndex
CREATE UNIQUE INDEX "sales_clientRequestId_key" ON "sales"("clientRequestId");

-- CreateIndex
CREATE INDEX "sales_soldAt_idx" ON "sales"("soldAt");

-- CreateIndex
CREATE INDEX "sales_status_soldAt_idx" ON "sales"("status", "soldAt");

-- CreateIndex
CREATE INDEX "sale_items_saleId_idx" ON "sale_items"("saleId");

-- CreateIndex
CREATE INDEX "sale_items_productId_idx" ON "sale_items"("productId");

-- CreateIndex
CREATE UNIQUE INDEX "sale_item_allocations_saleItemId_batchId_key" ON "sale_item_allocations"("saleItemId", "batchId");

-- CreateIndex
CREATE INDEX "payments_paidAt_idx" ON "payments"("paidAt");

-- CreateIndex
CREATE UNIQUE INDEX "payments_saleId_method_key" ON "payments"("saleId", "method");

-- CreateIndex
CREATE UNIQUE INDEX "payments_method_reference_key" ON "payments"("method", "reference");

-- CreateIndex
CREATE INDEX "inventory_movements_productId_occurredAt_idx" ON "inventory_movements"("productId", "occurredAt");

-- CreateIndex
CREATE INDEX "inventory_movements_occurredAt_idx" ON "inventory_movements"("occurredAt");

-- CreateIndex
CREATE INDEX "inventory_movements_reference_idx" ON "inventory_movements"("reference");

-- CreateIndex
CREATE INDEX "inventory_movements_type_occurredAt_idx" ON "inventory_movements"("type", "occurredAt");

-- CreateIndex
CREATE INDEX "audit_logs_occurredAt_idx" ON "audit_logs"("occurredAt");

-- CreateIndex
CREATE INDEX "audit_logs_action_occurredAt_idx" ON "audit_logs"("action", "occurredAt");

-- CreateIndex
CREATE INDEX "audit_logs_entityType_entityId_idx" ON "audit_logs"("entityType", "entityId");

