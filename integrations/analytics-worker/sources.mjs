import { makeReport, reportSQL } from './report-data.mjs';

// An application identifies the product. A source implements load() and
// returns an aggregate report, so provider credentials stay in the Worker.
export const applications = Object.freeze([
  { id: 'md2pdf', name: 'md2pdf', source: { type: 'cloudflare-d1', binding: 'DB' }, capabilities: ['browser-exclusions', 'md2pdf-events'] },
]);

const sources = new Map([
  ['cloudflare-d1', {
    async load({ env, application, days, generatedAt }) {
      const db = env[application.source.binding];
      if (!db) throw new Error('application-binding-required');
      const { results, meta } = await db.prepare(reportSQL(days, {
        detailed: true, registered: true, cutoffMinute: new Date(Date.parse(generatedAt) - days * 86400000).toISOString().slice(0, 16) + ":00Z",
      })).all();
      return {
        report: makeReport(results, days, { application: application.id, generatedAt }),
        rowsRead: meta?.rows_read ?? null,
      };
    },
  }],
]);

export function loadApplicationReport(application, options) {
  const source = sources.get(application.source.type);
  if (!source) throw new Error('unavailable-source');
  return source.load({ ...options, application });
}
