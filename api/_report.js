// Optional error reporting. Off unless ERROR_REPORT_URL (an https endpoint that accepts a JSON POST) is set in the
// environment; no vendor SDK or key lives in the repo. Reports carry no club codes, names or request bodies.
const clip = (v, n) => String(v == null ? '' : v).slice(0, n);
const MAX_REPORT_BATCH = 5;

// Strip query strings, fragments and share tokens (/b/<tok>, /l/<tok>, /r/<tok>) from any URL before logging.
export function cleanUrl(raw, max = 200) {
  return clip(String(raw || '').split(/[?#]/)[0].replace(/(\/(?:b|l|r)\/)[^/]+/g, '$1[token]'), max);
}

// Shape one report from untrusted input (the browser), a CSP/Reporting API violation, or a server Error.
// Pure, so it is tested without a network.
export function cleanReport(kind, raw = {}) {
  return {
    kind: kind === 'client' || kind === 'csp' ? kind : 'server',
    message: clip(raw.message, 500),
    stack: clip(raw.stack, 2000),
    source: cleanUrl(raw.source, 200), // never the query or share token: they can hold club codes or tokens
    line: Number.isFinite(+raw.line) ? +raw.line : 0,
    col: Number.isFinite(+raw.col) ? +raw.col : 0,
    page: cleanUrl(raw.page, 200),
    at: new Date().toISOString()
  };
}

function formatCspMessage(directive, disposition, blocked, sample) {
  const disp = disposition === 'report' ? ':report-only' : (disposition === 'enforce' ? ':enforce' : '');
  const cleanBlocked = cleanUrl(blocked, 160);
  // Trusted Types samples look like "Element innerHTML|<html snippet>": keep only the sink name before "|", never DOM/user text.
  const rawSample = String(sample || '');
  const sink = rawSample.includes('|') ? clip(rawSample.split('|')[0].trim(), 60) : '';
  return `[csp${disp}] ${clip(directive || 'csp', 80)}${cleanBlocked ? ' blocked=' + cleanBlocked : ''}${sink ? ' sink=' + sink : ''}`;
}

function fromReportingEntry(entry) {
  const b = entry && typeof entry.body === 'object' && entry.body ? entry.body : {};
  const directive = b.effectiveDirective || b.violatedDirective || (entry && entry.type) || 'csp';
  return {
    kind: 'csp',
    raw: {
      message: formatCspMessage(directive, b.disposition, b.blockedURL || b.blockedURI, b.sample || b.scriptSample),
      source: b.sourceFile || b.sourceURL || '',
      line: b.lineNumber ?? 0,
      col: b.columnNumber ?? 0,
      page: b.documentURL || (entry && entry.url) || ''
    }
  };
}

function fromLegacyCsp(b) {
  const directive = b['effective-directive'] || b['violated-directive'] || 'csp';
  return {
    kind: 'csp',
    raw: {
      message: formatCspMessage(directive, b.disposition, b['blocked-uri'], b['script-sample']),
      source: b['source-file'] || '',
      line: b['line-number'] ?? 0,
      col: b['column-number'] ?? 0,
      page: b['document-uri'] || ''
    }
  };
}

// Parse a POST /api/report payload into one or more { kind, raw } items.
// Supports Reporting API (application/reports+json), legacy CSP (application/csp-report), and client error JSON.
export function parseReports(body, contentType = '') {
  const ct = String(contentType || '').toLowerCase();
  if (Array.isArray(body)) {
    return body.filter(e => e && typeof e === 'object').slice(0, MAX_REPORT_BATCH).map(fromReportingEntry);
  }
  if (!body || typeof body !== 'object') return [];
  if (ct.includes('application/reports+json')) {
    return [fromReportingEntry(body)];
  }
  if (body['csp-report'] && typeof body['csp-report'] === 'object') {
    return [fromLegacyCsp(body['csp-report'])];
  }
  if (ct.includes('application/csp-report')) {
    return [fromLegacyCsp(body)];
  }
  return [{ kind: 'client', raw: body }];
}

export const reportingOn = () => /^https:\/\//.test(process.env.ERROR_REPORT_URL || '');

let sent = 0, windowStart = 0;
const MAX_PER_MINUTE = 30; // per server instance: a crash loop must not flood the endpoint

export async function reportError(kind, raw) {
  if (!reportingOn()) return false;
  const now = Date.now();
  if (now - windowStart > 60000) { windowStart = now; sent = 0; }
  if (++sent > MAX_PER_MINUTE) return false;
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 3000);
    await fetch(process.env.ERROR_REPORT_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cleanReport(kind, raw)), signal: ctl.signal });
    clearTimeout(t);
    return true;
  } catch { return false; } // reporting must never break a request
}
