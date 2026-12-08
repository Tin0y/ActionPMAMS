import html2canvas from 'html2canvas';
import { jsPDF } from 'jspdf';
import { getMsunHeaderUrl, getMsunFooterUrl } from './msunHeaderFooter';

interface LoadedImageAsset {
  dataUrl: string;
  width: number;
  height: number;
}

const imageAssetCache = new Map<string, LoadedImageAsset>();

async function loadImageAsDataUrl(src: string): Promise<LoadedImageAsset | null> {
  if (!src) return null;
  if (imageAssetCache.has(src)) {
    return imageAssetCache.get(src) ?? null;
  }

  let objectUrlToRevoke: string | null = null;
  try {
    let loadSrc = src;
    if (!src.startsWith('data:') && !src.startsWith('blob:')) {
      const res = await fetch(src, { credentials: 'include' });
      if (!res.ok) {
        console.warn('[htmlToPdfDownload] Banner image fetch failed:', src, res.status);
        return null;
      }
      const blob = await res.blob();
      if (!blob || blob.size === 0) return null;
      objectUrlToRevoke = URL.createObjectURL(blob);
      loadSrc = objectUrlToRevoke;
    }

    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = (err) => reject(err);
      el.src = loadSrc;
    });

    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    if (!width || !height) {
      return null;
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return null;
    }
    ctx.drawImage(img, 0, 0);
    const asset: LoadedImageAsset = {
      dataUrl: canvas.toDataURL('image/png'),
      width,
      height
    };
    imageAssetCache.set(src, asset);
    return asset;
  } catch (err) {
    console.warn('[htmlToPdfDownload] Unable to load banner image:', src, err);
    return null;
  } finally {
    if (objectUrlToRevoke) {
      URL.revokeObjectURL(objectUrlToRevoke);
    }
  }
}

async function waitForIframeImages(doc: Document): Promise<void> {
  const images = Array.from(doc.querySelectorAll('img'));
  await Promise.all(
    images.map((img) => {
      if (img.complete && img.naturalWidth > 0) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const done = () => resolve();
        img.addEventListener('load', done, { once: true });
        img.addEventListener('error', done, { once: true });
        setTimeout(done, 4000);
      });
    })
  );
}

/**
 * Computes clean vertical cut points (in canvas pixel coordinates) so multi-page
 * slicing prefers breaking between table rows or sections instead of cutting through text.
 */
function computePageSlices(
  totalCanvasHeightPx: number,
  maxSliceHeightPx: number,
  safeBreakPointsPx: number[]
): Array<{ startY: number; height: number }> {
  const slices: Array<{ startY: number; height: number }> = [];
  const sortedBreaks = Array.from(new Set(safeBreakPointsPx))
    .filter((y) => y > 0 && y < totalCanvasHeightPx)
    .sort((a, b) => a - b);

  let currentY = 0;
  // Minimum 35% of a page before accepting a soft break so we don't produce near-empty pages
  const minSliceHeightPx = Math.floor(maxSliceHeightPx * 0.35);

  while (currentY < totalCanvasHeightPx - 1) {
    const remaining = totalCanvasHeightPx - currentY;
    if (remaining <= maxSliceHeightPx) {
      slices.push({ startY: currentY, height: remaining });
      break;
    }

    const idealCut = currentY + maxSliceHeightPx;
    let chosenCut = idealCut;

    // Find the lowest safe break point that fits cleanly within this page
    for (let i = sortedBreaks.length - 1; i >= 0; i--) {
      const bp = sortedBreaks[i];
      if (bp <= idealCut && bp >= currentY + minSliceHeightPx) {
        chosenCut = bp;
        break;
      }
    }

    const sliceHeight = Math.max(1, Math.min(chosenCut - currentY, totalCanvasHeightPx - currentY));
    slices.push({ startY: currentY, height: sliceHeight });
    currentY += sliceHeight;
  }

  return slices;
}

