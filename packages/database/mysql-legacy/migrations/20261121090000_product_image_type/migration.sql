-- Product photos: the picture's real type (image/jpeg, image/png or image/webp). Additive, nullable.
-- AlterTable
ALTER TABLE `products` ADD COLUMN `imageMimeType` VARCHAR(20) NULL;

