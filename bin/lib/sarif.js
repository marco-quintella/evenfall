function sarifLevel(severity) {
  if (severity === 'critical' || severity === 'high') return 'error';
  if (severity === 'medium') return 'warning';
  return 'note';
}

export function buildSarif(gate, version) {
  const findings = Array.isArray(gate?.findings) ? gate.findings : [];
  const rules = [];
  const ruleIndex = new Map();
  for (const finding of findings) {
    const key = String(finding.ruleId || 'evenfall-finding');
    if (!ruleIndex.has(key)) {
      ruleIndex.set(key, rules.length);
      rules.push({
        id: key,
        name: key,
        shortDescription: { text: String(finding.title || key) },
        properties: { category: finding.category ?? 'security' },
      });
    }
  }
  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'Evenfall',
            version: String(version || '0.4.1'),
            informationUri: 'https://github.com/marco-quintella/evenfall',
            rules,
          },
        },
        results: findings.map((finding) => {
          const result = {
            ruleId: String(finding.ruleId || 'evenfall-finding'),
            ruleIndex: ruleIndex.get(String(finding.ruleId || 'evenfall-finding')),
            level: sarifLevel(String(finding.severity || 'medium')),
            message: {
              text: `${finding.transition === 'regressed' ? 'Regressed' : 'New'} ${finding.severity}: ${finding.title}`,
            },
            properties: {
              blocking: Boolean(finding.blocking),
              transition: finding.transition,
              category: finding.category,
              target: finding.targetName,
              fingerprint: finding.fingerprint,
              packageName: finding.packageName,
              packageVersion: finding.packageVersion,
              fixedVersion: finding.fixedVersion,
              cve: finding.cve,
              imageRef: finding.imageRef,
              imageDigest: finding.imageDigest,
            },
          };
          if (finding.filePath) {
            result.locations = [
              {
                physicalLocation: {
                  artifactLocation: { uri: String(finding.filePath).replace(/\\/g, '/') },
                  ...(Number.isInteger(finding.line) && finding.line > 0
                    ? { region: { startLine: finding.line } }
                    : {}),
                },
              },
            ];
          }
          return result;
        }),
      },
    ],
  };
}
