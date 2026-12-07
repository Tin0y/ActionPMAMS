import { Activity } from '../types';
import { getCampusCode } from '../services/optionsService';

export type ControlDocType = 'DAD' | 'ACRPT';

/**
 * Resolves the clean organization code used in MSUN document control numbers
 * (e.g., CBIT, SSC, CESS, CELS, CFMS, KAABAG, TME, SENSO).
 */
export function resolveControlNumberOrg(activity?: Activity | null): string {
  const raw = (activity?.orgId || activity?.office || 'SSC').trim().toUpperCase();
  if (!raw) return 'SSC';
  if (raw === 'CBIT SEC') return 'CBIT';
  if (raw === 'CESS SO') return 'CESS';
  if (raw === 'ELSSA') return 'CELS';
  if (raw === 'FIMSSO' || raw === 'CMFS') return 'CFMS';
  return raw.replace(/\s+/g, '');
}

/**
 * Resolves the 4-digit year for MSUN document control numbers,
 * preferring the activity's fiscal year / start date and falling back to the current year.
 */
export function resolveControlNumberYear(activity?: Activity | null): string {
  if (activity?.fiscalYear) {
    const m = activity.fiscalYear.match(/\b(20\d\d)\b/);
    if (m) return m[1];
  }
  if (activity?.startDate) {
    const m = activity.startDate.match(/\b(20\d\d)\b/);
    if (m) return m[1];
  }
  return String(new Date().getFullYear());
}

/**
 * Formats the canonical MSUN control number:
 * - DAD:   MSUN-[ORG]-DAD-[NUM]-[YEAR]-REV[REV]
 * - ACRPT: MSUN-[ORG]-ACRPT-[NUM]-[YEAR]-REV[REV]
 */
export function formatControlNumber(
  docType: ControlDocType,
  org: string,
  num: string,
  year: string,
  rev: string
): string {
  const campus = getCampusCode();
  const cleanOrg = (org || 'SSC').trim().toUpperCase();
  const cleanYear = (year || String(new Date().getFullYear())).trim();
  const cleanNum = num.replace(/_/g, '').trim() || '_____';
  const cleanRev = rev.replace(/_/g, '').trim() || '___';
  return `${campus}-${cleanOrg}-${docType}-${cleanNum}-${cleanYear}-REV${cleanRev}`;
}

/**
 * Extracts editable NUM and REV parts from an existing control number string.
 * Strips placeholder underscores so blank fields appear empty in the UI inputs.
 */
export function parseControlNumberParts(
  raw: string | undefined | null,
  docType: ControlDocType
): { num: string; rev: string } {
  const trimmed = (raw || '').trim();
  if (!trimmed) return { num: '', rev: '' };

  // Match <CAMPUS>-<ORG>-<DAD|ACRPT>-<NUM>-<YEAR>-REV<REV>
  const fullPattern = new RegExp(
    `^[A-Z0-9]+-[^-]+-${docType}-([^-]*)-(?:20\\d\\d)-REV(.*)$`,
    'i'
  );
  const fullMatch = trimmed.match(fullPattern);
  if (fullMatch) {
    const num = (fullMatch[1] || '').replace(/_+/g, '').trim();
    const rev = (fullMatch[2] || '').replace(/_+/g, '').trim();
    return { num, rev };
  }

  // Fallback: handle org acronyms with spaces or legacy formats like MSUN-CBIT SEC-DAD-001-2027-REV01
  const loosePattern = new RegExp(
    `-${docType}-([^-]*)-?(?:20\\d\\d)?-?REV(.*)$`,
    'i'
  );
  const looseMatch = trimmed.match(loosePattern);
  if (looseMatch) {
    const num = (looseMatch[1] || '').replace(/_+/g, '').trim();
    const rev = (looseMatch[2] || '').replace(/_+/g, '').trim();
    return { num, rev };
  }

  return { num: '', rev: '' };
}
