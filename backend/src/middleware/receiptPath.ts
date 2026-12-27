/** Receipt tokens are bearer capabilities. Keep them out of logs and metric labels. */
export function redactReceiptPath(path: string): string {
  const match = /^((?:\/api)?\/pacts\/public-receipts)(\/[^?#]*)?(?:[?#].*)?$/i.exec(path);
  if (!match) return path;
  return match[1] + (match[2] !== undefined ? '/:token' : '');
}
