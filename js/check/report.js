// js/check/report.js
//
// Turns the engine's JSON report into a short summary a person can read at a
// glance: one line per check, each with a level the app can colour
// ('ok', 'warn', 'fail' or 'info').

export function summariseReport(report) {
  const lines = [];
  const { structure, text, audit } = report.checks;

  const pagesLine = `${report.pageCount} page${report.pageCount === 1 ? '' : 's'}`;
  if (structure.ok) {
    lines.push({ level: 'ok', text: `${pagesLine}; page sizes and order unchanged.` });
  } else {
    lines.push({
      level: 'fail',
      text: `${pagesLine}: page count, size or order changed (${structure.inputPages} in, ${structure.outputPages} out).`,
    });
  }

  lines.push(textLine(text));

  if (audit.ok) {
    lines.push({ level: 'ok', text: 'Audit passed: only greys, no thin lines, no light text, no large dark areas.' });
  } else {
    lines.push({ level: 'fail', text: `Audit found ${audit.issues.length} problem${audit.issues.length === 1 ? '' : 's'}.` });
  }

  const unconverted = report.pages.filter((page) => !page.converted).map((page) => page.page);
  if (unconverted.length > 0 && unconverted.length === report.pages.length) {
    lines.push({ level: 'warn', text: 'No page was converted (see warnings).' });
  } else if (unconverted.length > 0) {
    lines.push({ level: 'warn', text: `Left as they were: page ${unconverted.join(', ')}.` });
  }

  if (report.fallbacks.length > 0) {
    const pages = report.fallbacks.map((fallback) => fallback.page).join(', ');
    lines.push({ level: 'warn', text: `Rendered as an image (text can't be checked): page ${pages}.` });
  }

  if (report.images.painted > 0) {
    lines.push({
      level: 'info',
      text: `${report.images.painted} image${report.images.painted === 1 ? '' : 's'} turned to greyscale.`,
    });
  }

  if (report.palette.length > 0) {
    lines.push({ level: 'info', text: `${report.palette.length} colour${report.palette.length === 1 ? '' : 's'} found.` });
  }

  for (const warning of report.warnings) {
    const where = warning.page ? `Page ${warning.page}: ` : '';
    lines.push({ level: 'warn', text: `${where}${warning.message}` });
  }
  return lines;
}

function textLine(text) {
  if (text.status === 'pending') return { level: 'info', text: 'Text check not run yet.' };
  if (text.status === 'failed') return { level: 'fail', text: text.message ?? 'Text check failed.' };
  if (text.ok) return { level: 'ok', text: 'Text identical on every page.' };
  const bad = text.pages.filter((page) => !page.ok).map((page) => page.page);
  return { level: 'fail', text: `Text differs on page ${bad.join(', ')}.` };
}
