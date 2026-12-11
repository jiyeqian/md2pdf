#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { parseResults, reportSQL, shapeReport } from './report-data.mjs';
export { parseResults, reportSQL, shapeReport } from './report-data.mjs';
const directory = path.dirname(fileURLToPath(import.meta.url));
export function parseOptions(args) {
  let days = 7; let local = false;
  for (let index = 0; index < args.length; index++) {
    if (args[index] === '--local') local = true;
    else if (args[index] === '--days' && ['1', '7', '30', '90'].includes(args[index + 1])) days = Number(args[++index]);
    else throw new Error('usage');
  }
  return { days, local };
}
export function main(args) {
  const { days, local } = parseOptions(args);
  const result = spawnSync('npx', ['--yes', 'wrangler@4', 'd1', 'execute', 'md2pdf-analytics', local ? '--local' : '--remote', '--json', '--command', reportSQL(days)], { cwd: directory, encoding: 'utf8', maxBuffer: 2 * 1024 * 1024, timeout: 120000 });
  if (result.error || result.status !== 0) throw new Error('query-failed');
  return shapeReport(parseResults(result.stdout), days);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.stdout.write(JSON.stringify(main(process.argv.slice(2)), null, 2) + '\n'); }
  catch (error) { process.stderr.write(error.message === 'usage' ? 'Usage: report.mjs [--days 1|7|30|90] [--local]\n' : 'Analytics report failed. Check Cloudflare authentication, database configuration and Wrangler availability.\n'); process.exitCode = 1; }
}
