# Calendarios compartidos para quedadas

App web estática en español para organizar quedadas privadas de distintos tipos. Los participantes pueden iniciar sesión con Google o con correo y contraseña. Firestore guarda calendarios, miembros, invitaciones, disponibilidad, votos, el historial de selección, notificaciones privadas y un chat separado por calendario. El sitio se publica en Firebase Hosting; GitHub Actions procesa correos y notificaciones push sin Cloud Functions. Google Calendar se sincroniza desde el navegador al abrir la web.

## Estructura del frontend y CI

Firebase Hosting publica `public/`, que contiene la única versión desplegable del HTML, los estilos y los módulos JavaScript (`public/index.html`, `public/styles.css` y `public/scripts/`). El `index.html` de la raíz redirige a esa aplicación y los archivos raíz de estilos/scripts conservan puentes de compatibilidad; no contienen una segunda copia de la app. El workflow `CI` comprueba la sintaxis JavaScript y CSS, valida el HTML y el JSON de índices, revisa la sintaxis del script Python de avisos y carga las reglas en el emulador de Firestore.

## Acceso y permisos

- La primera pantalla permite iniciar sesión con Google o correo y contraseña, crear una cuenta y solicitar un enlace para restablecer la contraseña. Las cuentas con contraseña requieren un correo válido: ese correo es el identificador de acceso y el destino para recuperar la contraseña.
- Desde el icono del usuario se puede cambiar el nombre visible y añadir o actualizar la contraseña. Si se inició sesión con Google, se puede vincular una contraseña desde el perfil para entrar luego con cualquiera de los dos métodos.
- El perfil muestra el correo de la cuenta y permite solicitar la eliminación de la cuenta. Tras volver a autenticarse, queda desactivada durante 24 horas; al iniciar sesión dentro de ese plazo se puede reactivar. Si no se reactiva, el mantenimiento la elimina permanentemente junto con sus datos personales, participaciones y calendarios propios. Los miembros reciben un aviso al eliminarse esos calendarios. Los eventos ya creados en un Google Calendar externo no se borran.
- El nombre visible no cambia la cuenta ni su identificador de miembro. Se actualiza en las membresías y, si el usuario es propietario, también en el nombre que figura en sus calendarios.
- Cada calendario tiene su propio chat en tiempo real, visible únicamente para sus miembros. Puedes editar o eliminar tus mensajes y enviar mensajes directos a otros miembros del calendario. Propietarios y moderadores pueden destacar mensajes del grupo; seguirán visibles en la sección de destacados aunque salgan de los últimos 500 mensajes. Los mensajes admiten hasta 500 caracteres. No compartas datos privados: el chat no tiene límite de frecuencia en el servidor.
- Cada usuario ve los calendarios donde figura como miembro y puede crear uno nuevo.
- Los miembros pueden consultar hasta los últimos 500 mensajes del chat grupal y los últimos 500 mensajes directos al entrar. Las personas que llegan después del cierre pueden solicitar participar o votar tarde; un moderador debe aprobar la reapertura.
- Los miembros pueden adjuntar documentos pequeños de hasta 500 KB mediante Firestore, sin Firebase Storage ni servicios de pago. Se muestran imágenes/PDF y los demás archivos se pueden descargar. El propietario/moderador o el usuario que subió el archivo puede eliminarlo.
- Al crear el calendario se escoge el tipo: juegos de rol, comida, correr/deporte, bolera, planes varios o un tipo personalizado. También se elige periodicidad mensual, semanal, una vez o personalizada (duración configurable y fechas ajustables por ronda).
- El creador es el **propietario**. Puede modificar y eliminar el calendario para todos (también desde la lista, sin abrirlo), aprobar solicitudes de acceso, quitar miembros y otorgar el rol de **moderador**.
- Cualquier **miembro** puede invitar por correo a nuevos participantes; la persona invitada solicita acceso y solo el propietario o un moderador puede aprobarla. Solo propietarios y moderadores pueden invitar con el rol de moderador y gestionar miembros.
- Al eliminar un calendario, se quitan las membresías y cada participante recibe en la web el aviso «El calendario fue eliminado por un administrador». La solicitud de acceso por enlace se actualiza en tiempo real cuando se aprueba o rechaza.
- Las acciones que eliminan calendarios, miembros, documentos, mensajes o marcas piden confirmación y muestran el resultado.
- Los **participantes** pueden leer el calendario compartido, cambiar sus propias marcas e invitar a otras personas; cada marca muestra quién contestó.
- Para completar una invitación por correo hay que iniciar sesión con la cuenta del correo invitado y solicitar acceso. El propietario o un moderador debe aprobarlo; los enlaces compartidos también permiten solicitar acceso y nunca incorporan a alguien automáticamente.
- Para compartir un calendario por enlace o QR, el propietario o un moderador activa **Permitir solicitudes de acceso con enlace** en **Gestionar**; el cambio se aplica al instante sin guardar el resto de la configuración. Después cualquier participante puede copiar el enlace o generar un QR desde **Invitar**; el QR se crea en el navegador y lleva al formulario para solicitar acceso. Si estás probando en `localhost`, el QR solo abre esa dirección en el mismo ordenador: despliega la web antes de compartirlo con otras personas.
- Desde **Invitar**, cualquier participante puede registrar una invitación por correo, copiar el enlace activo o generar su QR. Al registrar el correo se abre además el gestor de correo para enviar el mensaje; GitHub Actions envía una copia automática mediante SMTP y evita repetirla.

