/**
 * The texts commander writes on its own, in Spanish: the titles of the help («Uso:», «Opciones:»,
 * «Comandos:»…), the `[options]` and `[command]` of the usage line, and its usage errors (an unknown option,
 * a missing argument…). The rest of the help (descriptions, options, notes) is the CLI's own.
 */
import { Help } from 'commander';

const PLACEHOLDERS: [RegExp, string][] = [
  [/\[options\]/g, '[opciones]'],
  [/\[command\]/g, '[comando]'],
];

function placeholders(text: string): string {
  return PLACEHOLDERS.reduce((out, [from, to]) => out.replace(from, to), text);
}

const TITLES: Record<string, string> = {
  'Arguments:': 'Argumentos:',
  'Options:': 'Opciones:',
  'Global Options:': 'Opciones globales:',
  'Commands:': 'Comandos:',
};

const EXTRA_INFO: [RegExp, string][] = [
  [/\bchoices: /g, 'valores: '],
  [/\bdefault: /g, 'por defecto: '],
  [/\bpreset: /g, 'valor si se omite: '],
  [/\benv: /g, 'variable: '],
];

function extraInfo(text: string, base: string | undefined): string {
  if (!base || !text.startsWith(base)) return EXTRA_INFO.reduce((out, [from, to]) => out.replace(from, to), text);
  return base + EXTRA_INFO.reduce((out, [from, to]) => out.replace(from, to), text.slice(base.length));
}

/** The overrides of commander's {@link Help}, for `configureHelp`: every subcommand inherits them. */
export const HELP_ES: Partial<Help> = {
  commandUsage(this: Help, cmd) {
    return placeholders(Help.prototype.commandUsage.call(this, cmd));
  },
  subcommandTerm(this: Help, cmd) {
    return placeholders(Help.prototype.subcommandTerm.call(this, cmd));
  },
  optionDescription(this: Help, option) {
    return extraInfo(Help.prototype.optionDescription.call(this, option), option.description);
  },
  argumentDescription(this: Help, argument) {
    return extraInfo(Help.prototype.argumentDescription.call(this, argument), argument.description);
  },
  formatHelp(this: Help, cmd, helper) {
    const lines = Help.prototype.formatHelp.call(this, cmd, helper).split('\n');
    return lines
      .map((line, index) => {
        if (index === 0 && line.startsWith('Usage: ')) return `Uso: ${line.slice('Usage: '.length)}`;
        return Object.hasOwn(TITLES, line) ? (TITLES[line] as string) : line;
      })
      .join('\n');
  },
};

/** commander's usage errors (commander 12, lib/command.js and lib/suggestSimilar.js), in Spanish. */
const ERRORS: [RegExp, (...groups: string[]) => string][] = [
  [/^error: unknown option '(.*)'$/, (flag) => `error: la opción '${flag}' no existe`],
  [/^error: unknown command '(.*)'$/, (name) => `error: el comando '${name}' no existe`],
  [/^error: missing required argument '(.*)'$/, (name) => `error: falta el argumento obligatorio '${name}'`],
  [/^error: option '(.*)' argument missing$/, (flags) => `error: a la opción '${flags}' le falta su valor`],
  [/^error: required option '(.*)' not specified$/, (flags) => `error: falta la opción obligatoria '${flags}'`],
  [/^error: option '(.*)' argument '(.*)' is invalid\.$/, (flags, value) => `error: el valor '${value}' de la opción '${flags}' no es válido.`],
  [
    /^error: option '(.*)' value '(.*)' from env '(.*)' is invalid\.$/,
    (flags, value, env) => `error: el valor '${value}' de la variable '${env}' para la opción '${flags}' no es válido.`,
  ],
  [/^error: command-argument value '(.*)' is invalid for argument '(.*)'\.$/, (value, name) => `error: el valor '${value}' del argumento '${name}' no es válido.`],
  [/^error: (.*) cannot be used with (.*)$/, (a, b) => `error: ${a} no se puede usar con ${b}`],
  [
    /^error: too many arguments(?: for '(.*)')?\. Expected (\d+) arguments? but got (\d+)\.$/,
    (command, expected, got) =>
      `error: sobran argumentos${command ? ` para '${command}'` : ''}: se esperaba${expected === '1' ? '' : 'n'} ${expected} y llegaron ${got}.`,
  ],
  [/^\(Did you mean one of (.*)\?\)$/, (names) => `(¿Quisiste decir alguno de estos: ${names}?)`],
  [/^\(Did you mean (.*)\?\)$/, (name) => `(¿Quisiste decir ${name}?)`],
];

/** One error of commander, line by line, in Spanish; a line it does not know stays as it was. */
export function commanderErrorEs(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      for (const [pattern, replace] of ERRORS) {
        const match = pattern.exec(line);
        if (match) return replace(...match.slice(1).map((group) => group ?? ''));
      }
      return line;
    })
    .join('\n');
}
