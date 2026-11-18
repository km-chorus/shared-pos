-- CreateTable
CREATE TABLE `users` (
    `id` CHAR(36) NOT NULL,
    `username` VARCHAR(64) NOT NULL,
    `displayName` VARCHAR(120) NOT NULL,
    `passwordHash` VARCHAR(255) NOT NULL,
    `role` ENUM('OWNER') NOT NULL DEFAULT 'OWNER',
    `ownerSlot` VARCHAR(16) NULL,
    `status` ENUM('ACTIVE', 'DISABLED') NOT NULL DEFAULT 'ACTIVE',
    `failedLoginCount` INTEGER NOT NULL DEFAULT 0,
    `lockedUntil` DATETIME(3) NULL,
    `lastLoginAt` DATETIME(3) NULL,
    `passwordChangedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `users_username_key`(`username`),
    UNIQUE INDEX `users_ownerSlot_key`(`ownerSlot`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `sessions` (
    `id` CHAR(36) NOT NULL,
    `userId` CHAR(36) NOT NULL,
    `tokenHash` CHAR(64) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `lastSeenAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `expiresAt` DATETIME(3) NOT NULL,
    `revokedAt` DATETIME(3) NULL,
    `revokeReason` VARCHAR(40) NULL,

    UNIQUE INDEX `sessions_tokenHash_key`(`tokenHash`),
    INDEX `sessions_userId_revokedAt_idx`(`userId`, `revokedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `business_settings` (
    `id` INTEGER NOT NULL DEFAULT 1,
    `edition` ENUM('DRUG_STORE', 'AGRO_CHEMICALS') NOT NULL,
    `businessName` VARCHAR(80) NOT NULL,
    `address` VARCHAR(160) NULL,
    `phone` VARCHAR(20) NULL,
    `email` VARCHAR(120) NULL,
    `gpsAddress` VARCHAR(12) NULL,
    `logoDataUrl` MEDIUMTEXT NULL,
    `currencyCode` CHAR(3) NOT NULL DEFAULT 'GHS',
    `timeZone` VARCHAR(40) NOT NULL DEFAULT 'Africa/Accra',
    `preferences` JSON NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `products` (
    `id` CHAR(36) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `sku` VARCHAR(24) NOT NULL,
    `barcode` VARCHAR(14) NULL,
    `brand` VARCHAR(80) NULL,
    `manufacturer` VARCHAR(120) NULL,
    `description` VARCHAR(500) NULL,
    `costPrice` DECIMAL(12, 2) NOT NULL,
    `sellingPrice` DECIMAL(12, 2) NOT NULL,
    `wholesalePrice` DECIMAL(12, 2) NULL,
    `minimumSellingPrice` DECIMAL(12, 2) NULL,
    `taxSetting` VARCHAR(20) NOT NULL DEFAULT 'not-configured',
    `unit` VARCHAR(16) NOT NULL,
    `reorderLevel` INTEGER NOT NULL,
    `minimumStockLevel` INTEGER NOT NULL DEFAULT 0,
    `trackBatches` BOOLEAN NOT NULL DEFAULT true,
    `trackExpiry` BOOLEAN NOT NULL DEFAULT true,
    `status` ENUM('ACTIVE', 'INACTIVE') NOT NULL DEFAULT 'ACTIVE',
    `packagingAmount` DECIMAL(10, 3) NULL,
    `packagingUnit` VARCHAR(4) NULL,
    `genericName` VARCHAR(120) NULL,
    `dosageForm` VARCHAR(20) NULL,
    `dosageStrength` VARCHAR(40) NULL,
    `packSize` VARCHAR(60) NULL,
    `unitsPerPack` INTEGER NULL,
    `prescriptionClass` VARCHAR(20) NULL,
    `productType` VARCHAR(20) NULL,
    `activeIngredient` VARCHAR(80) NULL,
    `concentration` VARCHAR(40) NULL,
    `formulation` VARCHAR(20) NULL,
    `nutrientGrade` VARCHAR(40) NULL,
    `application` VARCHAR(120) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `products_sku_key`(`sku`),
    UNIQUE INDEX `products_barcode_key`(`barcode`),
    INDEX `products_name_idx`(`name`),
    INDEX `products_status_idx`(`status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `product_batches` (
    `id` CHAR(36) NOT NULL,
    `productId` CHAR(36) NOT NULL,
    `batchNumber` VARCHAR(30) NULL,
    `quantityReceived` INTEGER NOT NULL,
    `quantityRemaining` INTEGER NOT NULL,
    `manufactureDate` DATE NULL,
    `expiryDate` DATE NULL,
    `unitCost` DECIMAL(12, 2) NOT NULL,
    `receivedAt` DATETIME(3) NOT NULL,
    `version` INTEGER NOT NULL DEFAULT 0,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `product_batches_productId_expiryDate_idx`(`productId`, `expiryDate`),
    INDEX `product_batches_expiryDate_idx`(`expiryDate`),
    UNIQUE INDEX `product_batches_productId_batchNumber_key`(`productId`, `batchNumber`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `sales` (
    `id` CHAR(36) NOT NULL,
    `receiptNumber` VARCHAR(20) NOT NULL,
    `clientRequestId` CHAR(36) NOT NULL,
    `status` ENUM('COMPLETED', 'PENDING', 'CANCELLED', 'REFUNDED') NOT NULL DEFAULT 'COMPLETED',
    `soldAt` DATETIME(3) NOT NULL,
    `subtotal` DECIMAL(12, 2) NOT NULL,
    `discountTotal` DECIMAL(12, 2) NOT NULL DEFAULT 0,
    `totalAmount` DECIMAL(12, 2) NOT NULL,
    `amountReceived` DECIMAL(12, 2) NOT NULL,
    `changeGiven` DECIMAL(12, 2) NOT NULL DEFAULT 0,
    `cashierId` CHAR(36) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `sales_receiptNumber_key`(`receiptNumber`),
    UNIQUE INDEX `sales_clientRequestId_key`(`clientRequestId`),
    INDEX `sales_soldAt_idx`(`soldAt`),
    INDEX `sales_status_soldAt_idx`(`status`, `soldAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `sale_items` (
    `id` CHAR(36) NOT NULL,
    `saleId` CHAR(36) NOT NULL,
    `productId` CHAR(36) NOT NULL,
    `productName` VARCHAR(120) NOT NULL,
    `sku` VARCHAR(24) NOT NULL,
    `packaging` VARCHAR(20) NULL,
    `quantity` INTEGER NOT NULL,
    `unitPrice` DECIMAL(12, 2) NOT NULL,
    `unitCost` DECIMAL(12, 2) NOT NULL,
    `lineTotal` DECIMAL(12, 2) NOT NULL,

    INDEX `sale_items_saleId_idx`(`saleId`),
    INDEX `sale_items_productId_idx`(`productId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `sale_item_allocations` (
    `id` CHAR(36) NOT NULL,
    `saleItemId` CHAR(36) NOT NULL,
    `batchId` CHAR(36) NOT NULL,
    `batchNumber` VARCHAR(30) NULL,
    `expiryDate` DATE NULL,
    `quantity` INTEGER NOT NULL,
    `unitCost` DECIMAL(12, 2) NOT NULL,

    INDEX `sale_item_allocations_batchId_idx`(`batchId`),
    UNIQUE INDEX `sale_item_allocations_saleItemId_batchId_key`(`saleItemId`, `batchId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `payments` (
    `id` CHAR(36) NOT NULL,
    `saleId` CHAR(36) NOT NULL,
    `method` ENUM('CASH', 'MOMO') NOT NULL,
    `amount` DECIMAL(12, 2) NOT NULL,
    `status` ENUM('CONFIRMED', 'REVERSED') NOT NULL DEFAULT 'CONFIRMED',
    `reference` VARCHAR(64) NULL,
    `paidAt` DATETIME(3) NOT NULL,
    `confirmedById` CHAR(36) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `payments_paidAt_idx`(`paidAt`),
    UNIQUE INDEX `payments_saleId_method_key`(`saleId`, `method`),
    UNIQUE INDEX `payments_method_reference_key`(`method`, `reference`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `inventory_movements` (
    `id` CHAR(36) NOT NULL,
    `productId` CHAR(36) NOT NULL,
    `batchId` CHAR(36) NULL,
    `type` ENUM('RECEIVED', 'ADJUSTMENT', 'DAMAGED', 'EXPIRED', 'RETURNED', 'OTHER', 'SOLD', 'REVERSAL') NOT NULL,
    `adjustmentType` ENUM('DAMAGED', 'EXPIRED', 'LOST', 'CORRECTION', 'RETURNED', 'OTHER') NULL,
    `quantityIn` INTEGER NOT NULL DEFAULT 0,
    `quantityOut` INTEGER NOT NULL DEFAULT 0,
    `previousStock` INTEGER NOT NULL,
    `newStock` INTEGER NOT NULL,
    `reference` VARCHAR(32) NOT NULL,
    `saleId` CHAR(36) NULL,
    `supplierName` VARCHAR(120) NULL,
    `invoiceReference` VARCHAR(60) NULL,
    `reason` VARCHAR(300) NULL,
    `actorId` CHAR(36) NULL,
    `occurredAt` DATETIME(3) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `inventory_movements_productId_occurredAt_idx`(`productId`, `occurredAt`),
    INDEX `inventory_movements_occurredAt_idx`(`occurredAt`),
    INDEX `inventory_movements_reference_idx`(`reference`),
    INDEX `inventory_movements_type_occurredAt_idx`(`type`, `occurredAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `audit_logs` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `occurredAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `actorId` CHAR(36) NULL,
    `action` VARCHAR(64) NOT NULL,
    `entityType` VARCHAR(40) NULL,
    `entityId` VARCHAR(64) NULL,
    `outcome` ENUM('SUCCESS', 'FAILURE') NOT NULL,
    `details` JSON NULL,
    `requestId` VARCHAR(36) NULL,

    INDEX `audit_logs_occurredAt_idx`(`occurredAt`),
    INDEX `audit_logs_action_occurredAt_idx`(`action`, `occurredAt`),
    INDEX `audit_logs_entityType_entityId_idx`(`entityType`, `entityId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `sessions` ADD CONSTRAINT `sessions_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `product_batches` ADD CONSTRAINT `product_batches_productId_fkey` FOREIGN KEY (`productId`) REFERENCES `products`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `sales` ADD CONSTRAINT `sales_cashierId_fkey` FOREIGN KEY (`cashierId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `sale_items` ADD CONSTRAINT `sale_items_saleId_fkey` FOREIGN KEY (`saleId`) REFERENCES `sales`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `sale_items` ADD CONSTRAINT `sale_items_productId_fkey` FOREIGN KEY (`productId`) REFERENCES `products`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `sale_item_allocations` ADD CONSTRAINT `sale_item_allocations_saleItemId_fkey` FOREIGN KEY (`saleItemId`) REFERENCES `sale_items`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `sale_item_allocations` ADD CONSTRAINT `sale_item_allocations_batchId_fkey` FOREIGN KEY (`batchId`) REFERENCES `product_batches`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `payments` ADD CONSTRAINT `payments_saleId_fkey` FOREIGN KEY (`saleId`) REFERENCES `sales`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `payments` ADD CONSTRAINT `payments_confirmedById_fkey` FOREIGN KEY (`confirmedById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `inventory_movements` ADD CONSTRAINT `inventory_movements_productId_fkey` FOREIGN KEY (`productId`) REFERENCES `products`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `inventory_movements` ADD CONSTRAINT `inventory_movements_batchId_fkey` FOREIGN KEY (`batchId`) REFERENCES `product_batches`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `inventory_movements` ADD CONSTRAINT `inventory_movements_saleId_fkey` FOREIGN KEY (`saleId`) REFERENCES `sales`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `inventory_movements` ADD CONSTRAINT `inventory_movements_actorId_fkey` FOREIGN KEY (`actorId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `audit_logs` ADD CONSTRAINT `audit_logs_actorId_fkey` FOREIGN KEY (`actorId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------------------------
-- Integrity rules added by hand (Prisma cannot declare CHECK constraints and leaves them alone).
-- MySQL 8.0.16+ enforces them on every insert and update, whatever code writes the row.
-- ---------------------------------------------------------------------------------------------

-- One settings row per database.
ALTER TABLE `business_settings` ADD CONSTRAINT `business_settings_single_row_chk` CHECK (`id` = 1);

-- Prices are never negative; the selling price is above zero.
ALTER TABLE `products`
  ADD CONSTRAINT `products_cost_price_chk` CHECK (`costPrice` >= 0),
  ADD CONSTRAINT `products_selling_price_chk` CHECK (`sellingPrice` > 0),
  ADD CONSTRAINT `products_wholesale_price_chk` CHECK (`wholesalePrice` IS NULL OR `wholesalePrice` >= 0),
  ADD CONSTRAINT `products_minimum_price_chk` CHECK (`minimumSellingPrice` IS NULL OR `minimumSellingPrice` >= 0),
  ADD CONSTRAINT `products_levels_chk` CHECK (`reorderLevel` >= 0 AND `minimumStockLevel` >= 0),
  ADD CONSTRAINT `products_packaging_chk` CHECK (`packagingAmount` IS NULL OR `packagingAmount` > 0),
  ADD CONSTRAINT `products_units_per_pack_chk` CHECK (`unitsPerPack` IS NULL OR `unitsPerPack` > 0),
  ADD CONSTRAINT `products_expiry_needs_batches_chk` CHECK (`trackExpiry` = FALSE OR `trackBatches` = TRUE);

-- Stock can never go below zero, nor above what the batch received.
ALTER TABLE `product_batches`
  ADD CONSTRAINT `product_batches_remaining_chk` CHECK (`quantityRemaining` >= 0 AND `quantityRemaining` <= `quantityReceived`),
  ADD CONSTRAINT `product_batches_received_chk` CHECK (`quantityReceived` >= 0),
  ADD CONSTRAINT `product_batches_cost_chk` CHECK (`unitCost` >= 0),
  ADD CONSTRAINT `product_batches_dates_chk` CHECK (`manufactureDate` IS NULL OR `expiryDate` IS NULL OR `expiryDate` > `manufactureDate`);

-- Sale amounts are consistent and never negative.
ALTER TABLE `sales`
  ADD CONSTRAINT `sales_amounts_chk` CHECK (`subtotal` >= 0 AND `discountTotal` >= 0 AND `totalAmount` >= 0 AND `amountReceived` >= 0 AND `changeGiven` >= 0),
  ADD CONSTRAINT `sales_total_chk` CHECK (`totalAmount` = `subtotal` - `discountTotal`);

ALTER TABLE `sale_items`
  ADD CONSTRAINT `sale_items_quantity_chk` CHECK (`quantity` > 0),
  ADD CONSTRAINT `sale_items_amounts_chk` CHECK (`unitPrice` >= 0 AND `unitCost` >= 0 AND `lineTotal` >= 0);

ALTER TABLE `sale_item_allocations`
  ADD CONSTRAINT `sale_item_allocations_quantity_chk` CHECK (`quantity` > 0),
  ADD CONSTRAINT `sale_item_allocations_cost_chk` CHECK (`unitCost` >= 0);

-- A payment is always for a positive amount.
ALTER TABLE `payments` ADD CONSTRAINT `payments_amount_chk` CHECK (`amount` > 0);

-- Every ledger row moves stock in exactly one direction and its running totals add up.
ALTER TABLE `inventory_movements`
  ADD CONSTRAINT `inventory_movements_direction_chk` CHECK (`quantityIn` >= 0 AND `quantityOut` >= 0 AND (`quantityIn` > 0) <> (`quantityOut` > 0)),
  ADD CONSTRAINT `inventory_movements_balance_chk` CHECK (`previousStock` >= 0 AND `newStock` >= 0 AND `newStock` = `previousStock` + `quantityIn` - `quantityOut`);
