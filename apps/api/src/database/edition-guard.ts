import type { BusinessEdition } from '@pos/shared-types';
import type { Edition, PrismaClient } from '@pos/database';

export const EDITION_TO_DB: Record<BusinessEdition, Edition> = { 'drug-store': 'DRUG_STORE', 'agro-chemicals': 'AGRO_CHEMICALS' };

const DEFAULT_BUSINESS_NAME: Record<BusinessEdition, string> = {
  'drug-store': 'MedStock Drug Store',
  'agro-chemicals': 'AgroStock Farm Inputs',
};

export type InstallationCheck = 'match' | 'claimed' | 'mismatch';

/**
 * Makes sure the database belongs to this installation's edition.
 *
 * The first time an edition connects to an empty database, it claims it: the settings row records the
 * edition. From then on, an installation of the other edition is refused, so a Drug Store app pointed at
 * agro_chemicals_db (or the reverse) never reads or writes the other business's records.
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
