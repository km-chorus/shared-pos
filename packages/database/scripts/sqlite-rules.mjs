// The SQLite integrity rules Prisma cannot express, kept in one place: the baseline generator writes them into the
// migration SQL, and the API test "database rules survive every migration" checks that a database built from all
// migrations still has every one. A migration that rebuilds a table (Prisma does for many changes) must repeat them.

// CHECK constraints, per table, exactly as written into CREATE TABLE.
export const CHECKS = {
  business_settings: ['CONSTRAINT "business_settings_single_row_chk" CHECK ("id" = 1)'],
  products: [
    'CONSTRAINT "products_cost_price_chk" CHECK ("costPrice" >= 0)',
    'CONSTRAINT "products_selling_price_chk" CHECK ("sellingPrice" > 0)',
    'CONSTRAINT "products_wholesale_price_chk" CHECK ("wholesalePrice" IS NULL OR "wholesalePrice" >= 0)',
    'CONSTRAINT "products_minimum_price_chk" CHECK ("minimumSellingPrice" IS NULL OR "minimumSellingPrice" >= 0)',
    'CONSTRAINT "products_levels_chk" CHECK ("reorderLevel" >= 0 AND "minimumStockLevel" >= 0)',
    'CONSTRAINT "products_packaging_chk" CHECK ("packagingAmount" IS NULL OR "packagingAmount" > 0)',
    'CONSTRAINT "products_units_per_pack_chk" CHECK ("unitsPerPack" IS NULL OR "unitsPerPack" > 0)',
    'CONSTRAINT "products_expiry_needs_batches_chk" CHECK ("trackExpiry" = 0 OR "trackBatches" = 1)',
  ],
  product_batches: [
    'CONSTRAINT "product_batches_remaining_chk" CHECK ("quantityRemaining" >= 0)',
    'CONSTRAINT "product_batches_received_chk" CHECK ("quantityReceived" >= 0)',
    'CONSTRAINT "product_batches_cost_chk" CHECK ("unitCost" >= 0)',
    'CONSTRAINT "product_batches_dates_chk" CHECK ("manufactureDate" IS NULL OR "expiryDate" IS NULL OR "expiryDate" > "manufactureDate")',
    'CONSTRAINT "product_batches_initial_chk" CHECK ("initialQuantity" >= 0 AND "initialQuantity" <= "quantityReceived")',
    'CONSTRAINT "product_batches_selling_price_chk" CHECK ("sellingPrice" IS NULL OR "sellingPrice" > 0)',
  ],
  sales: [
    'CONSTRAINT "sales_amounts_chk" CHECK ("subtotal" >= 0 AND "discountTotal" >= 0 AND "totalAmount" >= 0 AND "amountReceived" >= 0 AND "changeGiven" >= 0)',
    // Compared in pesewas: Decimal values are stored as numbers, so exact equality of fractions is not assumed.
    'CONSTRAINT "sales_total_chk" CHECK (ROUND("totalAmount" * 100) = ROUND("subtotal" * 100) - ROUND("discountTotal" * 100))',
  ],
  sale_items: [
    'CONSTRAINT "sale_items_quantity_chk" CHECK ("quantity" > 0)',
    'CONSTRAINT "sale_items_amounts_chk" CHECK ("unitPrice" >= 0 AND "unitCost" >= 0 AND "lineTotal" >= 0)',
  ],
  sale_item_allocations: [
    'CONSTRAINT "sale_item_allocations_quantity_chk" CHECK ("quantity" > 0)',
    'CONSTRAINT "sale_item_allocations_cost_chk" CHECK ("unitCost" >= 0)',
  ],
  payments: ['CONSTRAINT "payments_amount_chk" CHECK ("amount" > 0)'],
  inventory_movements: [
    'CONSTRAINT "inventory_movements_direction_chk" CHECK ("quantityIn" >= 0 AND "quantityOut" >= 0 AND ("quantityIn" > 0) <> ("quantityOut" > 0))',
    'CONSTRAINT "inventory_movements_balance_chk" CHECK ("previousStock" >= 0 AND "newStock" >= 0 AND "newStock" = "previousStock" + "quantityIn" - "quantityOut")',
    `CONSTRAINT "inventory_movements_type_direction_chk" CHECK (("type" IN ('STOCK_RECEIVED', 'STOCK_ADJUSTMENT_INCREASE') AND "quantityIn" > 0) OR ("type" IN ('STOCK_ADJUSTMENT_DECREASE', 'SALE') AND "quantityOut" > 0) OR "type" = 'REVERSAL')`,
    `CONSTRAINT "inventory_movements_adjustment_reason_chk" CHECK ("type" NOT IN ('STOCK_ADJUSTMENT_INCREASE', 'STOCK_ADJUSTMENT_DECREASE') OR ("adjustmentType" IS NOT NULL AND "reason" IS NOT NULL AND LENGTH(TRIM("reason")) > 0))`,
    'CONSTRAINT "inventory_movements_unit_cost_chk" CHECK ("unitCost" IS NULL OR "unitCost" >= 0)',
  ],
  document_counters: ['CONSTRAINT "document_counters_value_chk" CHECK ("value" >= 1)'],
  installation: ['CONSTRAINT "installation_single_row_chk" CHECK ("id" = 1)'],
};

// Text MySQL compared without regard to case (utf8mb4_0900_ai_ci): the same rule here, so a batch number or a Mobile
// Money transaction ID typed in another case is still the same one, and names sort as people expect (a before B).
// Accents are not ignored (SQLite has no such collation); SKUs and usernames are already normalised by the API.
export const NOCASE = {
  users: ['displayName'],
  products: ['name', 'brand', 'manufacturer', 'genericName'],
  product_batches: ['batchNumber', 'supplierName'],
  sale_items: ['productName'],
  payments: ['reference'],
};
