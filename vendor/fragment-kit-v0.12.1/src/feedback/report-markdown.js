import { bytes as toBytes, formatBytes } from '../core/bytes.js';
import { isCID } from '../core/cid.js';

/** Report UTF-8 byte breakdown across sections so users and AI can prune intelligently. */
export function reportSizeBreakdown(report) {
  const sizeOf = value => value === undefined ? 0 : toBytes(JSON.stringify(value)).byteLength;
  const screenshots = (report.screenshots ?? []).map(s => ({ id: s.id, name: s.name, bytes: sizeOf(s), imageBytes: s.bytes ?? 0 }));
  const sections = {
    metadata: sizeOf({
      format: report.format, version: report.version, kind: report.kind, createdAt: report.createdAt, app: report.app,
      environment: report.environment, redactions: report.redactions,
    }),
    notes: sizeOf({ title: report.title, summary: report.summary, notes: report.notes, details: report.details }),
    document: sizeOf(report.document),
    logs: sizeOf(report.logs),
    screenshots: sizeOf(report.screenshots),
    qa: sizeOf(report.qa),
    extra: sizeOf(report.extra),
  };
  return { total: sizeOf(report), sections, screenshots };
}

/** Format a human- and agent-readable Markdown summary of a report bundle. */
export function formatReportMarkdown(report, { cid = null, contentBase = 'https://256t.us/', maxLogLines = 40, screenshotPaths = null } = {}) {
  const kindLabel = report.kind === 'feature' ? 'Feature Request' : 'Bug Report';
  const lines = [];
  lines.push(`# [${kindLabel}] ${report.title || 'Untitled report'}`);
  lines.push('');
  if (cid && isCID(cid)) {
    lines.push(`- **256t Report Bundle:** ${contentBase ?? 'https://256t.us/'}${cid}`);
    lines.push(`- **CID:** \`${cid}\``);
  }
  lines.push(`- **Type:** ${report.kind}`);
  lines.push(`- **Created:** ${report.createdAt}`);
  if (report.app?.name || report.app?.slug) {
    const appParts = [report.app.name || report.app.slug];
    if (report.app.appVersion) appParts.push(`app ${report.app.appVersion}`);
    if (report.app.kitVersion) appParts.push(`fragment-kit ${report.app.kitVersion}`);
    lines.push(`- **App:** ${appParts.join(' · ')}`);
  }
  if (report.app?.deployment) lines.push(`- **Deployment:** ${report.app.deployment}`);
  if (report.document?.included) {
    lines.push(`- **Document:** included (${report.document.bytes ?? 0} bytes${report.document.cid ? `, CID \`${report.document.cid}\`` : ''})`);
  }
  if (report.screenshots?.length) lines.push(`- **Screenshots:** ${report.screenshots.length}`);
  if (report.logs?.length) lines.push(`- **Console/Error logs:** ${report.logs.length} entries`);
  if (report.redactions?.count) lines.push(`- **Auto-redactions:** ${report.redactions.count} (${report.redactions.applied.join(', ')})`);

  if (report.summary) {
    lines.push('', '## Summary', '', report.summary);
  }
  if (report.notes) {
    lines.push('', '## Notes', '', report.notes);
  }
  if (report.details && Object.keys(report.details).length) {
    lines.push('', '## Details');
    const labels = {
      stepsToReproduce: 'Steps to reproduce',
      expected: 'Expected behavior',
      actual: 'Actual behavior',
      useCase: 'Use case',
      acceptanceCriteria: 'Acceptance criteria',
    };
    for (const [k, label] of Object.entries(labels)) {
      if (report.details[k]) lines.push('', `### ${label}`, '', report.details[k]);
    }
  }
  if (report.qa?.length) {
    lines.push('', '## Clarifying Q&A');
    for (const { question, answer } of report.qa) {
      lines.push('', `**Q:** ${question}`, `**A:** ${answer}`);
    }
  }
  if (report.environment && Object.keys(report.environment).length) {
    lines.push('', '## Environment', '');
    const env = report.environment;
    if (env.userAgent) lines.push(`- User-Agent: \`${env.userAgent}\``);
    if (env.platform) lines.push(`- Platform: ${env.platform}`);
    if (env.viewport) lines.push(`- Viewport: ${env.viewport.width ?? '?'}×${env.viewport.height ?? '?'} (dpr ${env.viewport.dpr ?? '?'})`);
    if (env.screen) lines.push(`- Screen: ${env.screen.width ?? '?'}×${env.screen.height ?? '?'}`);
    if (env.hardwareConcurrency || env.deviceMemory) {
      const hw = [
        env.hardwareConcurrency ? `${env.hardwareConcurrency} cores` : '', env.deviceMemory ? `${env.deviceMemory} GB RAM` : '',
      ].filter(Boolean).join(', ');
      lines.push(`- Device: ${hw}`);
    }
    if (env.colorScheme) lines.push(`- Color scheme: ${env.colorScheme}`);
    if (env.language) lines.push(`- Language: ${env.language}`);
    if (env.timezone) lines.push(`- Timezone: ${env.timezone}`);
    if (typeof env.online === 'boolean') lines.push(`- Online: ${env.online}`);
    if (typeof env.standalone === 'boolean') lines.push(`- Standalone PWA: ${env.standalone}`);
    if (env.serviceWorker) lines.push(`- Service worker: ${env.serviceWorker}`);
    if (typeof env.offlineReady === 'boolean') lines.push(`- Offline ready: ${env.offlineReady}`);
    if (env.storage) {
      lines.push(`- Storage estimate: ${env.storage.usage !== undefined
        ? formatBytes(env.storage.usage) : '?'} used / ${env.storage.quota !== undefined ? formatBytes(env.storage.quota) : '?'} quota`);
    }
    if (env.memory?.usedJSHeapSize !== undefined) {
      const mb = n => `${(n / 1024 / 1024).toFixed(1)} MiB`;
      lines.push(`- JS Heap: ${mb(env.memory.usedJSHeapSize)}${env.memory.totalJSHeapSize ? ` / ${mb(env.memory.totalJSHeapSize)}` : ''}`);
    }
    if (env.performance) {
      const p = env.performance;
      const parts = [
        p.navigationType ? `nav=${p.navigationType}` : '',
        p.domContentLoadedMs !== undefined ? `domReady=${p.domContentLoadedMs}ms` : '',
        p.loadMs !== undefined ? `load=${p.loadMs}ms` : '',
        p.uptimeMs !== undefined ? `uptime=${p.uptimeMs}ms` : '',
      ].filter(Boolean);
      if (parts.length) lines.push(`- Timing: ${parts.join(', ')}`);
    }
  }
  if (report.screenshots?.length) {
    lines.push('', '## Screenshots', '');
    report.screenshots.forEach((shot, i) => {
      const dims = shot.width && shot.height ? ` (${shot.width}×${shot.height}, ${shot.bytes} B)` : ` (${shot.bytes} B)`;
      const caption = shot.caption ? ` — ${shot.caption}` : '';
      if (screenshotPaths?.[i]) {
        lines.push(`![${shot.caption || shot.name}](${screenshotPaths[i]})`);
        lines.push(`*${shot.name}${dims}${caption}*`, '');
      } else {
        lines.push(`- ${shot.name}${dims}${caption}`);
      }
    });
  }
  if (report.logs?.length) {
    const shown = report.logs.slice(-maxLogLines);
    lines.push('', `## Console & Error Logs (${shown.length} of ${report.logs.length})`, '', '```text');
    for (const entry of shown) {
      const src = entry.source ? ` [${entry.source}]` : '';
      lines.push(`${entry.at} [${entry.level.toUpperCase()}]${src} ${entry.message}`);
    }
    lines.push('```');
  }
  if (report.extra !== undefined) {
    lines.push('', '## App Diagnostics', '', '```json', JSON.stringify(report.extra, null, 2), '```');
  }
  return lines.join('\n');
}
