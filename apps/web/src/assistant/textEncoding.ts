// Recover reversible UTF-8 sequences that were decoded as Latin-1 or Windows-1252.
// This is an opt-in preview/repair, not a validator or a replacement for correct decoding.
const WINDOWS_1252_C1 = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';
const windowsByte = new Map(Array.from(WINDOWS_1252_C1, (character, index) => [character, 0x80 + index] as const));
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function sourceByte(character: string): number | undefined {
  const code = character.charCodeAt(0);
  return code <= 0xff ? code : windowsByte.get(character);
}

function repairPass(text: string): string {
  const runs: string[] = [];
  let copiedThrough = 0;
  for (let index = 0; index < text.length; index += 1) {
    const lead = sourceByte(text[index]);
    // Do not guess from ASCII or standalone accented letters; accept only a complete valid UTF-8 sequence.
    if (lead === undefined || lead < 0xc2 || lead > 0xf4) continue;
    const length = lead < 0xe0 ? 2 : lead < 0xf0 ? 3 : 4;
    if (index + length > text.length) continue;
    const bytes = [lead];
    for (let offset = 1; offset < length; offset += 1) {
      const byte = sourceByte(text[index + offset]);
      if (byte === undefined || byte < 0x80 || byte > 0xbf) break;
      bytes.push(byte);
    }
    if (bytes.length !== length) continue;
    try {
      const decoded = decoder.decode(Uint8Array.from(bytes));
      runs.push(text.slice(copiedThrough, index), decoded);
      copiedThrough = index + length;
      index += length - 1;
    } catch {
      // Invalid/overlong sequences and missing bytes remain untouched.
    }
  }
  if (runs.length === 0) return text;
  runs.push(text.slice(copiedThrough));
  return runs.join('');
}

export function repairTextEncoding(text: string): string {
  // Limit to two layers. U+FFFD and other already-lost bytes cannot be reconstructed.
  const once = repairPass(text);
  return once === text ? text : repairPass(once);
}
