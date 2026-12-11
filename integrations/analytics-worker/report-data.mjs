export function parseResults(output) {
  let value;
  try { value = JSON.parse(output); } catch { throw new Error('invalid-results'); }
  if (!Array.isArray(value) || value.length !== 1 || value[0]?.success !== true || !Array.isArray(value[0]?.results)) throw new Error('invalid-results');
  return value[0].results;
}
export function shapeReport(rows, days) {
  const report = { periodDays: days, metric: 'event counts and consented active browsers, not unique people; no cross-site deduplication', minimumDimensionCount: 5, dailyEvents: [], activeBrowsers: { daily: [], period: [], sample: 'consented page views with a browser identifier; legacy events excluded; firstObserved means first record within retained history, not a new person or first install; daily distinct counts must not be summed into period counts' }, dimensions: {} };
  const breakdowns = new Map();
  const visibleBrowsers = { daily: [], period: [] };
  const hasBrowserFilter = rows.some(row => row?.audience === 'include-ordinary');
  for (const row of rows) {
    if (!row || typeof row.group_name !== 'string' || typeof row.label !== 'string' || !Number.isSafeInteger(row.total) || row.total < 0) throw new Error('invalid-results');
    let target = report;
    if (row.deployment !== undefined && (row.deployment !== 'all' || row.site !== 'all')) {
      if (typeof row.deployment !== 'string' || typeof row.site !== 'string') throw new Error('invalid-results');
      if (row.total < report.minimumDimensionCount) continue;
      const key = JSON.stringify([row.deployment, row.site]);
      if (!breakdowns.has(key)) breakdowns.set(key, { deployment: row.deployment, site: row.site, dailyEvents: [], dimensions: {} });
      target = breakdowns.get(key);
    }
    if (row.group_name === 'daily') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(row.label) || typeof row.event !== 'string') throw new Error('invalid-results');
      target.dailyEvents.push({ day: row.label, event: row.event, count: row.total });
    } else if (['active_daily', 'active_period', 'active_first_observed', 'active_returning'].includes(row.group_name)) {
      if (typeof row.event !== 'string') throw new Error('invalid-results');
      const browsers = row.audience === 'ordinary' ? visibleBrowsers : report.activeBrowsers;
      const item = { site: row.event, count: row.total };
      if (row.group_name === 'active_daily') {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(row.label)) throw new Error('invalid-results');
        browsers.daily.push({ day: row.label, ...item });
      } else {
        let period = browsers.period.find(entry => entry.site === row.event);
        if (!period) { period = { site: row.event, count: 0, firstObserved: 0, returning: 0 }; browsers.period.push(period); }
        period[row.group_name === 'active_period' ? 'count' : row.group_name === 'active_first_observed' ? 'firstObserved' : 'returning'] = row.total;
      }
    } else if (row.total >= 5) {
      if (!Object.hasOwn(target.dimensions, row.group_name)) {
        Object.defineProperty(target.dimensions, row.group_name, { value: [], enumerable: true });
      }
      target.dimensions[row.group_name].push({ value: row.label, count: row.total });
    }
  }
  if (breakdowns.size) report.breakdowns = [...breakdowns.values()];
  report.activeBrowsers.period.sort((a, b) => a.site.localeCompare(b.site));
  if (hasBrowserFilter) {
    visibleBrowsers.period.sort((a, b) => a.site.localeCompare(b.site));
    report.ordinaryBrowsers = visibleBrowsers;
  }
  return report;
}
export function reportSQL(days, { detailed = false, registered = false, cutoffMinute } = {}) {
  if (![1, 7, 30, 90].includes(days)) throw new Error('usage');
  const dimensions = [
    ['country', 'page_view', 'country'],
    ...['device', 'browser', 'source', 'campaign'].map((key) => [key, 'page_view', `json_extract(properties,'$.${key}')`]),
    ['template', 'template_selected', "json_extract(properties,'$.template')"],
    ['preview_success', 'preview_finished', "CAST(json_extract(properties,'$.success') AS TEXT)"],
    ['preview_duration', 'preview_finished', "json_extract(properties,'$.duration')"],
    ['export_method', 'export_started', "json_extract(properties,'$.method')"],
    ['export_error', 'export_failed', "json_extract(properties,'$.code')"],
    ['offline_ready', 'offline_ready', "CAST(json_extract(properties,'$.ready') AS TEXT)"],
  ];
  if (detailed) dimensions.push(
    ...['os', 'language'].map(key => [key, 'page_view', `json_extract(properties,'$.${key}')`]),
    ['template_theme', 'template_selected', "json_extract(properties,'$.theme')"],
    ['preview_template', 'preview_finished', "json_extract(properties,'$.template')"],
    ['preview_length', 'preview_finished', "json_extract(properties,'$.length')"],
    ['export_failed_method', 'export_failed', "json_extract(properties,'$.method')"],
  );
  const entries = [
    "json_object('group_name','daily','label',day,'event',event)",
    ...dimensions.map(([name, event, expression]) => `CASE WHEN event='${event}' AND ${expression} IS NOT NULL THEN json_object('group_name','${name}','label',CAST(${expression} AS TEXT),'event',NULL) END`),
  ];
  if (detailed) {
    for (const field of ['site', 'deployment', 'version']) {
      entries.push(`json_object('group_name','${field}','label',${field},'event',NULL)`);
    }
  }
  if (cutoffMinute !== undefined && (typeof cutoffMinute !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/.test(cutoffMinute))) throw new Error('usage');
  const cutoff = cutoffMinute ? `'${cutoffMinute}'` : `strftime('%Y-%m-%dT%H:%M:00Z','now','-${days} days')`;
  const scopes = detailed ? `, scopes(by_deployment,by_site) AS (VALUES (0,0),(1,0),(0,1),(1,1))` : '';
  const scopeValues = detailed
    ? "CASE WHEN by_deployment THEN deployment ELSE 'all' END,CASE WHEN by_site THEN site ELSE 'all' END"
    : "'all','all'";
  const scopeJoin = detailed ? ' CROSS JOIN scopes' : '';
  const audienceJoin = registered ? ` CROSS JOIN json_each(CASE WHEN EXISTS (
    SELECT 1 FROM test_browsers r WHERE r.site=b.site AND r.visitor_id=b.visitor_id
  ) THEN json_array('all') ELSE json_array('all','ordinary') END) AS audiences` : '';
  const audience = registered ? 'audiences.value' : "'all'";
  const scopeResult = detailed ? ',deployment,site' : '';
  const audienceResult = registered ? ',audience' : '';
  const audiencesFlag = registered ? ` UNION ALL SELECT 'browser_filter','enabled',NULL${detailed ? ",'all','all'" : ''},'include-ordinary',0` : '';
  return `WITH recent AS MATERIALIZED (
    SELECT minute,event,version,deployment,properties,country,site,visitor_id
    FROM events WHERE minute >= ${cutoff} AND version<>'0.0.0-smoketest'
  )${scopes}, browser_days AS MATERIALIZED (
    SELECT site,visitor_id,substr(minute,1,10) AS day
    FROM recent WHERE event='page_view' AND visitor_id IS NOT NULL
    GROUP BY site,visitor_id,day
  ), browsers AS MATERIALIZED (
    SELECT site,visitor_id,CASE WHEN EXISTS (
      SELECT 1 FROM events AS earlier
      WHERE earlier.visitor_id=b.visitor_id AND earlier.site=b.site
        AND earlier.minute < ${cutoff} AND earlier.event='page_view' AND earlier.version<>'0.0.0-smoketest'
    ) THEN 'active_returning' ELSE 'active_first_observed' END AS period_group
    FROM (SELECT DISTINCT site,visitor_id FROM browser_days) AS b
  ), event_inputs AS MATERIALIZED (
    SELECT substr(minute,1,10) AS day,event,version,deployment,properties,country,site,count(*) AS weight
    FROM recent GROUP BY day,event,version,deployment,properties,country,site
  ), event_counts AS MATERIALIZED (
    SELECT json_extract(d.value,'$.group_name') AS group_name,json_extract(d.value,'$.label') AS label,
      json_extract(d.value,'$.event') AS counted_event,deployment,site,sum(weight) AS weight
    FROM event_inputs CROSS JOIN json_each(json_array(${entries.join(',')})) AS d
    WHERE d.value IS NOT NULL GROUP BY group_name,label,counted_event,deployment,site
  ), expanded(group_name,label,event,deployment,site,audience,visitor_id,weight) AS (
    SELECT group_name,label,counted_event,${scopeValues},'all',NULL,weight
    FROM event_counts${scopeJoin}
    UNION ALL
    SELECT json_extract(d.value,'$.group_name'),json_extract(d.value,'$.label'),b.site,
      'all','all',${audience},b.visitor_id,1
    FROM browsers AS b${audienceJoin} CROSS JOIN json_each(json_array(
      json_object('group_name','active_period','label','period'),
      json_object('group_name',b.period_group,'label','period')
    )) AS d
    UNION ALL
    SELECT 'active_daily',b.day,b.site,'all','all',${audience},b.visitor_id,1 FROM browser_days AS b${audienceJoin}
  )
  SELECT group_name,label,event${scopeResult}${audienceResult},
    CASE WHEN group_name LIKE 'active_%' THEN count(DISTINCT visitor_id) ELSE sum(weight) END AS total
  FROM expanded GROUP BY group_name,label,event,deployment,site,audience
  HAVING group_name LIKE 'active_%' OR (group_name='daily' AND deployment='all' AND site='all') OR sum(weight) >= 5${audiencesFlag}
  ORDER BY group_name,label,event;`;
}

export function makeReport(rows, days, { application, generatedAt }) {
  const report = shapeReport(rows, days);
  report.metadata = {
    application,
    source: 'Cloudflare D1',
    generatedAt,
    startDay: new Date(Date.parse(generatedAt) - days * 86_400_000).toISOString().slice(0, 10),
    endDay: generatedAt.slice(0, 10),
  };
  return report;
}
