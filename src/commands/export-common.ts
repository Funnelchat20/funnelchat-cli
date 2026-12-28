import type { Context } from '../context.js';
import type { CliError} from '../errors.js';
import { ExitCode } from '../errors.js';
import type { BaseState, ExportSession, Manifest } from '../export/session.js';
import { toCliError } from '../output.js';

/** A count for people, as Spanish writes it: `9999`, `10.000`. */
export function formatCount(n: number): string {
  return n.toLocaleString('es');
}

/** `1 contacto`, `2 contactos`: the count and the noun in singular or plural. */
export function countOf(n: number, singular: string, plural = `${singular}s`): string {
  return `${formatCount(n)} ${n === 1 ? singular : plural}`;
}

/** Publishes the manifest, deletes the state and prints the result. */
export function finishExport<S extends BaseState>(ctx: Context, session: ExportSession<S>, manifest: Manifest, summary: string): void {
  const entry = session.complete(manifest);
  ctx.out.result({ status: 'complete', output_dir: session.dir, manifest_file: entry, manifest }, () => [
    `Exportación completa: ${summary}.`,
    `Manifiesto: ${session.path(entry.path)} (sha256 ${entry.sha256})`,
    `Archivos: ${manifest.files.length} · llamadas a la API: ${formatCount(manifest.api_calls)}`,
  ]);
}

/** After an export started, any stop can be resumed from the last saved page: say how. */
export function withResumeHint(error: unknown, resumeCommand: string): CliError {
  const cliError = toCliError(error);
  if (cliError.exitCode === ExitCode.USAGE || cliError.exitCode === ExitCode.EXISTS) return cliError;
  const resume = `Lo exportado hasta la última página completa está guardado. Para seguir desde ahí:\n  ${resumeCommand}`;
  cliError.hint = cliError.hint ? `${cliError.hint}\n${resume}` : resume;
  cliError.details.resume_command = resumeCommand;
  return cliError;
}
