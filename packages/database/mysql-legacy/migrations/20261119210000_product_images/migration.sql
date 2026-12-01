-- Product photos (Supermarket edition): file names and details only; the images are files in the app's data folder.
-- Additive: nullable columns, existing products are unchanged (no photo).
-- AlterTable
ALTER TABLE `products` ADD COLUMN `imageBytes` INTEGER NULL,
    ADD COLUMN `imageFileName` VARCHAR(80) NULL,
    ADD COLUMN `imageHeight` INTEGER NULL,
    ADD COLUMN `imageSha256` CHAR(64) NULL,
    ADD COLUMN `imageThumbFileName` VARCHAR(80) NULL,
    ADD COLUMN `imageUpdatedAt` DATETIME(3) NULL,
    ADD COLUMN `imageWidth` INTEGER NULL;

