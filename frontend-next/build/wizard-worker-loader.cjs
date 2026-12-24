// Vite's remote fetches a separately built worker across origins. In the Next host
// the worker is same-origin, so webpack can bundle the native worker directly.
module.exports = function transformWizardWorker(source) {
  source = source.replace(/import workerScriptUrl from '\.\.\/workers\/validation\.worker\.ts\?worker&url';/, '');
  const start = source.indexOf('    fetch(workerScriptUrl)');
  const end = source.indexOf('\n    return () => {', start);
  if (start < 0 || end < 0) throw new Error('Wizard worker integration needs updating');
  source = source.slice(0, start) + `
    const worker = new Worker(new URL('../workers/validation.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<ValidationResponse>) => {
      const callbacks = pendingMapRef.current.get(event.data.id);
      if (callbacks) {
        callbacks.resolve({ isValid: event.data.isValid, error: event.data.error });
        pendingMapRef.current.delete(event.data.id);
      }
    };
    worker.onerror = setupFailureFallback;
    workerRef.current = worker;
` + source.slice(end);
  return source;
};