/**
 * Renders a standalone official MSUN HTML document inside an isolated off-screen
 * iframe and immediately downloads a crisp, multi-page A4 PDF with the MSUN header
 * and footer stamped on every page — with zero popup windows or print dialogs.
 */
export async function downloadHtmlDocumentAsPdf(
  htmlContent: string,
  filename: string,
  options?: {
    includeMsunHeaderFooter?: boolean;
  }
): Promise<void> {
  const includeBanners = options?.includeMsunHeaderFooter !== false;
  const safeFilename = filename.toLowerCase().endsWith('.pdf') ? filename : `${filename}.pdf`;

  const [headerAsset, footerAsset] = includeBanners
    ? await Promise.all([
        loadImageAsDataUrl(getMsunHeaderUrl()),
        loadImageAsDataUrl(getMsunFooterUrl())
      ])
    : [null, null];

  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.cssText =
    'position:fixed;left:-10000px;top:0;width:794px;height:1200px;border:0;opacity:0;pointer-events:none;background:#ffffff;';
  document.body.appendChild(iframe);

  try {
    const iframeDoc = iframe.contentDocument || iframe.contentWindow?.document;
    if (!iframeDoc) {
      throw new Error('Unable to initialize hidden PDF render frame.');
    }

    // Override screen/print wrapper padding & hide duplicated screen/print banners
    // because we stamp crisp MSUN header & footer images onto every PDF page directly.
    const pdfCaptureCss = `
      <style id="apmams-direct-pdf-overrides">
        html, body {
          margin: 0 !important;
          padding: 0 !important;
          background: #ffffff !important;
          width: 794px !important;
        }
        .page-sheet {
          width: 794px !important;
          max-width: 794px !important;
          min-height: auto !important;
          margin: 0 !important;
          padding: 0 !important;
          box-shadow: none !important;
          background: #ffffff !important;
        }
        .no-print,
        .print-fixed-footer,
        .screen-footer-banner,
        .doc-layout-table > thead,
        .doc-layout-table > tfoot {
          display: none !important;
        }
        #page-content {
          width: 794px !important;
          padding: 0 2px !important;
          box-sizing: border-box !important;
          background: #ffffff !important;
        }
      </style>
    `;

    const preparedHtml = htmlContent.includes('</head>')
      ? htmlContent.replace('</head>', `${pdfCaptureCss}</head>`)
      : `${pdfCaptureCss}${htmlContent}`;

    iframeDoc.open();
    iframeDoc.write(preparedHtml);
    iframeDoc.close();

    // Wait a tick for layout & fonts, then wait for all embedded images (photos, etc.)
    await new Promise((resolve) => setTimeout(resolve, 120));
    if (iframeDoc.fonts && iframeDoc.fonts.ready) {
      await iframeDoc.fonts.ready.catch(() => {});
    }
    await waitForIframeImages(iframeDoc);

    const targetEl =
      (iframeDoc.getElementById('page-content') as HTMLElement | null) ||
      (iframeDoc.querySelector('.page-sheet') as HTMLElement | null) ||
      iframeDoc.body;

    // Resize iframe height to full document scrollHeight so nothing is clipped
    const fullHeight = Math.max(targetEl.scrollHeight, iframeDoc.body.scrollHeight, 1123);
    iframe.style.height = `${fullHeight + 80}px`;
    await new Promise((resolve) => setTimeout(resolve, 60));

    const captureScale = 2;
    const targetRect = targetEl.getBoundingClientRect();

    // Collect clean horizontal break coordinates (bottoms of rows/blocks) in canvas px
    const breakPointsPx: number[] = [];
    const blockSelectors = [
      'tr',
      '.section-box',
      '.signatories-table',
      '.sig-table',
      '.photo-grid',
      '.doc-title',
      '.doc-title-block'
    ];
    targetEl.querySelectorAll(blockSelectors.join(',')).forEach((el) => {
      const rect = el.getBoundingClientRect();
      if (rect.height > 8 && rect.height < 450) {
        const bottomRel = Math.round((rect.bottom - targetRect.top) * captureScale);
        if (bottomRel > 0) breakPointsPx.push(bottomRel);
      }
    });

    const fullCanvas = await html2canvas(targetEl, {
      scale: captureScale,
      useCORS: true,
      allowTaint: true,
      backgroundColor: '#ffffff',
      logging: false,
      width: targetEl.scrollWidth || 794,
      windowWidth: 794,
      windowHeight: fullHeight + 80,
      scrollX: 0,
      scrollY: 0
    });

    const pdf = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: 'a4',
      compress: true
    });

    const pageWidthMm = 210;
    const pageHeightMm = 297;
    const marginXMm = 12;
    const contentWidthMm = pageWidthMm - marginXMm * 2; // 186mm

    const topMarginMm = 7;
    const bottomMarginMm = 7;

    let headerHeightMm = 0;
    if (headerAsset) {
      headerHeightMm = Math.min(28, contentWidthMm * (headerAsset.height / headerAsset.width));
    }

    let footerHeightMm = 0;
    if (footerAsset) {
      footerHeightMm = Math.min(20, contentWidthMm * (footerAsset.height / footerAsset.width));
    }

    const bodyStartYMm = topMarginMm + (headerHeightMm > 0 ? headerHeightMm + 0.5 : 2);
    const bodyEndYMm = pageHeightMm - bottomMarginMm - (footerHeightMm > 0 ? footerHeightMm + 3 : 3);
    const usableBodyHeightMm = Math.max(40, bodyEndYMm - bodyStartYMm);

    const pxPerMm = fullCanvas.width / contentWidthMm;
    const maxSliceHeightPx = Math.floor(usableBodyHeightMm * pxPerMm);

    const slices = computePageSlices(fullCanvas.height, maxSliceHeightPx, breakPointsPx);

    const sliceCanvas = document.createElement('canvas');
    sliceCanvas.width = fullCanvas.width;
    const sliceCtx = sliceCanvas.getContext('2d');
    if (!sliceCtx) {
      throw new Error('Unable to initialize canvas context for PDF pagination.');
    }

    slices.forEach((slice, idx) => {
      if (idx > 0) {
        pdf.addPage('a4', 'portrait');
      }

      // 1. Official MSUN Header Banner
      if (headerAsset && headerHeightMm > 0) {
        pdf.addImage(
          headerAsset.dataUrl,
          'PNG',
          marginXMm,
          topMarginMm,
          contentWidthMm,
          headerHeightMm,
          'msun_header',
          'FAST'
        );
      }

      // 2. Page Content Slice
      sliceCanvas.height = slice.height;
      sliceCtx.fillStyle = '#ffffff';
      sliceCtx.fillRect(0, 0, sliceCanvas.width, slice.height);
      sliceCtx.drawImage(
        fullCanvas,
        0,
        slice.startY,
        fullCanvas.width,
        slice.height,
        0,
        0,
        fullCanvas.width,
        slice.height
      );

      const sliceHeightMm = slice.height / pxPerMm;
      const sliceImgData = sliceCanvas.toDataURL('image/png');
      pdf.addImage(
        sliceImgData,
        'PNG',
        marginXMm,
        bodyStartYMm,
        contentWidthMm,
        sliceHeightMm,
        undefined,
        'FAST'
      );

      // 3. Official MSUN Footer Banner
      if (footerAsset && footerHeightMm > 0) {
        const footerYMm = pageHeightMm - bottomMarginMm - footerHeightMm;
        pdf.addImage(
          footerAsset.dataUrl,
          'PNG',
          marginXMm,
          footerYMm,
          contentWidthMm,
          footerHeightMm,
          'msun_footer',
          'FAST'
        );
      }
    });

    pdf.save(safeFilename);
  } finally {
    if (document.body.contains(iframe)) {
      document.body.removeChild(iframe);
    }
  }
}
