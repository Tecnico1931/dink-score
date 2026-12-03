// POST /api/report: accepts browser window.onerror / unhandledrejection JSON, Reporting API batches
// (application/reports+json), and legacy CSP reports (application/csp-report).
// Forwarded to ERROR_REPORT_URL when set (see api/_report.js); otherwise accepted and dropped. Never touches the database.
import { readBody, send, fail, clientIp } from './_db.js';
import { reportError, reportingOn, parseReports } from './_report.js';

const seen = new Map(); // address -> {n, t}: 10 reports per minute per address, per server instance
export default async function (req, res) {
  try {
    if (req.method !== 'POST') throw fail(405, 'Use POST.');
    if (!reportingOn()) { res.statusCode = 204; return res.end(); }
    const ip = clientIp(req), now = Date.now();
    const s = seen.get(ip) && now - seen.get(ip).t < 60000 ? seen.get(ip) : { n: 0, t: now };
    seen.set(ip, s);
    if (seen.size > 5000) seen.clear();
    if (++s.n > 10) { res.statusCode = 204; return res.end(); }
    const body = await readBody(req);
    const items = parseReports(body, (req.headers || {})['content-type']);
    for (const item of items) await reportError(item.kind, item.raw);
    res.statusCode = 204; res.end();
  } catch (err) { send(res, err.status || 500, { error: err.status ? err.message : 'Something went wrong.' }); }
}
