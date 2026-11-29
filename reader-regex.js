import { converter } from '/script.js';
import { extension_settings } from '/scripts/extensions.js';
import { getRegexScripts, regex_placement } from '/scripts/extensions/regex/engine.js';
import { applyV8RegexBatch } from '/scripts/tauri/regex/v8-regex-worker-client.js';
import { regexFromString } from '/scripts/utils.js';

export const READER_REGEX_UPLOADS_ID = 'reader-regex-uploads-v1';
export const READER_REGEX_SET_PREFIX = 'reader-regex-set:';
const identityToken = /{{\s*(char|user)\s*}}/gi;

function expandIdentity(text, identity, escape = value => value) {
  return text.replace(identityToken, (_, name) => escape(identity[name.toLowerCase()] ?? ''));
}

function escapePattern(value) {
  return value.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}

function resolvePattern(rule, identity) {
  const text = rule.substituteRegex
    ? expandIdentity(rule.findRegex, identity, rule.substituteRegex === 2 ? escapePattern : undefined)
    : rule.findRegex;
  return regexFromString(text);
}

function normalizeRule(rule) {
  if (!rule || typeof rule.findRegex !== 'string' || !rule.findRegex.trim() || typeof rule.replaceString !== 'string') {
    throw new Error('规则需包含查找正则和替换内容。');
  }
  const normalized = {
    id: String(rule.id ?? ''),
    scriptName: String(rule.scriptName ?? rule.name ?? '').trim() || '未命名正则',
    group: String(rule.group ?? '').trim(),
    findRegex: rule.findRegex,
    replaceString: rule.replaceString,
    trimStrings: Array.isArray(rule.trimStrings) ? rule.trimStrings.filter(text => typeof text === 'string') : [],
    placement: Array.isArray(rule.placement) ? rule.placement.map(Number).filter(Number.isInteger)
      : [regex_placement.USER_INPUT, regex_placement.AI_OUTPUT, regex_placement.SLASH_COMMAND],
    disabled: Boolean(rule.disabled),
    markdownOnly: Boolean(rule.markdownOnly),
    promptOnly: Boolean(rule.promptOnly),
    runOnEdit: Boolean(rule.runOnEdit),
    substituteRegex: [1, 2].includes(Number(rule.substituteRegex)) ? Number(rule.substituteRegex) : 0,
    minDepth: Number.isInteger(rule.minDepth) ? rule.minDepth : null,
    maxDepth: Number.isInteger(rule.maxDepth) ? rule.maxDepth : null,
  };
  if (!resolvePattern(normalized, { char: 'character', user: 'user' })) {
    throw new Error('「' + normalized.scriptName + '」的查找正则无效。');
  }
  return normalized;
}

export function normalizeReaderRules(rules) {
  if (!Array.isArray(rules)) throw new Error('未找到可读取的正则规则。');
  return rules.map((rule, index) => {
    try {
      return normalizeRule(rule);
    } catch (error) {
      error.ruleIndex = index;
      throw error;
    }
  });
}

export async function parseReaderRegexFile(file) {
  const data = JSON.parse(await file.text());
  const list = Array.isArray(data) ? data : data?.regex_scripts ?? data?.extensions?.regex_scripts ?? [data];
  return normalizeReaderRules(list);
}

export function captureReaderRules() {
  if (extension_settings.disabledExtensions?.includes('regex')) return [];
  return getRegexScripts({ allowedOnly: true }).flatMap(rule => {
    // ST has already applied generation-time replacements to the text in chat.
    if (!rule.markdownOnly || rule.disabled || !rule.findRegex) return [];
    try {
      return [normalizeRule(rule)];
    } catch {
      return [];
    }
  });
}

export async function makeReaderRuleSet(rules) {
  if (!rules.length) return null;
  const bytes = new TextEncoder().encode(JSON.stringify(rules));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const key = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  return { uuid: READER_REGEX_SET_PREFIX + key, rules };
}

function placementFor(role) {
  if (role === 'user') return regex_placement.USER_INPUT;
  if (role === 'assistant') return regex_placement.AI_OUTPUT;
  if (role === 'system' || role === 'unknown') return regex_placement.SLASH_COMMAND;
  return regex_placement.AI_OUTPUT;
}

export function excludeOverriddenReaderRules(rules, overrides) {
  if (!overrides.length) return rules;
  const ids = new Set(overrides.map(rule => rule.id).filter(Boolean));
  const identity = rule => JSON.stringify([rule.scriptName, rule.findRegex]);
  // ST assigns a fresh ID when a user imports a file into its own rule list.
  const names = new Set(overrides.map(identity));
  return rules.filter(rule => !ids.has(rule.id) && !names.has(identity(rule)));
}

export async function applyReaderRegex(text, captured, uploaded, { role, depth, char, user }) {
  const placement = placementFor(role);
  const identity = { char, user };
  const active = excludeOverriddenReaderRules(captured, uploaded).concat(uploaded);
  const portable = [];
  for (const [index, rule] of active.entries()) {
    if (rule.disabled || (rule.promptOnly && !rule.markdownOnly) || !rule.placement.includes(placement)) continue;
    if (Number.isInteger(depth) && ((rule.minDepth != null && rule.minDepth >= -1 && depth < rule.minDepth)
      || (rule.maxDepth != null && rule.maxDepth >= 0 && depth > rule.maxDepth))) continue;
    const regex = resolvePattern(rule, identity);
    if (!regex) continue;
    portable.push({
      scriptKey: 'reader:' + index,
      scriptName: rule.scriptName,
      allowSlow: false,
      pattern: regex.source,
      flags: regex.flags,
      replacement: expandIdentity(rule.replaceString, identity).replace(/{{match}}/gi, '$0'),
      trimStrings: rule.trimStrings.map(trim => expandIdentity(trim, identity)),
    });
  }
  if (!portable.length || !text) return text;
  const { tasks } = await applyV8RegexBatch([{ text, scripts: portable }]);
  return tasks[0].text;
}

const dialogue = /<style\b[^>]*>[\s\S]*?<\/style>|\x60\x60\x60[\s\S]*?\x60\x60\x60|~~~[\s\S]*?~~~|\x60[^\x60\n]*\x60|<[^>]+>|(".*?"|\u201c.*?\u201d|\u00ab.*?\u00bb|\u300c.*?\u300d|\u300e.*?\u300f|\uff02.*?\uff02)/gim;

export function formatReaderMarkdown(text) {
  return converter.makeHtml(text.replace(dialogue, (match, quote) => quote ? '<q>' + quote + '</q>' : match));
}
