import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const modulePath = '../../apps/web/src/assistant/textEncoding.ts';
let repairTextEncoding;
try { ({ repairTextEncoding } = await import(modulePath)); } catch (error) {
  if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
}
const fix = (text) => {
  assert.equal(typeof repairTextEncoding, 'function', 'encoding repair must exist');
  return repairTextEncoding(text);
};

const asLatin1 = (value) => Buffer.from(value, 'utf8').toString('latin1');
const asWindows1252 = (value) => new TextDecoder('windows-1252').decode(new TextEncoder().encode(value));

test('repairs Spanish UTF-8 text incorrectly decoded as Latin-1', () => {
  const original = 'Aquí tienes información: opción técnica, ¿cómo estás? ¡Sí!';
  assert.equal(fix(asLatin1(original)), original);
});

test('repairs Windows-1252 punctuation and typography', () => {
  const original = '“Español” — 19 € · canción…';
  assert.equal(fix(asWindows1252(original)), original);
});

test('preserves correctly decoded multilingual text, emoji and formatting', () => {
  const original = '¡Hola! São Paulo, NÃO, München, 漢字, العربية, 😀\n\n$123.45 & <tag>\t';
  assert.equal(fix(original), original);
});

test('repairs damaged runs while leaving healthy surrounding text untouched', () => {
  const original = 'English · ñ • 日本語 | ' + asLatin1('información') + '\n' + asWindows1252('¡Sí!') + ' | ✅';
  assert.equal(fix(original), 'English · ñ • 日本語 | información\n¡Sí! | ✅');
});

test('does not guess missing bytes or change malformed sequences', () => {
  const value = 'Incomplete Ã, Â alone, Ãx, â€ and replacement �';
  assert.equal(fix(value), value);
});

test('handles double encoding and a damaged emoji without corrupting healthy emoji', () => {
  const original = 'Música 🎵';
  assert.equal(fix(asWindows1252(asWindows1252(original)) + ' ✅'), original + ' ✅');
});

test('is idempotent for repaired readable text', () => {
  const once = fix(asLatin1('¡Mañana será un gran día!'));
  assert.equal(fix(once), once);
});

const page = () => readFileSync(new URL('../../apps/web/src/modules/intelligence/UnifiedAIChatPage.tsx', import.meta.url), 'utf8');
const css = () => readFileSync(new URL('../../apps/web/src/modules/intelligence/UnifiedAIChat.css', import.meta.url), 'utf8');

test('keeps draft repair explicit and independent of provider routing', () => {
  assert.match(page(), /const repairedPrompt = useMemo\(\(\) => repairTextEncoding\(prompt\)/);
  assert.match(page(), /repairedPrompt !== prompt/);
  assert.match(page(), /type="button"[\s\S]{0,300}onClick=\{\(\) => \{ setPrompt\(repairedPrompt\); promptRef.current\?\.focus\(\); \}\}/);
  assert.match(page(), /if \(!message \|\| busy \|\| !routeReady\) return;/);
});

test('offers an original-preserving message preview using explicit state', () => {
  assert.match(page(), /repairedSource === message.text/);
  assert.match(page(), /Show original characters/);
  assert.match(page(), /<MessageEncodingView message=\{message\} \/>/);
});

test('scope status title grid to its title, not the refresh and close controls', () => {
  assert.match(page(), /className="atlas-ai-status-panel-title"/);
  assert.match(css(), /\.atlas-ai-status-panel-title\{\s*display:grid;/);
  assert.doesNotMatch(css(), /\.atlas-ai-status-panel-head>div\{/);
  assert.match(css(), /\.atlas-ai-status-panel-actions\{\s*display:flex;/);
});
