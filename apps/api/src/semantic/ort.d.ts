// onnxruntime-web ships types its package.json "exports" does not expose to NodeNext resolution: the runtime is
// used through the loose `Ort` type of embedder.ts.
declare module 'onnxruntime-web';
