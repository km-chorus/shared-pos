-- Task 17: batch management and expiry tracking.
-- Additive only: new columns get safe defaults, existing rows are filled in from their own history, and
-- nothing is dropped or deleted.

-- 1. New batch columns.
ALTER TABLE `product_batches`
  ADD COLUMN `initialQuantity` INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN `sellingPrice` DECIMAL(12, 2) NULL,
  ADD COLUMN `supplierName` VARCHAR(120) NULL,
  ADD COLUMN `status` ENUM('ACTIVE', 'QUARANTINED', 'RECALLED') NOT NULL DEFAULT 'ACTIVE';

-- 2. Fill in existing batches from the delivery that created them (the first STOCK_RECEIVED movement).
UPDATE `product_batches` b
  JOIN (
    SELECT m.`batchId`, m.`quantityIn`, m.`supplierName`
    FROM `inventory_movements` m
    JOIN (
      SELECT `batchId`, MIN(CONCAT(DATE_FORMAT(`occurredAt`, '%Y%m%d%H%i%s%f'), `id`)) AS firstKey
      FROM `inventory_movements`
      WHERE `type` = 'STOCK_RECEIVED' AND `batchId` IS NOT NULL
      GROUP BY `batchId`
    ) f ON f.`batchId` = m.`batchId` AND CONCAT(DATE_FORMAT(m.`occurredAt`, '%Y%m%d%H%i%s%f'), m.`id`) = f.firstKey
  ) first_receipt ON first_receipt.`batchId` = b.`id`
  SET b.`initialQuantity` = first_receipt.`quantityIn`,
      b.`supplierName` = first_receipt.`supplierName`;

-- Batches with no delivery (for example stock first recorded by a count) start from what was received.
UPDATE `product_batches` SET `initialQuantity` = `quantityReceived`
  WHERE `initialQuantity` = 0 AND `quantityReceived` > 0
    AND `id` NOT IN (SELECT `batchId` FROM (SELECT DISTINCT `batchId` FROM `inventory_movements` WHERE `type` = 'STOCK_RECEIVED' AND `batchId` IS NOT NULL) AS received);

-- 3. Indexes for expiry lists and receiving history.
CREATE INDEX `product_batches_status_expiryDate_idx` ON `product_batches`(`status`, `expiryDate`);
CREATE INDEX `product_batches_receivedAt_idx` ON `product_batches`(`receivedAt`);

-- 4. Rules Prisma cannot express.
ALTER TABLE `product_batches`
  ADD CONSTRAINT `product_batches_initial_chk` CHECK (`initialQuantity` >= 0 AND `initialQuantity` <= `quantityReceived`),
  ADD CONSTRAINT `product_batches_selling_price_chk` CHECK (`sellingPrice` IS NULL OR `sellingPrice` > 0);
