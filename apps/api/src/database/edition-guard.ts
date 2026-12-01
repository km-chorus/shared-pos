import { randomUUID } from 'node:crypto';
import type { BusinessEdition } from '@pos/shared-types';
import type { Edition, PrismaClient } from '@pos/database';

export const EDITION_TO_DB: Record<BusinessEdition, Edition> = { 'drug-store': 'DRUG_STORE', 'agro-chemicals': 'AGRO_CHEMICALS', supermarket: 'SUPERMARKET' };

/** Each edition's name in messages (backups, restore, errors). */
export const EDITION_LABEL: Record<BusinessEdition, string> = { 'drug-store': 'Drug Store', 'agro-chemicals': 'Agro-Chemicals', supermarket: 'Supermarket' };

const DEFAULT_BUSINESS_NAME: Record<BusinessEdition, string> = {
  'drug-store': 'MedStock Drug Store',
  'agro-chemicals': 'AgroStock Farm Inputs',
  supermarket: 'MartStock Supermarket',
};

export type InstallationCheck = 'match' | 'claimed' | 'mismatch';

/**
 * Makes sure the database belongs to this installation's edition.
 *
 * The first time an edition connects to an empty database, it claims it: the settings row records the
 * edition. From then on, an installation of any other edition is refused, so a Drug Store app pointed at
 * agro-chemicals.db or supermarket.db (or any other pairing) never reads or writes another business's records.
 */
export async function checkInstallation(prisma: PrismaClient, edition: BusinessEdition): Promise<InstallationCheck> {
  const expected = EDITION_TO_DB[edition];
  const existing = await prisma.businessSettings.findUnique({ where: { id: 1 }, select: { edition: true } });
  if (existing) return existing.edition === expected ? 'match' : 'mismatch';
  try {
    await prisma.businessSettings.create({
      data: { id: 1, edition: expected, businessName: DEFAULT_BUSINESS_NAME[edition], preferences: {} },
    });
    return 'claimed';
  } catch {
    // Another start-up claimed it first: read what it recorded.
    const claimed = await prisma.businessSettings.findUnique({ where: { id: 1 }, select: { edition: true } });
    return claimed?.edition === expected ? 'match' : 'mismatch';
  }
}

/**
 * The database's identity and this device's (the installation row), made the first time the service uses the
 * database. Nothing reads it yet: it is there so a future synchronisation can tell databases and devices apart
 * (docs/FUTURE_SYNC_ARCHITECTURE.md). Returns the identities.
 */
export async function ensureInstallationIdentity(prisma: PrismaClient): Promise<{ databaseId: string; deviceId: string }> {
  const existing = await prisma.installation.findUnique({ where: { id: 1 }, select: { databaseId: true, deviceId: true } });
  if (existing) return existing;
  const fresh = { id: 1, databaseId: randomUUID(), deviceId: randomUUID() };
  await prisma.installation.upsert({ where: { id: 1 }, create: fresh, update: {} });
  return (await prisma.installation.findUnique({ where: { id: 1 }, select: { databaseId: true, deviceId: true } }))!;
}

/** After a backup is restored: the data keeps its identity, this device gets a new one (the backup's device may still run). */
export async function renewDeviceIdentity(prisma: PrismaClient): Promise<void> {
  const now = new Date();
  await prisma.installation.upsert({
    where: { id: 1 },
    create: { id: 1, databaseId: randomUUID(), deviceId: randomUUID(), deviceSince: now },
    update: { deviceId: randomUUID(), deviceSince: now },
  });
}
