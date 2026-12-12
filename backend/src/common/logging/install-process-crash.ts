import { installProcessCrashHandlers } from './process-crash';

/**
 * Side-effect entry for `main.ts` and the CLI commands (#301): imported
 * right after `reflect-metadata`, so the crash listener is in place before
 * the application's own modules are even loaded — a throw while one of them
 * is evaluated is reported through the redaction too. Idempotent.
 */
installProcessCrashHandlers();
