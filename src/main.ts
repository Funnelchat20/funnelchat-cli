/**
 * The commands of `funnelchat`. {@link run} takes everything from the outside world as arguments, so
 * tests run the real CLI with a fake `fetch`, fake streams and a temporary folder.
 */
import { Command, CommanderError, Option } from 'commander';
import { commanderErrorEs, HELP_ES } from './commander-es.js';
import type { Context as ContextType, GlobalOptions, Io } from './context.js';
import { Context } from './context.js';
import { asInterrupted, ExitCode } from './errors.js';
import { login, logout, profilesList, profilesUse, whoami } from './commands/account.js';
import { addApiCommands } from './commands/api.js';
import { collect, explicitOptions } from './commands/common.js';
import { connect, CONNECT_TIMEOUT_SECONDS, type ConnectFlags } from './commands/connect.js';
import { CONTACTS_FLAG_NAMES, contactsExport, type ContactsExportFlags } from './commands/contacts.js';
import { formatCount } from './commands/export-common.js';
import { CONVERSATIONS_FLAG_NAMES, conversationsExport, type ConversationsExportFlags, DEFAULT_PART_SIZE } from './commands/conversations.js';
import { groupsFollow, groupsList, type GroupsFlags } from './commands/groups.js';
import { macStatus } from './commands/mac.js';
import { numbersHealth, numbersList } from './commands/numbers.js';
import { send, SEND_TIMEOUT_SECONDS, type SendFlags } from './commands/send.js';
import { templatesList, type TemplatesListFlags } from './commands/templates.js';
import { VERSION } from './version.js';

const FIRST_USE_HELP = `
Primer uso:
  funnelchat login                                        pega tu clave; no se muestra
  funnelchat connect                                      abre el link y escanea el QR con WhatsApp
  funnelchat send 5491122334455 "Hola desde Funnelchat"   escribe sí y míralo avanzar: en cola, enviado, entregado, leído
`;

const EXIT_CODES_HELP = `
Códigos de salida:
  0    todo bien
  1    error inesperado
  2    uso incorrecto (opción o valor no válido), o algo que no se puede deshacer (también enviar un mensaje de
       WhatsApp) sin terminal para confirmarlo y sin --yes (código confirmation_required): no se envió nada
  3    sin clave, una clave que la API rechaza (401) o un permiso que falta (403)
  4    no existe en tu cuenta (404)
  5    un límite de la API que la CLI no espera (tope diario o un Retry-After largo): se puede reanudar
  6    error de la API o de la red, después de los reintentos; o falló el mensaje enviado (send)
  7    la salida ya existe: la CLI nunca sobrescribe un archivo
  8    ningún número se conectó a tiempo (connect)
  130  interrumpido con Ctrl+C: una exportación se puede reanudar

Variables de entorno:
  FUNNELCHAT_API_KEY     la clave (gana sobre el perfil guardado, salvo con --profile)
  FUNNELCHAT_PROFILE     el perfil que se usa
  FUNNELCHAT_BASE_URL    la URL base: --base-url gana sobre ella, y ella gana sobre la del perfil
  FUNNELCHAT_RATE        solicitudes por segundo
  FUNNELCHAT_CONFIG_DIR  dónde se guarda la configuración

Solo connect, send y groups follow cambian algo en tu cuenta, igual que las funciones de api que no son un
GET; los demás comandos solo leen. Una escritura se envía una vez y nunca se reintenta sola. send, y una
función de api que envía un mensaje de WhatsApp o que no se puede deshacer, piden confirmación antes (--yes la salta).`;

type Action = (ctx: ContextType, command: Command, ...args: unknown[]) => Promise<void> | void;

