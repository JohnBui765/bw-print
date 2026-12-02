// js/ui/pdfjs.js
//
// Loads pdf.js (the PDF renderer from Firefox) the first time the app needs
// it: for previews and for the text check. pdf.js is large, so it is not
// loaded at start-up. Every file it uses (its own worker, character maps,
// standard fonts, image decoders) comes from vendor/pdfjs/, which the service
// worker has cached, so it works offline.

let loading = null;

export function loadPdfjs() {
  loading ??= import('../../vendor/pdfjs/pdf.min.mjs').then(setUp);
  return loading;
}

function setUp(pdfjsLib) {
  const vendorUrl = (path) => new URL(`../../vendor/pdfjs/${path}`, import.meta.url).href;
  pdfjsLib.GlobalWorkerOptions.workerSrc = vendorUrl('pdf.worker.min.mjs');
  const documentParams = Object.freeze({
    cMapUrl: vendorUrl('cmaps/'),
    cMapPacked: true,
    standardFontDataUrl: vendorUrl('standard_fonts/'),
    wasmUrl: vendorUrl('wasm/'),
    iccUrl: vendorUrl('iccs/'),
  });
  return { pdfjsLib, documentParams };
}

// Opens a PDF for previewing. pdf.js takes ownership of the bytes it is
// given, so it always gets a copy. Returns the loading task; call
// task.destroy() to free the document's memory.
export async function openDocument(bytes) {
  const { pdfjsLib, documentParams } = await loadPdfjs();
  return pdfjsLib.getDocument({ ...documentParams, data: new Uint8Array(bytes) });
}
