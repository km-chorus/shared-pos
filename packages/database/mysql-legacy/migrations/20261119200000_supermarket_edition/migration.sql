-- Supermarket edition (MartStock): a third value for the edition a database belongs to.
-- Additive: existing rows keep their value; nothing else changes.
ALTER TABLE `business_settings` MODIFY `edition` ENUM('DRUG_STORE', 'AGRO_CHEMICALS', 'SUPERMARKET') NOT NULL;