export async function run(argv: string[], io: Io): Promise<number> {
  let exitCode: number = ExitCode.OK;

  const output = {
    writeOut: (text: string) => io.stdout.write(text),
    writeErr: (text: string) => io.stderr.write(text),
    outputError: (text: string, write: (text: string) => void) => write(commanderErrorEs(text)),
  };
  const program = new Command('funnelchat');
  program
    .description(
      'Conecta un número de WhatsApp, envía un mensaje y mira cuándo lo leen, y sigue grupos, con la API pública de Funnelchat. También exporta conversaciones y contactos, revisa números, plantillas y MACs, y llama a cualquier función de la API (funnelchat api list).',
    )
    .configureHelp(HELP_ES)
    .version(VERSION, '-V, --version', 'Muestra la versión.')
    .helpOption('-h, --help', 'Muestra la ayuda.')
    .helpCommand('help [comando]', 'Muestra la ayuda de un comando.')
    .option('--profile <nombre>', 'Perfil de configuración que se usa.')
    .option('--base-url <url>', 'URL base de la API (https://api.funnelchat.com por defecto).')
    .option('--staging', 'Usa la API de staging (https://api-staging.funnelchat.com).')
    .option('--json', 'Salida en JSON, para scripts.')
    .option('-v, --verbose', 'Muestra cada solicitud a la API (nunca la clave).')
    .option('-q, --quiet', 'Sin mensajes de avance.')
    .option('--rate <solicitudes>', 'Solicitudes por segundo como máximo (1 por defecto).')
    .option('--max-wait <segundos>', 'Cuánto espera la CLI por su cuenta un Retry-After antes de detenerse (60 por defecto).')
    .addHelpText('after', FIRST_USE_HELP + EXIT_CODES_HELP)
    .showSuggestionAfterError(true)
    .exitOverride()
    .configureOutput(output);

  const action = (fn: Action) => async (...args: unknown[]) => {
    const command = args[args.length - 1] as Command;
    const ctx = new Context(io, command.optsWithGlobals() as GlobalOptions);
    try {
      await fn(ctx, command, ...args.slice(0, -1));
      exitCode = ExitCode.OK;
    } catch (error) {
      exitCode = ctx.out.error(io.signal?.aborted ? asInterrupted(error) : error);
    }
  };

  // --- account ---------------------------------------------------------------------------------
  program
    .command('login')
    .description('Guarda tu clave de API en un perfil (un archivo con permisos 0600). La lee del teclado sin mostrarla, o de la entrada estándar.')
    .option('--no-verify', 'No la comprueba con la API antes de guardarla.')
    .action(action((ctx, command) => login(ctx, command.opts())));

  program
    .command('logout')
    .description('Borra la clave guardada del perfil activo (o del de --profile).')
    .action(action((ctx) => logout(ctx)));

  program
    .command('whoami')
    .description('Muestra de qué cuenta es la clave, sin mostrar la clave.')
    .action(action((ctx) => whoami(ctx)));

  const profiles = program.command('profiles').description('Perfiles guardados.');
  profiles
    .command('list', { isDefault: true })
    .description('Lista los perfiles (nunca muestra las claves).')
    .action(action((ctx) => profilesList(ctx)));
  profiles
    .command('use')
    .argument('<nombre>', 'Perfil que se activa.')
    .description('Elige el perfil que se usa por defecto.')
    .action(action((ctx, _command, name) => profilesUse(ctx, name as string)));

  // --- first use: connect, send, groups ---------------------------------------------------------
  program
    .command('connect')
    .description('Crea un link para conectar un número de WhatsApp con código QR, lo muestra y espera hasta que el número se conecte. Con --device reconecta un número que ya tienes.')
    .option('--no-wait', 'Muestra el link y termina, sin esperar (para scripts y agentes).')
    .option('--timeout <segundos>', `Cuánto esperar al número (${CONNECT_TIMEOUT_SECONDS} por defecto).`)
    .addOption(new Option('--us-number').hideHelp())
    .option('--device <id>', 'Reconecta con un QR nuevo este número de tu cuenta, conectado por QR; nunca agrega un número.')
    .action(action((ctx, command) => connect(ctx, command.opts() as ConnectFlags)));

  program
    .command('send')
    .argument('<teléfono>', 'Teléfono con el código de país, por ejemplo 5491122334455.')
    .argument('<texto...>', 'El texto del mensaje (entre comillas, o en varias palabras).')
    .description('Envía un mensaje de texto a un teléfono, aunque todavía no sea un contacto, y muestra su estado en vivo: en cola, enviado, entregado, leído.')
    .option('--device <id>', 'Número desde el que se envía (por defecto, el único conectado).')
    .option('--timeout <segundos>', `Cuánto seguir el estado (${SEND_TIMEOUT_SECONDS} por defecto; 0 no lo sigue).`)
    .option('-y, --yes', 'No pide confirmación antes de enviar: sin terminal (un script, un agente) no se envía nada sin esta opción.')
    .action(action((ctx, command, phone, text) => send(ctx, phone as string, text as string[], command.opts() as SendFlags)));

  const groups = program.command('groups').description('Grupos de WhatsApp de un número conectado por QR.');
  groups
    .command('list', { isDefault: true })
    .description('Lista los grupos del número como los tiene WhatsApp, y cuáles sigues.')
    .option('--device <id>', 'Número cuyos grupos se listan (por defecto, el único conectado por QR).')
    .action(action((ctx, command) => groupsList(ctx, command.opts() as GroupsFlags)));
  groups
    .command('follow')
    .argument('<grupo>', 'El uid del grupo, como lo muestra `funnelchat groups`.')
    .description('Sigue un grupo: lo importa a tu cuenta, para que quién entra y quién sale llegue como eventos de webhook.')
    .option('--device <id>', 'Número en el que está el grupo (por defecto, el único conectado por QR).')
    .action(action((ctx, command, group) => groupsFollow(ctx, group as string, command.opts() as GroupsFlags)));

  // --- numbers ---------------------------------------------------------------------------------
  const numbers = program.command('numbers').description('Tus números de WhatsApp.');
  numbers
    .command('list')
    .description('Lista los números, con su conexión y lo que la CLI puede exportar o leer de cada uno.')
    .action(action((ctx) => numbersList(ctx)));
  numbers
    .command('health')
    .argument('[números...]', 'Ids de los números (por defecto, todos los oficiales).')
    .description('Salud, calidad, límite de mensajes y throughput de los números oficiales.')
    .action(action((ctx, _command, ids) => numbersHealth(ctx, (ids as string[]) ?? [])));

  // --- contacts --------------------------------------------------------------------------------
  const contacts = program.command('contacts').description('Contactos.');
  contacts
    .command('export')
    .description('Exporta los contactos con sus etiquetas y campos personalizados, en CSV o JSONL.')
    .option('-o, --output-dir <carpeta>', 'Carpeta nueva o vacía para la exportación (funnelchat-contacts-export-<fecha> por defecto).')
    .option('--format <formato>', 'csv (por defecto) o jsonl.')
    .option('--tag <id>', 'Solo contactos con esta etiqueta (se puede repetir o separar con comas).', collect)
    .option('--tag-mode <modo>', 'Con varios --tag: any (por defecto, alguna), all (todas) o exclude (ninguna).')
    .option('--created-from <fecha>', 'Creados desde esta fecha (AAAA-MM-DD, el día entero). Va con --created-to.')
    .option('--created-to <fecha>', 'Creados hasta esta fecha (AAAA-MM-DD, el día entero). Va con --created-from.')
    .option('--only-with-phone', 'Solo contactos a los que se les puede escribir.')
    .option('--no-tags', 'Sin etiquetas (una solicitud menos por contacto).')
    .option('--no-custom-fields', 'Sin campos personalizados (una solicitud menos por contacto).')
    .option('--resume', 'Reanuda una exportación interrumpida en --output-dir, desde la última página guardada.')
    .action(
      action((ctx, command) => contactsExport(ctx, command.opts() as ContactsExportFlags, explicitOptions(command, CONTACTS_FLAG_NAMES))),
    );

  // --- conversations ---------------------------------------------------------------------------
  const conversations = program.command('conversations').description('Conversaciones y sus mensajes.');
  conversations
    .command('export')
    .description('Exporta los mensajes de cada conversación en partes JSONL, con un manifiesto.')
    .option('-o, --output-dir <carpeta>', 'Carpeta nueva o vacía para la exportación (funnelchat-conversations-export-<fecha> por defecto).')
    .option('--contact <id>', 'Solo la conversación de este contacto (se puede repetir o separar con comas).', collect)
    .option('--device <id>', 'Solo las conversaciones de este número y, de ellas, solo sus mensajes.')
    .option('--since <fecha>', 'Conversaciones y mensajes creados o cambiados desde esta fecha (AAAA-MM-DD en UTC, o una fecha y hora con zona).')
    .option('--part-size <mensajes>', `Mensajes por parte (${formatCount(DEFAULT_PART_SIZE)} por defecto).`)
    .option('--resume', 'Reanuda una exportación interrumpida en --output-dir, desde el último cursor guardado.')
    .action(
      action((ctx, command) =>
        conversationsExport(ctx, command.opts() as ConversationsExportFlags, explicitOptions(command, CONVERSATIONS_FLAG_NAMES)),
      ),
    );

  // --- templates -------------------------------------------------------------------------------
  const templates = program.command('templates').description('Plantillas de WhatsApp.');
  templates
    .command('list')
    .description('Lista las plantillas, con su estado y su número.')
    .option('--device <id>', 'Solo las de este número.')
    .option('--status <estado>', 'APPROVED, PENDING, REJECTED, PAUSED, DISABLED…')
    .action(action((ctx, command) => templatesList(ctx, command.opts() as TemplatesListFlags)));

  // --- mac -------------------------------------------------------------------------------------
  const mac = program.command('mac').description('Contactos activos mensuales (MACs).');
  mac
    .command('status')
    .description('Cuántos MACs usaste en el período, el límite y cuántos quedan.')
    .action(action((ctx) => macStatus(ctx)));

  // --- api: every function of the spec ----------------------------------------------------------
  addApiCommands(program, action);

  for (const command of program.commands) {
    command.exitOverride().configureOutput(output);
    for (const sub of command.commands) {
      sub.exitOverride().configureOutput(output);
    }
  }

  try {
    await program.parseAsync(argv, { from: 'user' });
  } catch (error) {
    if (error instanceof CommanderError) {
      if (['commander.helpDisplayed', 'commander.version', 'commander.help'].includes(error.code)) return ExitCode.OK;
      if (error.code === 'commander.executeSubCommandAsync') return ExitCode.UNEXPECTED;
      return ExitCode.USAGE;
    }
    throw error;
  }
  return exitCode;
}
