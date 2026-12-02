// js/ui/report.js
//
// Shows a conversion report: first the short summary (one line per check,
// from js/check/report.js), then the details behind it, folded away until
// they're wanted: text differences, audit problems, raster pages and the
// per-page counts.

import { summariseReport } from '../check/report.js';
import { el } from './dom.js';

const ICONS = { ok: '✓', warn: '!', fail: '✗', info: 'i' };
const MAX_LIST = 40; // long lists are cut short with "…and N more"
const MM_PER_POINT = 25.4 / 72;

export function renderReport(report) {
  return el('section', { class: 'report', 'aria-label': 'Report' },
    renderSummary(report),
    renderDetails(report));
}

function renderSummary(report) {
  const lines = summariseReport(report).map((line) =>
    el('li', { class: `level-${line.level}` },
      el('span', { class: 'icon', 'aria-hidden': 'true' }, ICONS[line.level] ?? '•'),
      el('span', {}, line.text)));
  return el('ul', { class: 'summary' }, lines);
}

function renderDetails(report) {
  return el('details', { class: 'report-details' },
    el('summary', {}, 'More details'),
    textSection(report.checks.text),
    auditSection(report.checks.audit),
    fallbackSection(report.fallbacks),
    pagesSection(report.pages),
    imagesSection(report.images));
}

function textSection(text) {
  const different = (text.pages ?? []).filter((page) => !page.ok);
  if (different.length === 0) return null;
  return [
    el('h4', {}, 'Text differences'),
    list(different, (page) => {
      const diff = page.firstDifference;
      if (!diff) return `Page ${page.page}: ${page.inputWords} words before, ${page.outputWords} after.`;
      return el('span', {},
        `Page ${page.page}, word ${diff.index + 1}: `,
        el('span', { class: 'difference' }, `“${diff.input}” became “${diff.output}”`));
    }),
  ];
}

function auditSection(audit) {
  if (!audit.issues?.length) return null;
  return [
    el('h4', {}, 'Audit problems'),
    list(audit.issues, (issue) => `${issue.page ? `Page ${issue.page}: ` : ''}${issue.message}`),
  ];
}

function fallbackSection(fallbacks) {
  if (!fallbacks?.length) return null;
  return [
    el('h4', {}, 'Pages drawn as images'),
    list(fallbacks, (fallback) => `Page ${fallback.page}: ${fallback.reason}`),
  ];
}

function pagesSection(pages) {
  if (!pages?.length) return null;
  const rows = pages.slice(0, MAX_LIST).map((page) =>
    el('tr', {},
      el('td', {}, String(page.page)),
      el('td', {}, `${Math.round(page.width * MM_PER_POINT)} × ${Math.round(page.height * MM_PER_POINT)} mm`),
      el('td', {}, page.converted ? 'converted' : 'left as it was'),
      el('td', {}, countsText(page.counts))));
  return [
    el('h4', {}, 'Pages'),
    el('table', {},
      el('thead', {}, el('tr', {}, el('th', {}, 'Page'), el('th', {}, 'Size'), el('th', {}, 'Status'), el('th', {}, 'Found'))),
      el('tbody', {}, rows)),
    pages.length > MAX_LIST ? el('p', {}, `…and ${pages.length - MAX_LIST} more pages.`) : null,
  ];
}

function imagesSection(images) {
  if (!images?.painted) return null;
  return [
    el('h4', {}, 'Images'),
    el('p', {}, `${images.painted} drawn, ${images.converted} turned to greyscale, ${images.colour} were in colour.`),
  ];
}

// "12 text, 3 box, 1 line": only the roles that occur.
function countsText(counts = {}) {
  const parts = Object.entries(counts)
    .filter(([, count]) => count > 0)
    .map(([role, count]) => `${count} ${role}`);
  return parts.length ? parts.join(', ') : '—';
}

function list(items, describe) {
  const shown = items.slice(0, MAX_LIST).map((item) => el('li', {}, describe(item)));
  if (items.length > MAX_LIST) shown.push(el('li', {}, `…and ${items.length - MAX_LIST} more.`));
  return el('ul', {}, shown);
}
