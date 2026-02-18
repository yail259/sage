// Shim to register tsx hooks before loading the TypeScript bench worker.
import { register } from 'tsx/esm/api';
register();
await import('./diarize-bench-worker.ts');
