-- CreateIndex
CREATE INDEX `products_status_name_idx` ON `products`(`status`, `name`);

-- CreateIndex
CREATE INDEX `products_productType_name_idx` ON `products`(`productType`, `name`);

-- CreateIndex
CREATE INDEX `products_prescriptionClass_name_idx` ON `products`(`prescriptionClass`, `name`);

-- CreateIndex
CREATE INDEX `products_createdAt_idx` ON `products`(`createdAt`);
