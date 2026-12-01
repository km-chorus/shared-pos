-- Task 15: inventory movements.
-- Written by hand because renaming enum values needs a data step. Nothing is deleted: existing movement
-- rows are mapped to the new type names before the old names are removed.

-- 1. Movement types: allow old and new names together, map existing rows, then keep only the new names.
ALTER TABLE `inventory_movements`
  MODIFY `type` ENUM('RECEIVED', 'ADJUSTMENT', 'DAMAGED', 'EXPIRED', 'RETURNED', 'OTHER', 'SOLD', 'REVERSAL',
                     'STOCK_RECEIVED', 'STOCK_ADJUSTMENT_INCREASE', 'STOCK_ADJUSTMENT_DECREASE', 'SALE') NOT NULL;

-- Old category types become adjustments that keep their category.
UPDATE `inventory_movements` SET `adjustmentType` = 'DAMAGED'  WHERE `type` = 'DAMAGED'  AND `adjustmentType` IS NULL;
UPDATE `inventory_movements` SET `adjustmentType` = 'EXPIRED'  WHERE `type` = 'EXPIRED'  AND `adjustmentType` IS NULL;
UPDATE `inventory_movements` SET `adjustmentType` = 'RETURNED' WHERE `type` = 'RETURNED' AND `adjustmentType` IS NULL;
UPDATE `inventory_movements` SET `adjustmentType` = 'OTHER'    WHERE `type` IN ('OTHER', 'ADJUSTMENT') AND `adjustmentType` IS NULL;

UPDATE `inventory_movements` SET `type` = 'STOCK_RECEIVED' WHERE `type` = 'RECEIVED';
UPDATE `inventory_movements` SET `type` = 'SALE' WHERE `type` = 'SOLD';
UPDATE `inventory_movements` SET `type` = 'STOCK_ADJUSTMENT_INCREASE'
  WHERE `type` IN ('ADJUSTMENT', 'DAMAGED', 'EXPIRED', 'RETURNED', 'OTHER') AND `quantityIn` > 0;
UPDATE `inventory_movements` SET `type` = 'STOCK_ADJUSTMENT_DECREASE'
  WHERE `type` IN ('ADJUSTMENT', 'DAMAGED', 'EXPIRED', 'RETURNED', 'OTHER') AND `quantityOut` > 0;
-- Adjustments recorded before reasons were required get a marker rather than being rejected later.
UPDATE `inventory_movements` SET `reason` = 'Recorded before reasons were required'
  WHERE `type` IN ('STOCK_ADJUSTMENT_INCREASE', 'STOCK_ADJUSTMENT_DECREASE') AND (`reason` IS NULL OR TRIM(`reason`) = '');

ALTER TABLE `inventory_movements`
  MODIFY `type` ENUM('STOCK_RECEIVED', 'STOCK_ADJUSTMENT_INCREASE', 'STOCK_ADJUSTMENT_DECREASE', 'SALE', 'REVERSAL') NOT NULL;

-- 2. The cost of each delivery, kept on its movement.
ALTER TABLE `inventory_movements` ADD COLUMN `unitCost` DECIMAL(12, 2) NULL;

-- 3. Reference counters (GRN-0001, ADJ-0001).
CREATE TABLE `document_counters` (
    `name` VARCHAR(20) NOT NULL,
    `value` INTEGER NOT NULL,

    PRIMARY KEY (`name`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 4. Rules Prisma cannot express (checked by MySQL 8 on every insert and update).

-- A batch can hold more than it was received with (a stock count that finds extra units), never less than zero.
ALTER TABLE `product_batches` DROP CHECK `product_batches_remaining_chk`;
ALTER TABLE `product_batches` ADD CONSTRAINT `product_batches_remaining_chk` CHECK (`quantityRemaining` >= 0);

ALTER TABLE `inventory_movements`
  -- Each type moves stock in its own direction.
  ADD CONSTRAINT `inventory_movements_type_direction_chk` CHECK (
    (`type` IN ('STOCK_RECEIVED', 'STOCK_ADJUSTMENT_INCREASE') AND `quantityIn` > 0)
    OR (`type` IN ('STOCK_ADJUSTMENT_DECREASE', 'SALE') AND `quantityOut` > 0)
    OR `type` = 'REVERSAL'
  ),
  -- Every adjustment has a category and a reason.
  ADD CONSTRAINT `inventory_movements_adjustment_reason_chk` CHECK (
    `type` NOT IN ('STOCK_ADJUSTMENT_INCREASE', 'STOCK_ADJUSTMENT_DECREASE')
    OR (`adjustmentType` IS NOT NULL AND `reason` IS NOT NULL AND CHAR_LENGTH(TRIM(`reason`)) > 0)
  ),
  ADD CONSTRAINT `inventory_movements_unit_cost_chk` CHECK (`unitCost` IS NULL OR `unitCost` >= 0);

ALTER TABLE `document_counters`
  ADD CONSTRAINT `document_counters_value_chk` CHECK (`value` >= 1);
