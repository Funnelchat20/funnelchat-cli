# @funnelchat-hq/cli

La CLI de Funnelchat. **Conecta un número de WhatsApp, envía un mensaje y mira cuándo lo leen**, en tres comandos, sin escribir código ni un webhook:

```bash
npm install --global @funnelchat-hq/cli

funnelchat login                                        # 1. pega tu clave de API; no se muestra
funnelchat connect                                      # 2. abre el link que muestra y escanea el QR con WhatsApp
funnelchat send 5491122334455 "Hola desde Funnelchat"   # 3. escribe sí y míralo avanzar: en cola → enviado → entregado → leído
```

```
Enviar a 5491122334455 desde Soporte (5491100000002): Hola desde Funnelchat
Sale por WhatsApp y no se puede deshacer. Escribe "sí" para continuar: sí
Enviando a 5491122334455 desde Soporte (5491100000002)…
  en cola
  enviado    a los 1 s
  entregado  a los 2 s
  leído      a los 14 s
Mensaje msg_Ac7Ku7iIZDXJTjVq0n1B2cD a 5491122334455: leído 14 s después de enviarlo.
```

El teléfono no tiene que ser un contacto todavía: el envío lo crea. Envíalo a tu propio teléfono para verlo llegar.

**¿Quieres probarla sin una cuenta?** El [sandbox](https://github.com/Funnelchat20/funnelchat-sandbox) imita la API en tu máquina, con dos números ya conectados, así que `send` necesita saber cuál usar:

```bash
npx @funnelchat-hq/sandbox                     # en otra terminal: escucha en http://127.0.0.1:4010
export FUNNELCHAT_API_KEY='1|fc_live_sandbox' FUNNELCHAT_BASE_URL=http://127.0.0.1:4010
funnelchat send 5491100000000 "¡Hola!" --device dev_Sandbox0QR0000000000000
```

**¿Se la vas a dar a un agente de IA?** Los agentes son buenos ejecutando comandos. Tres cosas los ayudan: `funnelchat api list --json` les da todas las funciones de la API para llamar ([Usarla desde un agente de IA](#usarla-desde-un-agente-de-ia)), `funnelchat connect --no-wait` muestra el link y termina enseguida (el agente te lo muestra, y `funnelchat numbers list` dice cuándo el número quedó conectado), y `--json` en cualquier comando da un solo documento JSON para leer.

**¿Ya tienes un número en Funnelchat?** Míralo primero con `funnelchat numbers list`. Si hay uno conectado, úsalo: `send` lo toma. Si está desconectado y se conecta por QR, `funnelchat connect --device <id>` reconecta ese mismo número, sin agregar otro. Si no tienes ninguno, conecta el tuyo por QR (`funnelchat connect`).

La misma clave también **sigue tus grupos de WhatsApp** (`funnelchat groups`), **exporta tus conversaciones y tus contactos** a archivos que puedes verificar, y revisa tus números, plantillas y MACs:

```bash
funnelchat groups                                       # los grupos de tu número, como los tiene WhatsApp
funnelchat contacts export --output-dir ./mis-contactos
funnelchat conversations export --since 2026-10-01 --output-dir ./octubre
```

Y **llama a cualquier otra función de la API**, de la spec que trae: `funnelchat api list` las lista por grupo, y `funnelchat api <función>` llama a una.

```bash
funnelchat api list difusiones                          # las funciones de difusiones
funnelchat api broadcast.index --perPage 50             # llama a una: la respuesta, en JSON
```

> **Desde 0.9.0 la CLI habla español**: errores, pistas, ayuda y confirmaciones. Los códigos de salida, los `code`, los comandos, las opciones, las variables de entorno y las llaves y valores de `--json` no cambiaron. Ver el [CHANGELOG](CHANGELOG.md).

> **Los ids son texto desde 0.5.0** (portal v0.7.0). Ver [Migrar a 0.5.0](#migrar-a-050).

> **Estado: v0.** La API pública está en v0 y puede cambiar. La CLI usa solo lo que publica el portal de desarrolladores, que es lo que una clave de API puede usar en producción ([De dónde sale la spec](#de-dónde-sale-la-spec)). La referencia de la API está en el [portal de desarrolladores](https://developers-portal.funnelchat.app/docs/).

## Qué hace y qué no hace

- **Solo escribe cuando se lo pides.** `connect` crea un link de conexión, `send` envía un mensaje (y crea el contacto si el teléfono es nuevo), `groups follow` importa un grupo a tu cuenta, y `funnelchat api` llama a la función que nombras, que escribe si no es un `GET`. Los demás comandos solo leen: cada llamada que hacen es un `GET`.
- **Lo que no se puede deshacer pide confirmación antes.** Una función de `funnelchat api` que borra o cancela te pide confirmarla, sea cual sea su método (`POST`, `PUT` o `DELETE`). Un mensaje de WhatsApp tampoco se puede deshacer: `send` y las funciones de `funnelchat api` que envían uno (a un teléfono, un contacto o un grupo, ahora o programado) también piden confirmación. Sin terminal, necesitan `--yes`; si no, no envían nada.
- **Una escritura se envía una vez.** La CLI nunca la repite sola; si la red falla a mitad de camino, avisa que la escritura puede haber llegado, para que lo revises antes de repetirla.
- **Exporta paginando la API pública**, porque la API no tiene una exportación del lado del servidor. Una cuenta grande tarda un rato: la CLI va a un ritmo bajo a propósito, para no hacer más lento tu panel.
- **Nunca guarda ni muestra tu clave** en ningún lugar, salvo en tu archivo de configuración si usas `funnelchat login`.

## Instalación

Necesitas Node 18 o posterior.

```bash
npm install --global @funnelchat-hq/cli
funnelchat --version
```

O sin instalarla: `npx @funnelchat-hq/cli --version`.

### Un ejemplo de exportación

```bash
funnelchat login                                   # pega tu clave; no se muestra
funnelchat whoami                                  # de qué cuenta es
funnelchat contacts export --output-dir ./mis-contactos
```

Deja `mis-contactos/contacts.csv` y `mis-contactos/manifest.json`, con el SHA-256 de cada archivo.

### Desde el código fuente

```bash
git clone https://github.com/Funnelchat20/funnelchat-cli.git
cd funnelchat-cli
npm install
npm run build
npm link            # deja el comando `funnelchat` disponible en tu terminal
```

Sin `npm link`, ejecuta `node dist/cli.js` en lugar de `funnelchat`.

## Autenticación

La CLI usa una clave de API de tu cuenta: `<id>|fc_live_...`, completa, como la muestra la pantalla **Desarrolladores** al crearla. Crear claves de API necesita el **Plan API** o el **Plan Zero** (la prueba gratuita, que se activa en el panel, en **Desarrolladores**); con cualquiera de los dos activo, **Desarrolladores** muestra **Crear clave**. El permiso que necesita cada comando:

| Comando | Permiso |
|---|---|
| `connect` | `accounts:operate` (Números de WhatsApp → Crear, conectar y borrar) y `accounts:read` para esperar al número; con `--device`, `accounts:read` siempre (para saber cómo se conecta el número) |
| `send` | `conversations:send`; a un teléfono que todavía no es un contacto, `conversations:write` (crea el contacto); `conversations:read` para seguir el estado; `accounts:read` para elegir el número sin `--device` |
| `groups` | `communities:read`; `accounts:read` sin `--device` |
| `groups follow` | `communities:operate` (Grupos y campañas → Administrar grupos); `accounts:read` sin `--device` |
| `contacts export`, `conversations export`, `templates`, `mac status` | `conversations:read` |
| `whoami`, `numbers` | `accounts:read` |
| `api <función>` | el que diga la función: `funnelchat api <función> --help`, o `permission` en `funnelchat api list --json` (`api list` en sí no hace ninguna llamada) |

Para el primer uso alcanza con una clave con **Números de WhatsApp** (ver y conectar) y **Contactos y conversaciones** (ver, editar y enviar).

Hay dos maneras de darle la clave:

**Con una variable de entorno**, para scripts y servidores:

```bash
export FUNNELCHAT_API_KEY='<id>|fc_live_...'   # entre comillas: lleva un |
funnelchat whoami
```

**Con `funnelchat login`**, que la guarda en tu archivo de configuración con permisos `0600` (solo tú puedes leerlo):

```bash
funnelchat login
# Pega tu clave de API de Funnelchat (no se muestra) y presiona Enter:
```

```
Clave guardada en el perfil "default" (/Users/ana/.config/funnelchat/config.json, permisos 0600).
Cuenta: Acme
```

Antes de guardarla, `login` la comprueba con `GET /api/v1/me`: si la API la rechaza, no se guarda. También la lee de la entrada estándar (`funnelchat login < clave.txt`). La CLI **nunca** toma la clave de una opción de la línea de comandos, para que no quede en el historial de tu shell.

**Qué clave usa.** Con `--profile`, la de ese perfil. Si no, `FUNNELCHAT_API_KEY`, si está definida. Si no, la del perfil activo (el último con el que ejecutaste `login`, o `FUNNELCHAT_PROFILE`).

**Perfiles.** Para varias cuentas o entornos:

```bash
funnelchat login --profile cliente-b
funnelchat login --profile sandbox --base-url http://127.0.0.1:4010
funnelchat profiles                 # lista los perfiles, nunca las claves
funnelchat profiles use cliente-b   # elige el activo
funnelchat --profile sandbox whoami
funnelchat logout --profile sandbox # borra la clave de ese perfil
```

**La URL base.** En este orden: `--base-url`, después `FUNNELCHAT_BASE_URL`, después la que se guardó con el perfil activo (`login` la guarda) y, si no, producción, `https://api.funnelchat.com`. Es así venga de donde venga la clave: una clave en `FUNNELCHAT_API_KEY` también va a la URL base del perfil activo, así que un perfil guardado contra el sandbox se queda en el sandbox. `--staging` usa `https://api-staging.funnelchat.com`. Siempre `https`: `http` solo se acepta para tu propia máquina, por ejemplo el [sandbox](https://github.com/Funnelchat20/funnelchat-sandbox):

```bash
FUNNELCHAT_API_KEY='1|fc_live_sandbox' funnelchat --base-url http://127.0.0.1:4010 contacts export
```

`funnelchat whoami` dice qué URL base y qué clave está usando.

**El archivo de configuración** está en `~/.config/funnelchat/config.json` (o en `$XDG_CONFIG_HOME/funnelchat/`, o en `%APPDATA%\funnelchat\` en Windows; `FUNNELCHAT_CONFIG_DIR` lo cambia). Si otros usuarios de tu máquina pueden leerlo, la CLI te avisa.

## Comandos

Todos los comandos aceptan `--json` para usarlos desde scripts y `--help` para ver todas sus opciones.

### `funnelchat connect`

Conecta un número de WhatsApp a tu cuenta con código QR. Crea un link de conexión (`POST /api/v1/connect-links` con `type: "qr"`), lo muestra y espera hasta que el número quede conectado. Con `--device <id>`, reconecta un número que ya tienes.

```bash
funnelchat connect
```

```
Abre este link, toca el botón y escanea el código QR con WhatsApp en el teléfono que estás conectando (Dispositivos vinculados → Vincular un dispositivo):

  https://…

Sirve una sola vez y vence el 2026-11-05T21:00:00+00:00; después de tocar el botón hay 10 minutos para escanear el QR.
Quien tenga el link puede conectar un número a tu cuenta: no lo compartas.

Esperando a que el número se conecte… (Ctrl+C para detener)
Conectado: Soporte (5491100000002), id dev_Ac7Ku7iIZDXJTjVq0n1B2cD.
Envía un primer mensaje: funnelchat send <teléfono> "Hola desde Funnelchat"
```

| Opción | Qué hace |
|---|---|
| `--no-wait` | Muestra el link y termina, sin esperar. Para scripts y agentes: después, `funnelchat numbers list` muestra cuándo el número quedó conectado. |
| `--timeout <segundos>` | Cuánto esperar al número. Por defecto, 900 (15 minutos). |
| `--device <id>` | Reconecta con un QR nuevo ese número de tu cuenta, conectado por QR. Nunca agrega un número. |

- **El link** es una página en el dominio de Funnelchat. Abrirla no lo usa; tocar su botón crea el número y muestra el QR, que se renueva cada 5 segundos. Trátalo como un secreto: llega solo en esta respuesta, y quien lo tenga puede conectar un número a tu cuenta.
- **Cómo se entera:** lista tus números antes de crear el link y después cada 5 segundos (`GET /api/v1/devices`), y se detiene en el primero que antes no estaba conectado. Cada listado cuenta para el tope diario de accounts (unas 180 llamadas en 15 minutos, de 10.000 por día).
- **Con `--json`**, el link va a stderr apenas existe, y stdout recibe un solo documento al final, con el link y el número.
- **Sin QR en la terminal:** la página muestra el QR que escanea WhatsApp.
- Si nadie escanea el QR dentro de los 10 minutos desde que se tocó el botón, el link falla y el número que creó se borra: vuelve a ejecutar `funnelchat connect`. Si la CLI deja de esperar antes (`--timeout`, código de salida `8`, o Ctrl+C), el link sigue sirviendo hasta que vence.

**Los números oficiales** (WhatsApp Cloud API) se conectan por Meta, y eso todavía no está disponible con un link: conéctalos o reconéctalos desde tu cuenta de Funnelchat. `--us-number`, que pedía un número de EE. UU. de Funnelchat, lo dice y no crea nada (código de salida `2`, `meta_connect_unavailable`).

**Reconectar un número** (`--device <id>`): el link lleva `device_id`, así que reconecta ese número y no ocupa un lugar nuevo.

```bash
funnelchat numbers list            # el id, y si está conectado
funnelchat connect --device dev_Ac7Ku7iIZDXJTjVq0n1B2cD
```

- **Solo un número conectado por QR** (`type: "qr"`). La CLI lista primero tus números para saber cómo se conecta, aun con `--no-wait`; uno oficial se detiene ahí, antes de crear nada (código de salida `2`, `meta_connect_unavailable`).
- **Ya conectado:** la CLI lo dice y no crea ningún link (código de salida `0`).
- **No es uno de tus números:** código de salida `4`, y no se crea ningún link.
- La espera termina cuando ese número queda conectado.

### `funnelchat send <teléfono> <texto>`

Envía un mensaje de texto a un teléfono y muestra su estado en vivo, hasta que queda leído (`read`), falla (`failed`) o se termina `--timeout`.

```bash
funnelchat send 5491122334455 "Hola desde Funnelchat"
funnelchat send "+54 9 11 2233-4455" "Hola" --device dev_Ac7Ku7iIZDXJTjVq0n1B2cD --timeout 300
```

| Opción | Qué hace |
|---|---|
| `--device <id>` | El número desde el que envía. Por defecto, el único número conectado de tu cuenta. Con varios, nunca elige uno: no envía nada y lista sus ids (código de salida `2`, `device_required`, y los números en `--json`). |
| `--timeout <segundos>` | Cuánto seguir el estado. Por defecto, 90. `0` envía y no lo sigue. |
| `-y`, `--yes` | Envía sin preguntar. Sin terminal (un script, un agente) no se envía nada sin esta opción. |

- **Pregunta antes de enviar:** muestra el teléfono, el número desde el que sale y el texto, y solo envía si escribes `sí` (también vale `si`, `s`, o `yes` y `y` como antes de la 0.9.0; cualquier otra respuesta no envía nada). Sin terminal y sin `--yes`, no se envía nada: código de salida `2`, `confirmation_required`, con `device_id` y `phone` en `--json` y una pista para agregar `--yes` al comando. El número se elige primero (es una lectura), así que `device_required` llega antes.
- **El teléfono**, con su código de país. Se quitan los espacios, guiones, puntos, paréntesis y un `+` al principio; un teléfono con espacios va entre comillas, para que llegue a la CLI como un solo argumento. No tiene que ser un contacto todavía: el envío lo crea (`POST /api/v1/message/send-message`, con `device_id`, `phone` y `text`).
- **El estado:** en cola (`queued`, todavía no salió), enviado (`sent`), entregado (`delivered`) y leído (`read`), o falló (`failed`) con el motivo. La CLI lo lee con `GET /api/v1/contacts/{contact}/messages/{message}`, 1 segundo después de cada cambio y después cada vez menos seguido (2 s, 4 s… hasta 10 s). Si el destinatario desactivó las confirmaciones de lectura, se queda en entregado. Con `--json` el estado va como lo da la API (`queued`, `sent`…).
- **Códigos de salida:** `0` cuando se lee, o cuando sigue en camino al terminar `--timeout`; `6` cuando falla (`code` `message_failed`, con el motivo en `--json`). Ctrl+C deja de seguirlo (`130`); el mensaje ya se envió.
- **En un número oficial** (WhatsApp Cloud API), el texto libre solo sale dentro de las 24 horas desde el último mensaje del contacto, así que el primer mensaje a un contacto nuevo tiene que ser una plantilla: la API responde `422 window_closed` y no se envía nada. Un número conectado por QR no tiene esa ventana.
- **Los rechazos dicen qué pasó con palabras simples,** y que no se envió nada cuando la API lo garantiza: `window_closed`, `recipient_mismatch`, `antiblock_*`, `device_unavailable`, `403` (el permiso que falta) y `429` (cuánto esperar). Un envío nunca se repite solo.
- **Con `--json`**, un documento con el mensaje, cada estado con los segundos que tardó, y `outcome`: `read`, `timeout`, `unknown` (el proveedor nunca lo confirmó: ya no va a cambiar) o `not_watched`.

### `funnelchat groups`

Los grupos de WhatsApp de un número conectado por QR, como los tiene WhatsApp, y cuáles sigues.

```bash
funnelchat groups
funnelchat groups --device dev_Ac7Ku7iIZDXJTjVq0n1B2cD
```

```
uid                         nombre         seguido
120363000000000001@g.us     Lanzamiento    sí
120363000000000002@g.us     Clientes VIP   no
```

- **En vivo:** `GET /api/v1/devices/{device}/groups` los lee de WhatsApp, y reutiliza la lista hasta por un minuto por número: un grupo recién creado puede tardar eso en aparecer.
- **El número:** `--device`, o el único número de tu cuenta conectado por QR.

### `funnelchat groups follow <grupo>`

Sigue un grupo: lo importa a tu cuenta, igual que importarlo desde el panel. Desde ese momento, quién entra y quién sale llega como los eventos de webhook `group_participant.joined` y `group_participant.left`.

```bash
funnelchat groups follow 120363000000000002@g.us
```

```
Ahora sigues "Clientes VIP" (120363000000000002@g.us).
Quién entra y quién sale llega como los eventos de webhook group_participant.joined y group_participant.left.
```

- `<grupo>` es el `uid` que muestra `funnelchat groups`. Un grupo que ya sigues lo dice, y nada cambia.
- **Solo números conectados por QR** (si no, `422 provider_unsupported`), y hasta 5 grupos por número por minuto (`429 import_rate_limited`). Si el número no es administrador del grupo, la CLI te avisa: puede seguirlo, pero no enviarle mensajes ni gestionarlo.
- `POST /api/v1/groups/{group}/import` con `device_id`; necesita `communities:operate` (Grupos y campañas → Administrar grupos).

### `funnelchat whoami`

De qué cuenta es la clave, sin mostrar la clave.

```bash
funnelchat whoami
```

```
Cuenta: Acme
  id 42 · rol owner · zona horaria America/Argentina/Buenos_Aires · idioma es
Clave: de la variable FUNNELCHAT_API_KEY (no se muestra)
URL base: https://api.funnelchat.com
```

Muestra solo estos campos de `GET /api/v1/me`: id, nombre, rol, zona horaria, idioma y los límites de números y de agentes. Con una clave de API esa ruta no trae el email ni el teléfono del dueño, ni un token de sesión, y un campo fuera de esa lista nunca se muestra, ni siquiera con `--json`.

### `funnelchat numbers list`

Tus números, con su conexión y lo que la CLI puede exportar o leer de cada uno. Sirve para elegir qué exportar.

```bash
funnelchat numbers list
```

```
id                           alias    número         conexión  conectado  salud      lo que lee la CLI
dev_ABsza6Ialu1BCUyPFZ8WJvV  Ventas   5491100000001  oficial   sí         AVAILABLE  contactos, conversaciones, plantillas, salud y límite
dev_Ac7Ku7iIZDXJTjVq0n1B2cD  Soporte  5491100000002  QR        sí         -          contactos, conversaciones
```

La CLI deduce «lo que lee la CLI» del tipo de conexión (`provider`): los números oficiales (WhatsApp Cloud API) tienen plantillas y salud; los de QR, no. Con `--json` va como `cli_capabilities`. El campo `capabilities` de cada número es otra cosa: lo que la API puede hacer con él (tipos de mensaje, grupos, los estados que informa), tal como lo devuelve `GET /api/v1/devices`.

### `funnelchat numbers health`

La salud de tus números oficiales: estado, calidad, límite diario de mensajes y throughput, del último dato que guardó Funnelchat (no consulta a Meta en ese momento).

```bash
funnelchat numbers health        # todos los números oficiales
funnelchat numbers health dev_ABsza6Ialu1BCUyPFZ8WJvV      # uno
```

```
id                           estado     calidad  límite   por día  throughput  actualizado                desactualizado
dev_ABsza6Ialu1BCUyPFZ8WJvV  AVAILABLE  GREEN    TIER_1K  1000     STANDARD    2026-10-16T10:00:00+00:00  no
```

### `funnelchat contacts export`

Todos tus contactos, con sus etiquetas y sus campos personalizados, en CSV (por defecto) o JSONL.

```bash
funnelchat contacts export --output-dir ./contactos
funnelchat contacts export --format jsonl --tag tag_Bq3Zr8LmN0xWc5VdYe7TgHa --created-from 2026-10-01 --created-to 2026-10-15 -o ./clientes-nuevos
```

```
Exportando contactos a /Users/ana/contactos
  contactos: 100 de 436
  …
Exportación completa: 436 contactos en /Users/ana/contactos/contacts.csv.
Manifiesto: /Users/ana/contactos/manifest.json (sha256 9f2c…)
```

| Opción | Qué hace |
|---|---|
| `-o`, `--output-dir <carpeta>` | Una carpeta nueva o vacía. Por defecto, `funnelchat-contacts-export-<fecha>`. |
| `--format csv\|jsonl` | CSV para planillas (por defecto) o JSONL, un contacto por línea como lo devuelve la API. |
| `--tag <id>` | Solo contactos con esa etiqueta. Se puede repetir (`--tag tag_Bq3Zr8LmN0xWc5VdYe7TgHa --tag tag_…`) o separar con comas. |
| `--tag-mode any\|all\|exclude` | Con varias etiquetas: alguna de ellas (`any`), todas (`all`) o ninguna (`exclude`). |
| `--created-from`, `--created-to` | Creados entre esas fechas (`AAAA-MM-DD`, los dos días enteros). Van juntas: la API necesita las dos. |
| `--only-with-phone` | Solo contactos a los que se les puede escribir. |
| `--no-tags`, `--no-custom-fields` | Sin etiquetas o sin campos: cada una ahorra una llamada por contacto. |
| `--resume` | Reanuda una exportación interrumpida. Ver [Reanudar](#reanudar). |

- **El CSV** tiene una columna por campo del contacto (`id`, `name`, `phone`, `email`, `whatsapp_id`, `country_code`, `created_at`, `lead_score`…), `tags` (los nombres, separados por `; `) y `tag_ids`, y una columna `custom_field:<nombre>` por cada campo personalizado de tu cuenta. Tiene BOM UTF-8 y fin de línea CRLF, para que Excel muestre bien las tildes.
- **A una celda que empieza con `=`, `+`, `-` o `@`** (y no es un número) se le antepone un `'`: tus contactos escriben sus propios nombres, y así tu planilla no los ejecuta como fórmulas.
- **Con etiquetas y campos tarda más:** el listado de contactos no los incluye, así que la CLI hace dos llamadas más por contacto. Al ritmo por defecto (1 por segundo), 1000 contactos con todo son unas 2010 llamadas, unos 35 minutos. Si no los necesitas, `--no-tags --no-custom-fields` lo baja a 10 llamadas.
- **El orden** es el del listado, por `id` ascendente. Los ids son opacos, así que la CLI no compara ninguno: una reanudación sigue desde la página guardada.

### `funnelchat conversations export`

Los mensajes de cada conversación (el historial de cada contacto), en partes JSONL, con `conversations.jsonl` y un manifiesto.

```bash
funnelchat conversations export --output-dir ./conversaciones
funnelchat conversations export --since 2026-10-01 -o ./octubre
funnelchat conversations export --contact ctc_ABsza6Ialu1BCUyPFZ8WJvV --contact ctc_AAOzYSKDiqHT4hWm9xLp3Qe -o ./dos-clientes
funnelchat conversations export --device dev_ABsza6Ialu1BCUyPFZ8WJvV --part-size 10000 -o ./ventas
```

```
Exportando conversaciones a /Users/ana/octubre
  conversaciones: 340
  conversación 1 de 340 (contacto ctc_ABsza6Ialu1BCUyPFZ8WJvV): 128 mensajes · total 128
  …
Exportación completa: 340 conversaciones y 21.450 mensajes en 1 parte, en /Users/ana/octubre.
```

| Opción | Qué hace |
|---|---|
| `-o`, `--output-dir <carpeta>` | Una carpeta nueva o vacía. Por defecto, `funnelchat-conversations-export-<fecha>`. |
| `--since <fecha>` | Conversaciones y mensajes **creados o cambiados** desde esa fecha. `AAAA-MM-DD` es desde las 00:00 UTC; también acepta una fecha y hora con zona (`2026-10-01T09:00:00-03:00`). |
| `--contact <id>` | Solo la conversación de ese contacto (el `id` de la API). Se puede repetir o separar con comas. |
| `--device <id>` | Solo las conversaciones de ese número y, de ellas, solo sus mensajes. |
| `--part-size <n>` | Mensajes por parte. Por defecto, 50.000. |
| `--resume` | Reanuda una exportación interrumpida. Ver [Reanudar](#reanudar). |

Lo que queda en la carpeta:

```
octubre/
├── conversations.jsonl     una conversación por línea, como la devuelve GET /api/v1/conversations
├── messages-00001.jsonl    un mensaje por línea, como lo devuelve GET /api/v1/contacts/{contactId}/messages
├── messages-00002.jsonl
└── manifest.json
```

- **El orden:** las conversaciones en el orden de `conversations.jsonl`, de la actividad más vieja a la más nueva; dentro de cada una, del mensaje más nuevo al más viejo (así los devuelve la API).
- **Una parte se cierra al final de una página**, así que puede pasarse de `--part-size` hasta en 100 mensajes.
- **`--since` filtra por fecha de modificación**, no por fecha de envío: también entra un mensaje viejo cuyo estado cambió después de esa fecha. La API no tiene un filtro «hasta».
- **`--device`** elige las conversaciones del lado de la API (`deviceId`); la CLI filtra los mensajes, porque la API no filtra los mensajes por número.
- **Si se borra un contacto** durante la exportación, se salta y se cuenta en el manifiesto (`vanished_contacts`).

### `funnelchat templates list`

Tus plantillas de WhatsApp, con su estado y su número.

```bash
funnelchat templates list --device dev_ABsza6Ialu1BCUyPFZ8WJvV --status APPROVED
```

```
id                           nombre      idioma  categoría  estado    número
tpl_Dk4Xt9PzQ2vLm8Rb5NcYw1S  bienvenida  es      UTILITY    APPROVED  dev_ABsza6Ialu1BCUyPFZ8WJvV
```

### `funnelchat mac status`

Cuántos contactos activos mensuales (MACs) usaste en el período, el límite y cuántos quedan. Si tu cuenta tiene control de MACs por contacto, también cuántos contactos quedaron inactivos: la API no deja enviarles mensajes con una clave (`429 mac_lockout_24h`).

```bash
funnelchat mac status
```

```
MACs en el período: 120 de 1000 (12 %) · quedan 880
  estado normal · control del tope activado
```

### `funnelchat api list [texto...]`

Todas las funciones de la API que conoce la CLI, que son las que publica el portal de desarrolladores (la spec que trae la CLI, `spec/funnelchat.json`): por categoría y grupo, como las muestra el portal en [Más funciones](https://developers-portal.funnelchat.app/docs/mas-funciones/), con su método, su ruta y lo que hacen. Con palabras, solo las funciones que las mencionan todas en su nombre, ruta, grupo, resumen o propósito; las tildes no importan (`numero` encuentra «número»). No hace ninguna llamada a la API.

```bash
funnelchat api list                  # todas
funnelchat api list difusiones       # solo las que mencionan difusiones
funnelchat api list --json           # nombre, método, ruta, resumen, propósito, grupo, permiso, si pide confirmación…
```

```
18 de 260 funciones mencionan "difusiones". Lo que recibe una: `funnelchat api <función> --help`.

Funciones de la plataforma · https://developers-portal.funnelchat.app/docs/mas-funciones/funnelchat/
  Automatizaciones
    contactAutomation.pause      POST    /api/v1/contacts/{contact}/pause              Pausar las automatizaciones de un contacto
  Difusiones
    broadcast.index              GET     /api/v1/broadcasts                            Ver tus difusiones
    broadcast.contacts           POST    /api/v1/broadcasts/contacts                   Buscar contactos para una difusión
    …
    broadcast.destroy            DELETE  /api/v1/broadcasts/{broadcast}                Borrar una difusión  (pide confirmación)
    …
```

Los nombres y los textos son los de la spec. El nombre es el `operationId` (`GET /api/v1/me`, la que no lo tiene, es `me.get`). La categoría es la de su grupo (`x-fc-categoria`), con el título y la página que le da el portal (`x-fc-categorias`): Primer uso, Funciones de WhatsApp y Funciones de la plataforma. En `funnelchat api <función> --help`, la descripción que da la spec de cada opción y campo va en su propia línea, debajo de la de la CLI.

### `funnelchat api <función>`

Llama a una función de `api list`. `funnelchat api <función> --help` dice lo que recibe, su permiso y, al final, un ejemplo.

```bash
funnelchat api broadcast.index --perPage 50 --orderBy created_at --orderByMethod desc
funnelchat api contact.show --contact ctc_ABsza6Ialu1BCUyPFZ8WJvV
funnelchat api message.sendMessage --field device_id=dev_ABsza6Ialu1BCUyPFZ8WJvV --field phone=5491122334455 --field text="Hola desde Funnelchat"
funnelchat api tag.store --body @etiqueta.json
funnelchat api device.destroy --device dev_ABsza6Ialu1BCUyPFZ8WJvV               # pide confirmación; con --yes, no
funnelchat api scheduledMessage.store --body @programado.json                    # programa un mensaje a grupos
funnelchat api campaign.status --campaign cmp_A6RMvAOjr0mHuLr08RpcwWu --field active=false   # pausa una campaña
```

- **Los parámetros de la ruta y de la query son opciones**, con el nombre que les da la spec: `--contact ctc_ABsza6Ialu1BCUyPFZ8WJvV`, `--perPage 50`. Uno que recibe varios valores se repite: `--status 1 --status 2`. Los de la ruta son obligatorios.
- **El cuerpo JSON** va campo por campo con `--field campo=valor` (se puede repetir), o entero con `--body`: JSON en línea, `@archivo.json` o `@-` (la entrada estándar); `--field` se suma a `--body`. Cada valor toma el tipo que la spec le da a su campo: `expires_in_minutes=60` es el número 60, `phone=5491122334455` es texto, `note=true` un booleano, `[…]` y `{…}` son JSON, y repetir un campo que recibe una lista arma la lista (`--field mentions=usr_ABsza6Ialu1BCUyPFZ8WJvV --field mentions=usr_Ac7Ku7iIZDXJTjVq0n1B2cD`). Un campo que el cuerpo no tiene detiene la llamada antes de enviar nada.
- **La respuesta se imprime en JSON**, como la devuelve la API. Una respuesta sin cuerpo (`204`) no imprime nada.
- **Un listado pagina** como dice la spec: `--page` o `--cursor` para una página, o `--all` para todas, en una sola lista JSON (pide la página más grande que permite la spec).
- **Una escritura** (una función que no es un `GET`) se envía una vez y nunca se reintenta, como las demás de la CLI.
- **Lo que no se puede deshacer pide confirmación antes**, sea cual sea su método. La spec lo marca con `x-fc-destructive: true`: 25 funciones, entre ellas borrar contactos (`contact.destroy`, un `POST`), etiquetas y campos personalizados, cancelar una difusión, la ejecución de un flujo o un mensaje programado, borrar una plantilla, un número, un webhook o una campaña, y vaciar la cola de mensajes de un número. Como red de seguridad, por si a la spec se le escapa una, también piden confirmación una función que se llama `.destroy…`, `.delete…` o `.cancel…`, un `DELETE` que la spec no marca de ninguna manera y un cuerpo con `all=true`. Y también las 9 funciones que envían un mensaje de WhatsApp, aunque la spec las marque como reversibles: `message.sendMessage`, `conversation.sendMessage`, `messageTemplate.send`, `contactCard.store`, `forwardMessage.store`, `whatsappFormSend.store`, `apiGroupAction.sendMessage` (a un grupo), `scheduledMessage.store` y `scheduledMessage.update` (con `send_option=now` sale al guardarse). La CLI te pide escribir `sí` (también vale `yes`); sin terminal (un script, un agente) no se envía nada salvo que agregues `--yes`: código de salida `2`, `confirmation_required`. Con `--body @-` en una de estas funciones, el JSON consume la entrada estándar: agrega `--yes` para autorizar la llamada, o usa `--body @archivo.json` para confirmar en la terminal. `funnelchat api list` muestra `(pide confirmación)` al lado de ellas.
- **Los errores** son como los de todos los comandos: el código de salida según el estado, y el `X-Request-Id` para citar.

El comando no tiene nada escrito para ninguna función en particular: se genera de la spec. Cuando cambia la spec de la CLI, `funnelchat api` lista y llama lo que trae la nueva.

## Usarla desde un agente de IA

Los agentes que trabajan en una terminal son buenos ejecutando comandos, y `funnelchat` les deja usar toda la API sin código ni un SDK:

1. **Encontrar la función**: `funnelchat api list <palabras> --json` da de cada función el nombre, el método, la ruta, para qué sirve, su grupo, su permiso y si pide confirmación. Sin palabras, todas.
2. **Saber lo que recibe**: `funnelchat api <función> --help` lista sus opciones y los campos de su cuerpo, con sus tipos, los obligatorios y los valores permitidos, y termina con un ejemplo.
3. **Llamarla**: `funnelchat --json api <función> --<parámetro> <valor> --field <campo>=<valor>`. La respuesta va a stdout en JSON; un error es un objeto JSON en stderr, con `code`, `exit_code`, `hint` y `request_id`.
4. **Confirmar antes de lo que no se puede deshacer.** Es la regla que un agente debería seguir de todos modos: preguntarle a la persona antes de enviar un mensaje, borrar o cancelar. Sin `--yes`, la CLI rechaza `send` y una función que envía un mensaje o que no se puede deshacer, y no envía nada (código de salida `2`, `confirmation_required`); el agente le muestra a la persona lo que va a hacer, y agrega `--yes` solo después de que la persona diga que sí.

No pegues la clave en el chat del agente: ejecuta `funnelchat login` tú, o define `FUNNELCHAT_API_KEY` en su entorno, con una clave que tenga solo los permisos que necesita el agente. Unas instrucciones como estas le alcanzan a un agente:

```
Para trabajar con Funnelchat, usa la CLI `funnelchat`; la clave ya está configurada.
- Busca funciones con `funnelchat api list <palabras> --json`, y lee `funnelchat api <función> --help` antes de llamar a una.
- Llámalas con `funnelchat --json api <función> …`.
- Una escritura se envía una vez: si falla con un error de red o un 5xx, revisa antes de repetirla.
- Nunca agregues --yes sin preguntarme antes.
- Decide por el código de salida y por `code`, no por el texto de los mensajes.
```

## Exportaciones

> **Datos personales.** Lo que exportas tiene datos personales de tus contactos: nombres, teléfonos y mensajes. Guárdalo en un lugar seguro, no lo compartas si no hace falta, y bórralo cuando ya no lo uses.

### Archivos que puedes verificar

- **Nada toma su nombre final hasta que está completo:** cada archivo se escribe como `<nombre>.part` y recién al final toma su nombre.
- **Un archivo nunca se sobrescribe:** la carpeta tiene que ser nueva o estar vacía, y el nombre final se toma de una manera que falla si alguien creó ese archivo mientras tanto.
- **El manifiesto** (`manifest.json`) dice qué se exportó, de dónde y cómo verificarlo. Nunca incluye tu clave.

```json
{
  "manifest_version": 1,
  "kind": "conversations",
  "generator": { "name": "@funnelchat-hq/cli", "version": "0.9.0" },
  "api": { "base_url": "https://api.funnelchat.com", "spec": { "source": "https://developers-portal.funnelchat.app/specs/funnelchat.json", "commit": null, "sha256": "a7b4807…" }, "routes": [ … ] },
  "started_at": "2026-10-16T12:00:00.000Z",
  "finished_at": "2026-10-16T12:41:10.000Z",
  "runs": 2,
  "api_calls": 1873,
  "options": { "contact_ids": [], "device_id": null, "since": "2026-10-01T00:00:00+00:00", "part_size": 50000 },
  "range": { "since": "2026-10-01T00:00:00+00:00", "until": null, "observed_first_message_time": "2026-10-01 08:12:44", "observed_last_message_time": "2026-10-16 11:58:02" },
  "counts": { "conversations": 340, "messages": 21450, "message_parts": 1, "vanished_contacts": 0 },
  "files": [
    { "path": "conversations.jsonl", "rows": 340, "bytes": 182044, "sha256": "…" },
    { "path": "messages-00001.jsonl", "rows": 21450, "bytes": 9811230, "sha256": "…" }
  ],
  "notes": [ "…" ]
}
```

Para verificar una parte:

```bash
shasum -a 256 octubre/messages-00001.jsonl    # en Linux: sha256sum
```

`runs` dice cuántas veces se ejecutó (1, más una por cada `--resume`), y `observed_*_message_time` es el campo `time` de los mensajes, como lo devuelve la API (sin zona horaria). `notes` son explicaciones para personas, en español.

### Reanudar

Si una exportación se interrumpe (Ctrl+C, la red, un límite de la API), lo exportado hasta la última página completa queda guardado y la CLI te dice cómo seguir:

```
error: No se pudo conectar con la API de Funnelchat (api.funnelchat.com).
  Revisa tu conexión y la URL base, y vuelve a intentarlo.
  Lo exportado hasta la última página completa está guardado. Para seguir desde ahí:
    funnelchat contacts export --output-dir ./contactos --resume
```

```bash
funnelchat contacts export --output-dir ./contactos --resume
```

- **No se repite ninguna fila:** el estado se guarda después de cada página, y al reanudar se descarta lo que se escribió después del último guardado.
- **Con `--resume` no hace falta repetir las opciones:** se usan las de la exportación original. Si pasas una distinta, la CLI no sigue (así nunca se mezclan dos exportaciones distintas en una carpeta). Reanúdala con la misma clave y la misma URL base.
- **El estado** está en `<carpeta>/.funnelchat-export.json` mientras la exportación no termina. Se borra al final.
- **Si se borran contactos durante la exportación**, paginar `GET /api/v1/contacts` por número de página puede saltarse algunos: compara `counts.contacts` con `counts.api_total_at_start` en el manifiesto.

## Cómo cuida la API

- **Ritmo bajo:** como mucho 1 llamada por segundo, reintentos incluidos. Cámbialo con `--rate` (mayor que 0 y hasta 10; `0.5` es una cada dos segundos) o `FUNNELCHAT_RATE`. Los límites por minuto de la API se cuentan por usuario y tu panel los comparte: súbelo con cuidado.
- **`429` y `503`:** la CLI espera exactamente lo que dice `Retry-After` y reintenta. Si pide más de 60 segundos (`--max-wait` lo cambia), se detiene con el código `5` y te dice cuándo se renueva.
- **Errores del servidor y de la red:** reintenta con espera exponencial (1 s, 2 s, 4 s… hasta 30 s), hasta 4 veces; también un `502 origin_unreachable` de la entrada de la API. **Solo reintenta las lecturas**: una escritura (`connect`, `send`, `groups follow`, o una función de `api` que no es un `GET`) se envía una vez, y un `429` en ella dice cuánto esperar. Un `500 edge_misconfigured` o `500 gate_misconfigured` no se reintenta: es un problema de configuración de nuestro lado y esperar no lo arregla.
- **Esperar sin apuro:** `connect` lista tus números cada 5 segundos; `send` lee el mensaje 1 segundo después de cada cambio y después cada vez menos seguido, hasta cada 10 segundos.
- **El tope diario:** accounts y communities permiten hasta 10.000 llamadas por día por clave, cada una por su lado; conversations no tiene tope diario. Las exportaciones de contactos y conversaciones y el mensaje de `send` usan solo conversations; `whoami`, `numbers`, `connect` y elegir el número sin `--device` usan accounts; `groups` usa communities. Con `funnelchat api`, el área es la de la función (`domain` en `funnelchat api list --json`). Si se alcanza el tope, la CLI se detiene con un mensaje claro y la hora en que se renueva, y la exportación se puede reanudar.

## Para scripts

**`--json`** en cualquier comando: el resultado va a stdout como un solo documento JSON; el avance y los avisos van a stderr. Un error es un objeto JSON en stderr:

```json
{"error":{"code":"daily_cap_exceeded","message":"Esta clave alcanzó el tope diario de llamadas a accounts. Se renueva en 8 h 30 min (a las 20:30 UTC del 2026-10-16).","hint":"Id de la solicitud (X-Request-Id): 3f6c1a52-8d0e-4b7a-9c1e-5a2b7d4e9f10. Cítalo, con la hora aproximada, si reportas esto a soporte.","exit_code":5,"status":429,"route":"GET /api/v1/devices","api_error":"daily_cap_exceeded","retry_after":30600,"request_id":"3f6c1a52-8d0e-4b7a-9c1e-5a2b7d4e9f10","resets_at":"2026-10-16T20:30:00.000Z"}}
```

**Decide por el código de salida y por `code`, no por el texto.** `message` y `hint` son para personas (en español desde la 0.9.0) y pueden cambiar de una versión a otra; las llaves del JSON, los `code`, los códigos de salida y los demás valores no cambian.

**El id de la solicitud.** Toda respuesta de la API trae `X-Request-Id`, también los errores. La CLI lo muestra en cada error que vino de la API (en `request_id` con `--json`) y en cada respuesta con `--verbose`. Si reportas un problema, cítalo junto con la hora aproximada: con ese id soporte encuentra la llamada. Un error de red no tiene id: la API nunca respondió.

**Otras opciones globales:** `-q`/`--quiet` (sin avance), `-v`/`--verbose` (cada solicitud a la API, con método, URL, estado, tiempo y `X-Request-Id`; nunca la clave).

**Los errores de la API.** Todo error de la API trae un código estable en `error` (el `code` de la CLI y, con `--json`, `api_error`) y un texto en `message`: `422 validation_failed` con los campos en `errors`, `404 not_found` (también para lo que es de otra cuenta: la API no dice si existe), `402 payment_required` cuando el pago de la cuenta o del workspace está vencido (no se reintenta: regularízalo en el panel), y `429 rate_limited` con `Retry-After`. La CLI también explica estos con palabras simples: `device_not_meta` y `device_not_ready` (necesita un número oficial, conectado a Meta), `unsupported_provider` (el número no permite ese cambio), `meta_error` (con el motivo de Meta), `502 provider_error` (el proveedor no respondió: una lectura se reintenta), `402 plan_cap_reached` (un tope de tu plan; no se hizo nada), `webhooks_limit_reached` (50 suscripciones por workspace) y `500 gate_misconfigured` (de nuestro lado: por favor, repórtalo).

La CLI le pide a la API sus mensajes en español (`Accept-Language: es`). La CLI nunca mete el `message` de la API dentro de su propia frase: cuando lo muestra, va entre comillas en su propia línea (`"…"`), y en `api_message` con `--json`.

### Códigos de salida

| Código | Qué pasó |
|---|---|
| `0` | Todo bien. |
| `1` | Un error inesperado. |
| `2` | Uso incorrecto: una opción o un valor no válido, o `--resume` con opciones distintas de las originales; `send`, o una función de `api` que envía un mensaje o que no se puede deshacer, sin confirmar (sin terminal, sin `--yes`: `confirmation_required`); `send` o `groups` sin `--device` y con varios números (`device_required`); o un link por Meta, que todavía no está disponible (`meta_connect_unavailable`). No se envió nada. |
| `3` | Sin clave, una clave que la API rechaza (`401`) o una clave sin el permiso que necesita la ruta (`403`). |
| `4` | No existe en tu cuenta, o es de otra cuenta (`404 not_found`); o la ruta no existe en la API (`404 route_not_found`). |
| `5` | Un límite de la API que la CLI no espera por su cuenta: el tope diario o un `Retry-After` largo. Se puede reanudar. |
| `6` | La API falló (`5xx`, `422`…) o no se pudo llegar a ella, después de los reintentos; el pago de la cuenta o del workspace está vencido (`402 payment_required`); o falló el mensaje que seguía `send`. |
| `7` | La salida ya existe: la CLI nunca sobrescribe un archivo. |
| `8` | `connect` esperó `--timeout` y ningún número se conectó. |
| `130` | Interrumpido con Ctrl+C, en cualquier momento (también mientras espera entre dos llamadas). Una exportación se puede reanudar. |

## Lo que la API todavía no permite

Los comandos con nombre usan solo rutas que existen en la spec pública (`spec/routes-used.json` las lista y la generación falla si falta una), y `funnelchat api` solo las operaciones de esa spec. Lo que buscamos y no está:

- **Una exportación del lado del servidor** (como tienen otras plataformas): por eso la CLI pagina.
- **Un listado de todos los mensajes de la cuenta:** solo existe el historial por contacto, así que la CLI recorre las conversaciones y pide el de cada una.
- **Un filtro «hasta»** en conversaciones y mensajes, o un filtro por fecha de envío: solo `updated_since`, por fecha de modificación.
- **Un filtro por número en los mensajes:** con `--device`, filtra la CLI.
- **Las etiquetas y los campos en el listado de contactos:** se piden contacto por contacto.
- **Un filtro de contactos por fecha de modificación,** para una exportación incremental de contactos: solo está la fecha de creación.
- **Métricas de mensajes de toda la cuenta** (enviados, entregados y leídos por día). Por plantilla ya están: `funnelchat api message.templateMetrics --template <id>` (lo que informa Meta, día por día, hasta 90 días).
- **Los datos de la propia clave** (su nombre y sus permisos): `whoami` muestra la cuenta, no la clave.

## Migrar a 0.5.0

La API pública pasó a **ids opacos**, con un corte directo y sin transición (portal v0.7.0). Todo id que era un entero ahora es texto con un prefijo por tipo: `ctc_ABsza6Ialu1BCUyPFZ8WJvV` es un contacto (un prefijo de 3 letras, `_`, y 23 caracteres base62). Un entero, o un id de otro tipo, responde como si no existiera (404). La página «Identificadores» del portal tiene la tabla de prefijos.

- **Comandos:** `--device` recibe un `dev_…`, `--contact` un `ctc_…` y `--tag` un `tag_…`; `numbers health` recibe `dev_…`. La CLI rechaza un entero o un id de otro tipo con el código de salida 2, antes de cualquier llamada. `funnelchat api` recibe los ids de la spec tal como son (`--contact ctc_…`).
- **Guárdalos como texto.** No los armes, no los conviertas a número y no los compares por orden: un id no significa nada más que «este». En tus scripts, léelos del JSON (`funnelchat --json numbers list`) y pásalos tal como llegaron.
- **Los archivos de una exportación tienen ids de texto** (`id`, `contact_id`, `device_id`, la columna `tag_ids` del CSV). No reanudes con 0.5.0 una exportación empezada con 0.4.x (su estado guardado tiene ids enteros): empiézala de nuevo.
- **Lo que no cambió:** el `uid` de un grupo, el `uuid` de una campaña, el `uid` de un mensaje, los ids de una WABA y `workspace_id`.

## De dónde sale la spec

`spec/funnelchat.json` es la spec que publica el portal de desarrolladores, <https://developers-portal.funnelchat.app/specs/funnelchat.json>, la del portal `v0.7.0-54-g5c9ed62` (sha256 `b98c53bd…`): las operaciones y eventos que muestra el portal, que según el portal son los que una clave de API puede usar en producción. Tiene 260 operaciones y 58 eventos de webhook, en tres categorías: Primer uso, Funciones de WhatsApp y Funciones de la plataforma. Cada operación dice con `x-fc-destructive` si se puede deshacer. No fecha las áreas de las que se arma (sus `x-fc-sources` no traen commit), así que `spec/procedencia.json` registra la URL, la versión del portal y el commit de cada área, tal como se declararon, y el `sha256` del archivo. Desde la v0.6.15 también declara, para cada ruta, los errores del formato común (ver [Para scripts](#para-scripts)).

Toda ruta, parámetro y campo del cuerpo que usan los comandos con nombre está en ella, también `GET /api/v1/me` de `login` y `whoami`: `spec/pending.json` queda vacío. El catálogo de `funnelchat api` (`src/generated/operations.ts`) se genera de ella, y solo de ella.

Antes de la 0.4.0 la CLI traía la spec completa del portal, que también tenía rutas cerradas a las claves. Con la publicada, 35 operaciones salieron del catálogo y entraron 23. Entre las que salieron: los `webhooks/endpoints` heredados, los logs de los números, `lead-score/events`, `extension-token`, los destinos de las alertas y los webhooks de campañas. Entre las que entraron: los formularios de WhatsApp, traer de Meta las plantillas de un número y agregar o quitar etiquetas en bloque. Ningún comando con nombre usaba ninguna de las que salieron.

## Desarrollo

```bash
npm install
npm test              # sin red, sin claves reales
npm run lint && npm run typecheck
npm run build
```

Para desarrollar necesitas Node 20.19 o posterior (por las herramientas de prueba); la CLI que construye funciona en Node 18.

**Las pruebas** usan respuestas simuladas, con las mismas formas que la API (páginas por número y por cursor). Cubren la paginación, la reanudación, los `429`, que la clave nunca aparezca en ninguna salida ni en ningún archivo, que no se sobrescriba ningún archivo, el SHA-256 del manifiesto, y el primer uso: `connect` esperando al número (también una reconexión), y `send` siguiendo el estado hasta que se lee; y `funnelchat api`: el listado, una lectura, una escritura con cuerpo y la confirmación de lo que no se puede deshacer, también por `POST`, y de lo que envía un mensaje, también con `send`. `test/spanish.test.ts` recorre la ayuda de todos los comandos y de todas las funciones de `funnelchat api`, los errores y los resultados, y falla si queda un texto propio de la CLI en inglés.

**De punta a punta contra el sandbox** ([funnelchat-sandbox](https://github.com/Funnelchat20/funnelchat-sandbox) 0.7.0 o posterior). Contra uno que ya está corriendo, en un puerto tuyo (primero lo reinicia, y ejecuta la CLI construida, `npm run build`, para Ctrl+C):

```bash
npx @funnelchat-hq/sandbox@0.7.0 --port 4220          # en otra terminal
FUNNELCHAT_SANDBOX_URL=http://127.0.0.1:4220 npm run test:e2e
```

O con una copia construida del sandbox, que la prueba levanta en el mismo proceso, en un puerto libre, sin tocar su repositorio: `FUNNELCHAT_SANDBOX_DIR=../funnelchat-sandbox npm run test:e2e`. Sin ninguna de las dos variables, `npm test` la salta.

**La spec.** Se copia y se regenera con un solo script, que registra de dónde vino en `spec/procedencia.json`, comprueba que existan cada ruta, cada parámetro y cada campo del cuerpo que usan los comandos con nombre, y escribe el catálogo de `funnelchat api` (`src/generated/operations.ts`: cada operación, con su categoría, grupo, parámetros, campos del cuerpo y `x-fc-destructive`). Una spec nueva es un catálogo nuevo, sin código que cambiar:

```bash
curl -sSfo funnelchat.json https://developers-portal.funnelchat.app/specs/funnelchat.json
npm run generate -- --spec funnelchat.json --expect-sha256 <hex> \
  --source url=https://developers-portal.funnelchat.app/specs/funnelchat.json \
  --source portal_version=<vX.Y.Z>                                             # una spec nueva
npm run generate                                                               # regenerar
npm run generate:check                                                         # ¿está al día?
```

Una spec descargada del portal no es un archivo de una copia de un repositorio, así que su copia dice de dónde vino en la línea de comandos: `--source url=…`, `--source portal_version=…` (la versión del portal, que la spec no trae), `--expect-sha256 <hex>` para rechazar un archivo que no es el anunciado y, para un archivo de una copia de otro repositorio, `--source repository=… --source branch=… --source commit=… --source path=…` y `--domain <área>=<sha>@<rama>@<snapshot_at>` por cada área. `spec/procedencia.json` marca esos campos como declarados. Nada más se toca a mano: una spec nueva es un catálogo nuevo, con sus categorías y grupos.

`spec/pending.json` es para una ruta que todavía no está en el snapshot; hoy está vacío. Cuando un snapshot nuevo trae una ruta de ahí, la generación dice que se puede borrar.

**Comprobaciones.** Cada pull request y cada push a `main` corren lint, tipos, pruebas y build en Node 20.19, 22 y 24, y ejecutan la CLI construida en Node 18 (`.github/workflows/ci.yml`).

**Publicar.** Empuja un tag `vX.Y.Z` sobre un commit de `main` que coincida con la versión de `package.json`; GitHub Actions corre lint, tipos y pruebas y la publica con Trusted Publishing de npm (`.github/workflows/publish.yml`). Un tag cuyo commit no está en `main` falla antes de publicar. Un tag de versión previa (`vX.Y.Z-rc.N`, `vX.Y.Z-beta.N`) se publica con el dist-tag `next` (`npm install @funnelchat-hq/cli@next`), nunca como la versión por defecto.

## Licencia

MIT. Ver [LICENSE](LICENSE).
