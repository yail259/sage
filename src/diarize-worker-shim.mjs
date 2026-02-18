// Shim to register tsx hooks before loading the TypeScript worker.
// Worker threads don't inherit the parent's --import tsx flag,
// so we must register manually before importing the .ts file.
import { register } from 'tsx/esm/api';
register();
await import('./diarize-worker.ts');
