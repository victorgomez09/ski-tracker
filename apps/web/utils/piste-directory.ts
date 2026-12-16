import type { Piste } from '../models/ski-resort.model';

export const isLikelyHash = (str?: string): boolean => {
  if (!str) return false;
  const clean = str.trim().replace(/^pista\s*#?/i, '').trim();
  return /^[a-f0-9]{16,64}$/i.test(clean);
};

function getPisteDirectoryIdentity(piste: Piste): string | null {
  if (piste.Name?.trim() && !isLikelyHash(piste.Name)) return piste.Name;
  const tags = piste.Tags || {};
  const keys = ['piste:name', 'name', 'name:es', 'name:en', 'name:fr', 'piste:ref', 'ref'];
  for (const source of [tags, tags.tags]) {
    if (!source || typeof source !== 'object') continue;
    for (const key of keys) {
      const value = source[key];
      if ((typeof value === 'string' || typeof value === 'number') && String(value).trim() && !isLikelyHash(String(value))) {
        return String(value);
      }
    }
  }
  return null;
}

export function groupPistesForDirectory(pistes: Piste[]): Piste[][] {
  const groups: Piste[][] = [];
  const groupsByName = new Map<string, Piste[]>();
  const seenIds = new Set<string>();

  for (const piste of pistes) {
    if (piste.ID && seenIds.has(piste.ID)) continue;
    if (piste.ID) seenIds.add(piste.ID);

    const identity = getPisteDirectoryIdentity(piste)?.trim().replace(/\s+/g, ' ').normalize('NFC').toLowerCase();
    if (!identity) {
      groups.push([piste]);
      continue;
    }

    const key = JSON.stringify([identity, (piste.PisteType || '').trim().toLowerCase()]);
    const group = groupsByName.get(key);
    if (group) {
      group.push(piste);
    } else {
      const newGroup = [piste];
      groupsByName.set(key, newGroup);
      groups.push(newGroup);
    }
  }
  return groups;
}