Los calendarios son independientes entre sí. Las respuestas anteriores en las colecciones antiguas globales `rol_players` y `rol_availability` no se migran automáticamente; quedan intactas, pero la nueva app utiliza subcolecciones privadas bajo `calendars/{calendarId}`.

## Firebase gratuito y configuración

1. Abre [Firebase Console](https://console.firebase.google.com/) y usa el proyecto **configurador-rol** ya asociado al `firebaseConfig` de `public/scripts/firebase.js`. Conserva el plan **Spark**: no vincules facturación ni actualices a Blaze.
2. Crea una base Firestore en modo nativo si no existe. No dejes activas las reglas temporales del modo de prueba.
3. En **Authentication → Sign-in method**, habilita **Google** y **Correo electrónico/contraseña**. Configura la pantalla de consentimiento/datos de marca que solicite Google.
4. En **Authentication → Settings → Authorized domains**, incluye `configurador-rol.web.app`, `configurador-rol.firebaseapp.com` y el dominio local que uses al probar.
5. Publica reglas e índices desde la raíz del proyecto:

   ```bash
   firebase login
   firebase use configurador-rol
   firebase deploy --only firestore:rules,firestore:indexes
   ```

Las reglas de Firestore incluyen el chat por calendario, mensajes directos privados para sus participantes, la actualización del nombre visible del miembro y metadatos privados de eventos sincronizados con Google Calendar. Durante la eliminación de un calendario, el propietario obtiene permiso temporal para consultar y borrar esos mensajes directos; el permiso vence a los cinco minutos. Después de cambiar `firestore.rules`, vuelve a desplegarlas con `firebase deploy --only firestore:rules`. Para publicar cambios de la aplicación, despliega también Hosting con `firebase deploy --only hosting,firestore:rules`.

Si aparece `auth/operation-not-allowed` al añadir o cambiar una contraseña, habilita **Correo electrónico/contraseña** en **Authentication → Sign-in method**. Este proveedor está incluido en el flujo actual y no requiere Blaze ni Cloud Functions.

La consulta global de miembros necesita los índices `members` por `uid` y `email`. Están definidos en `firestore.indexes.json`; al cambiar el nombre visible se actualizan primero los calendarios conocidos y luego, si el índice está disponible, todas las membresías encontradas mediante `collectionGroup`.

La verificación en dos pasos y la carga de imágenes de perfil no están habilitadas. La autenticación multifactor integrada de Firebase requiere habilitar Identity Platform y puede generar costes; el proyecto no la activa para mantener el flujo actual sin requisitos de facturación. La foto que ya ofrece el proveedor Google se muestra automáticamente.

El frontend ya contiene exactamente la configuración Firebase solicitada. Esa configuración y la API key web son visibles en el navegador; no son una contraseña. Las reglas de [`firestore.rules`](./firestore.rules) aíslan las marcas por calendario y rol. Los índices para consultar invitaciones, mensajes directos e historial están en [`firestore.indexes.json`](./firestore.indexes.json).

## Rondas, plazos y selección de fechas

- Los calendarios mensuales de rol empiezan con una ronda del mes vigente. El moderador puede preparar la siguiente ronda cuando quiera; el resto puede recorrer las rondas existentes o consultar el histórico. Una ronda nueva no borra las anteriores.
- Al crear un calendario mensual o semanal se puede mantener el ciclo estándar (mes natural o lunes a domingo) o elegir otro ciclo. En mensual puede indicarse el día de inicio, por ejemplo el 10; en semanal puede elegirse el día de inicio, por ejemplo miércoles. El mantenimiento crea automáticamente la ronda siguiente y avisa a los miembros según su preferencia de avisos.
- En las periodicidades semanal, una vez y personalizada, el moderador crea cada ronda definiendo fechas de inicio/fin. La vista mensual muestra las fechas de esa ronda.
- Las fechas de las quedadas pueden cruzar varios meses. En **Una vez**, se elige un día concreto al crear el calendario. En **Personalizada**, se pueden registrar fechas sueltas, repetir cada X días o fijar un número de repeticiones.
- Cada participante puede cambiar sus marcas hasta el cierre. El moderador puede ajustar el cierre de cada ronda desde **Gestionar** o al crearla. Los campos se interpretan como UTC y la vista muestra el plazo y, si ya cerró, la hora efectiva de cierre tanto en UTC como en la zona local de cada persona.
- No se puede votar en días anteriores a hoy (UTC), aunque el periodo siga abierto o se reabra. Un propietario o moderador puede desbloquear fechas pasadas concretas desde **Gestionar**; el permiso se aplica a todos los participantes y se puede volver a bloquear sin borrar las marcas existentes.
- El plazo inicial se calcula con margen: mensual, cinco días antes del último día mostrado; semanal, un día antes; y una vez/personalizada, 12 horas si faltan menos de 24 horas, 1 día hasta 3 días, 2 días hasta 7, 3 hasta 14, 5 hasta 30 y 7 días si la antelación es mayor. El moderador puede editarlo desde **Gestionar**.
- Al llegar al cierre, si todas las personas han indicado que terminaron, la ronda se cierra. Si falta alguien, hay 24 horas de gracia; después se cierra y esas personas aparecen pendientes/tardías. El moderador puede cerrar la ronda antes.
- Al terminar el plazo, el día con mayor puntuación de disponibilidad (SÍ +2, CONDICIONES +1, NO −3) queda recomendado automáticamente como fecha final y se destaca en dorado, con un aviso sobre el calendario; si hay empate, se muestran y destacan todos los días empatados. Si no hay una puntuación favorable, no se elige un día automáticamente. El moderador puede proponer otra fecha o varias y añadir un motivo; todos los demás miembros, también los moderadores, pueden votar a favor o en contra (quien propone no vota). Por defecto, la mayoría de votos emitidos decide. También puede activar **Exigir que voten todos y estén todos a favor**: entonces nadie podrá aplicar la propuesta mientras falte algún voto y bastará un voto en contra para rechazarla.
- En las fechas que hayan recibido votos, los miembros pueden añadir un recordatorio compartido por persona. Cada cual puede editar o eliminar el suyo; propietarios y moderadores también pueden eliminar recordatorios. Los documentos siguen subiéndose en la sección compartida del calendario.
- Cada participante puede añadir las fechas finales de un calendario a su propio Google Calendar. Se crea un evento por fecha seleccionada; si el moderador cambia la selección, los eventos se actualizan o eliminan la próxima vez que esa persona abra la web con autorización vigente. La persona puede cancelar la sincronización desde la misma sección.
- En **Tu perfil → Avisos y sincronización** se pueden activar o desactivar el correo, la bandeja privada de la web y las notificaciones push, y elegir qué eventos recibir: cierre/resultados, cambios de fecha, solicitudes pendientes, decisiones sobre solicitudes y solicitudes tardías. GitHub Actions procesa el correo y las notificaciones push cada 30 minutos aproximadamente; una vez creado, el aviso aparece en tiempo real en la web.
- Una persona tardía puede pedir reapertura incluso mientras siga activa una reapertura limitada a otras personas. La solicitud avisa por correo a los moderadores y permite preparar la respuesta de forma provisional, visible solo para esa persona y los moderadores. Al aprobarla, el moderador puede reabrir para quien la solicitó o para todos los participantes y elegir una duración de 1 a 168 horas (24 por defecto); las aprobaciones durante una reapertura limitada se acumulan sin quitar el acceso de quienes ya estaban autorizados. Además, el moderador puede reabrir directamente un periodo cerrado para todos, con confirmación y duración configurable, sin crear una solicitud. Las respuestas provisionales se aplican; si se rechaza o vence la solicitud sin aprobar, se eliminan. El mantenimiento programado también limpia cualquier respuesta provisional que quede tras una revisión.

Propietarios y moderadores pueden habilitar días adyacentes para rondas mensuales desde **Gestionar**. El enlace compartido permite solicitar acceso, no abre el calendario: un propietario o moderador debe aprobar la solicitud.

## Publicar en Firebase Hosting

Instala Firebase CLI si no está instalado:

```bash
npm install -g firebase-tools
```

Desde la raíz del proyecto:

```bash
firebase login
firebase use configurador-rol
firebase deploy --only hosting
```

[`firebase.json`](./firebase.json) publica [`public/index.html`](./public/index.html). Firebase CLI te mostrará la dirección, normalmente `https://configurador-rol.web.app`. Para previsualizar:

```bash
firebase emulators:start --only hosting
```

## Correos con GitHub Actions, sin Cloud Functions

El workflow [`.github/workflows/rol_emails.yml`](./.github/workflows/rol_emails.yml) ejecuta [`scripts/notify_rol.py`](./scripts/notify_rol.py) para todos los calendarios y miembros:

- Recordatorios de rondas mensuales los días 1, 3 y 4 a las 09:00 UTC a miembros que aún no hayan completado su disponibilidad.
- Cada 30 minutos, cierra las rondas completadas al terminar su plazo, cierra las que agotan las 24 horas de gracia, avisa a los moderadores de solicitudes tardías y envía el resumen de cada cierre. Al confirmarse la selección final, manda también la fecha elegida.
- En ese mismo ciclo, avisa de nuevas solicitudes a propietarios/moderadores, comunica al solicitante si su solicitud se aprueba o rechaza y entrega notificaciones por correo/push. No accede a Google Calendar.
- El modo `results` permite enviar el resumen de la ronda mensual anterior manualmente o en la tarea programada del día 8, después del plazo y las 24 horas de gracia.

En Google Cloud Console, dentro del mismo proyecto:

1. Habilita **Cloud Firestore API**, **Firebase Cloud Messaging API** e **Identity Toolkit API**. La cuenta de servicio necesita **Cloud Datastore User** (`roles/datastore.user`), **Firebase Cloud Messaging Admin** (`roles/firebasecloudmessaging.admin`) y **Firebase Authentication Admin** (`roles/firebaseauth.admin`) para borrar usuarios vencidos. Guarda su clave JSON solo en los secretos de GitHub; no la subas al repositorio.
2. Para Google Calendar, habilita **Google Calendar API**, configura la pantalla de consentimiento y crea un cliente OAuth de tipo **Aplicación web**. En **Orígenes autorizados de JavaScript**, añade `https://configurador-rol.web.app`, `https://configurador-rol.firebaseapp.com` y los orígenes locales que uses al probar (por ejemplo, `http://localhost:5501`). Publica la aplicación para permitir el uso normal; si la dejas en pruebas, añade las cuentas de prueba autorizadas. No se necesita una URI de retorno.
3. En **Firebase Console → Configuración del proyecto → Cloud Messaging**, genera la clave de Web Push (VAPID).

Cada persona autoriza su propia cuenta mediante Google Identity Services en el navegador. La aplicación solicita solo el acceso `calendar.events`; el token temporal se conserva únicamente en memoria y no se guarda ningún token de acceso o de renovación en Firestore ni en GitHub. Google Calendar se actualiza al abrir la web y cuando cambian las fechas mientras la autorización siga vigente. Si Google requiere interacción de nuevo, la persona puede volver a autorizar desde su perfil. Cada evento usa los recordatorios predeterminados de Google Calendar.

En [`public/scripts/firebase.js`](./public/scripts/firebase.js), establece los valores públicos `googleCalendarOAuthClientId` y `firebaseVapidKey` con el ID del cliente OAuth web y la clave VAPID generados arriba. El ID de cliente y la clave VAPID son configuración pública. No hay un secreto OAuth de servidor ni un callback OAuth que configurar.

En GitHub, abre **Settings → Secrets and variables → Actions** y configura:

**Secrets**

- `FIRESTORE_SERVICE_ACCOUNT_JSON`: contenido JSON de la clave de la cuenta de servicio.
- `SMTP_USER`: cuenta Gmail remitente.
- `SMTP_PASS`: contraseña de aplicación (no la contraseña normal de Gmail; requiere verificación en dos pasos).

**Variables**

- `FIRESTORE_PROJECT_ID`: `configurador-rol` (valor predeterminado del script).
- `APP_URL`: `https://configurador-rol.web.app`.
- Opcionales: `SMTP_HOST` (predeterminado `smtp.gmail.com`) y `SMTP_PORT` (predeterminado `465`).

Prueba los avisos desde **Actions → Avisos de disponibilidad de rol → Run workflow** y elige `reminder`, `results` o `maintenance`. También puedes ejecutar localmente (requiere instalar `google-auth`):

El modo `maintenance`, que se ejecuta cada 30 minutos, borra las cuentas cuyo plazo reversible de 24 horas ya venció. Si falla el borrado en Authentication o Firestore, conserva el perfil pendiente para reintentarlo en la siguiente ejecución.

```bash
python -m pip install google-auth requests
python scripts/notify_rol.py --mode reminder
python scripts/notify_rol.py --mode results
python scripts/notify_rol.py --mode maintenance
```

Para probar otro mes: añade `--month YYYY-MM`. La clave de servicio puede leer los datos de todos los calendarios y enviar push; limita su uso a GitHub Actions. Gmail, Firebase Spark y GitHub Actions tienen cuotas gratuitas y límites sujetos a cambios. No guardes información sensible en los calendarios compartidos.
