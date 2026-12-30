'use strict';

// Shared helpers for deduplicating candidate review rules against an existing
// rules file. Used by the CodeRabbit and OCR learning scripts so both distill
// against the same duplicate definition.

function ruleKey(path, rule) {
  return `${String(path || '').trim().toLowerCase()}|${String(rule || '').trim().toLowerCase()}`;
}

function ruleTokens(rule) {
  return new Set(
    String(rule || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3)
  );
}

function isNearDuplicate(candidate, existingRule) {
  const samePath =
    String(candidate.path || '').trim().toLowerCase() ===
    String(existingRule.path || '').trim().toLowerCase();
  if (!samePath) return false;
  const a = ruleTokens(candidate.rule);
  const b = ruleTokens(existingRule.rule);
  if (a.size === 0 || b.size === 0) return false;
  let overlap = 0;
  for (const w of a) {
    if (b.has(w)) overlap += 1;
  }
  const union = a.size + b.size - overlap;
  return union > 0 && overlap / union >= 0.6;
}

// Filters a candidate rule list down to the entries no existing rule already
// covers, updating `ocrConfig.rules`-shaped state as it goes so repeated calls
// against the same config stay duplicate-free.
function newRules(candidates, ocrConfig) {
  const existing = new Set(ocrConfig.rules.map((r) => ruleKey(r.path, r.rule)));
  const seen = [...ocrConfig.rules];
  const fresh = [];
  for (const candidate of candidates) {
    const key = ruleKey(candidate.path, candidate.rule);
    if (existing.has(key)) continue;
    if (seen.some((prev) => isNearDuplicate(candidate, prev))) continue;
    existing.add(key);
    seen.push(candidate);
    fresh.push(candidate);
  }
  return fresh;
}

module.exports = { ruleKey, ruleTokens, isNearDuplicate, newRules };
