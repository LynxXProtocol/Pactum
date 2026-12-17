/** Decode a 32-byte agreement hash without silently accepting invalid hex. */
export function hexToBytes(hexStr: string): Uint8Array {
  const cleanHex = hexStr.replace(/^0x/i, '');
  if (cleanHex.length !== 64) {
    throw new Error(`Invalid terms hash hex length: expected 64 hex characters (32 bytes), got ${cleanHex.length}`);
  }
  if (!/^[0-9a-f]+$/i.test(cleanHex)) {
    throw new Error('Invalid terms hash: expected hexadecimal characters');
  }
  return Uint8Array.from(cleanHex.match(/.{2}/g)!, (pair) => Number.parseInt(pair, 16));
}
