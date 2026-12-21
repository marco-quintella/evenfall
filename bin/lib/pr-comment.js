export const COMMENT_MARKER = '<!-- evenfall-gate -->';

export function buildPrComment({ project, commit, gate, scanId, baseUrl, url }) {
  const counts = gate.counts ?? { blocking: 0, new: 0, regressed: 0 };
  const findings = (gate.findings ?? []).slice(0, 20);
  const status = gate.passed ? 'passed' : 'failed';
  const lines = [
    COMMENT_MARKER,
    `## Evenfall gate ${status}`,
    '',
    `Project \`${project.slug ?? project.name ?? project}\` at commit \`${String(commit).slice(0, 12)}\`, fail-on \`${gate.failOn}\`.`,
    '',
    `Blocking: **${counts.blocking ?? 0}**, new: ${counts.new ?? 0}, regressed: ${counts.regressed ?? 0}.`,
  ];
  if (findings.length) {
    lines.push('', '| Status | Severity | Transition | Rule | Location | Title |', '| --- | --- | --- | --- | --- | --- |');
    for (const finding of findings) {
      const location = String(finding.filePath ?? finding.imageRef ?? finding.targetName ?? '').replace(/\|/g, '\\|');
      const title = String(finding.title ?? '').replace(/\|/g, '\\|');
      lines.push(`| ${finding.blocking ? 'blocking' : 'info'} | ${finding.severity} | ${finding.transition} | \`${finding.ruleId}\` | \`${location}\` | ${title} |`);
    }
  }
  const links = [];
  if (baseUrl && scanId && project.id) links.push(`[Open gate run](${String(baseUrl).replace(/\/+$/, '')}/#/projects/${project.id}/gates/${scanId})`);
  if (baseUrl && project.id) links.push(`[Gate policy](${String(baseUrl).replace(/\/+$/, '')}/#/projects/${project.id}/gate)`);
  if (links.length) lines.push('', links.join(' · '));
  lines.push('', 'CI scans are previews and do not persist findings. SARIF annotations stay in the Checks tab.');
  return lines.join('\n');
}

export async function upsertPrComment({
  token,
  repository,
  prNumber,
  body,
  apiUrl = process.env.GITHUB_API_URL ?? 'https://api.github.com',
  fetchImpl = fetch,
}) {
  if (!token || !repository || !prNumber) return { skipped: true };
  const base = String(apiUrl).replace(/\/+$/, '');
  const headers = {
    authorization: `Bearer ${token}`,
    accept: 'application/vnd.github+json',
    'content-type': 'application/json',
    'x-github-api-version': '2022-11-28',
  };
  const commentsRes = await fetchImpl(`${base}/repos/${repository}/issues/${prNumber}/comments?per_page=100`, { headers });
  if (!commentsRes.ok) throw new Error(`GitHub API list comments returned ${commentsRes.status}`);
  const comments = await commentsRes.json();
  const existing = Array.isArray(comments) ? comments.find((c) => typeof c.body === 'string' && c.body.includes(COMMENT_MARKER)) : null;
  const payload = JSON.stringify({ body });
  if (existing) {
    const res = await fetchImpl(`${base}/repos/${repository}/issues/comments/${existing.id}`, { method: 'PATCH', headers, body: payload });
    if (!res.ok) throw new Error(`GitHub API update comment returned ${res.status}`);
    const data = await res.json();
    return { action: 'updated', id: data.id };
  }
  const res = await fetchImpl(`${base}/repos/${repository}/issues/${prNumber}/comments`, { method: 'POST', headers, body: payload });
  if (!res.ok) throw new Error(`GitHub API create comment returned ${res.status}`);
  const data = await res.json();
  return { action: 'created', id: data.id };
}

export function prNumberFromEvent(eventPath, ref) {
  if (eventPath) {
    try {
      const event = JSON.parse(readEvent(eventPath));
      const number = event?.pull_request?.number ?? event?.issue?.number;
      if (Number.isInteger(number)) return number;
    } catch {
      // Fall through to the ref-based PR number.
    }
  }
  const match = String(ref ?? '').match(/^refs\/pull\/(\d+)\//);
  return match ? Number(match[1]) : null;
}

import { readFileSync } from 'node:fs';
function readEvent(eventPath) {
  return readFileSync(eventPath, 'utf8');
}
