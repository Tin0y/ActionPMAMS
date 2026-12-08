/**
 * Official university document header and footer images.
 * Dynamically backed by Options Manager (System Settings & Branding) with static fallback to
 * public/msun-header.png and public/msun-footer.png.
 */
import { getDocumentHeaderUrl, getDocumentFooterUrl } from '../services/optionsService';
import { fetchImageForDocx, type DocxImagePayload } from './docxImageHelper';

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
    const res = await fetch(url, {
      credentials: url.startsWith('data:') || url.startsWith('blob:') ? 'omit' : 'include'
    });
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
 * Helper to fetch header PNG/JPG/WebP image normalized for Word (.docx) ImageRun.
 */
export async function getMsunHeaderDocxImage(maxWidth = 660, maxHeight = 141): Promise<DocxImagePayload | null> {
  const primary = await fetchImageForDocx(getMsunHeaderUrl(), maxWidth, maxHeight);
  if (primary && primary.data.length > 0) return primary;
  return fetchImageForDocx(`${getOrigin()}/msun-header.png`, maxWidth, maxHeight);
}

/**
 * Helper to fetch footer PNG/JPG/WebP image normalized for Word (.docx) ImageRun.
 */
export async function getMsunFooterDocxImage(maxWidth = 660, maxHeight = 76): Promise<DocxImagePayload | null> {
  const primary = await fetchImageForDocx(getMsunFooterUrl(), maxWidth, maxHeight);
  if (primary && primary.data.length > 0) return primary;
  return fetchImageForDocx(`${getOrigin()}/msun-footer.png`, maxWidth, maxHeight);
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
