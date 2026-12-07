/**
 * Official university document header and footer images.
 * Dynamically backed by Options Manager (System Settings & Branding) with static fallback to
 * public/msun-header.png and public/msun-footer.png.
 */
import { getDocumentHeaderUrl, getDocumentFooterUrl } from '../services/optionsService';

const getOrigin = () => {
  if (typeof window !== 'undefined' && window.location && window.location.origin) {
    return window.location.origin;
  }
  return '';
};

function resolveAssetUrl(rawUrl: string, fallbackPath: string): string {
  const trimmed = (rawUrl || '').trim() || fallbackPath;
  if (/^(https?:|data:|blob:)/i.test(trimmed)) {
    return trimmed;
  }
  const normalized = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  return `${getOrigin()}${normalized}`;
}

export function getMsunHeaderUrl(): string {
  return resolveAssetUrl(getDocumentHeaderUrl(), '/msun-header.png');
}

export function getMsunFooterUrl(): string {
  return resolveAssetUrl(getDocumentFooterUrl(), '/msun-footer.png');
}

export const MSUN_HEADER_IMG = `${getOrigin()}/msun-header.png`;
export const MSUN_FOOTER_IMG = `${getOrigin()}/msun-footer.png`;

async function fetchImageBytes(url: string, fallbackPath: string): Promise<Uint8Array> {
  try {
    const res = await fetch(url);
    if (res.ok) {
      const buf = await res.arrayBuffer();
      return new Uint8Array(buf);
    }
  } catch (err) {
    console.warn(`Failed to fetch document asset (${url}), trying default fallback:`, err);
  }
  try {
    const fallbackRes = await fetch(`${getOrigin()}${fallbackPath}`);
    const buf = await fallbackRes.arrayBuffer();
    return new Uint8Array(buf);
  } catch (err) {
    console.error(`Failed to fetch fallback asset (${fallbackPath}):`, err);
    return new Uint8Array();
  }
}

/**
 * Helper to fetch header PNG/JPG bytes for Word (.docx) export
 */
export async function getMsunHeaderBytes(): Promise<Uint8Array> {
  return fetchImageBytes(getMsunHeaderUrl(), '/msun-header.png');
}

/**
 * Helper to fetch footer PNG/JPG bytes for Word (.docx) export
 */
export async function getMsunFooterBytes(): Promise<Uint8Array> {
  return fetchImageBytes(getMsunFooterUrl(), '/msun-footer.png');
}
