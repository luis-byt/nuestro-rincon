# Nuestro Rincón ♡

Un rincón digital privado para dos: guardar recuerdos (notas, fotos, audios, vídeos y archivos), importar conversaciones de WhatsApp y hablar por un chat interno. Todo protegido con una cuenta y una clave para cada persona.

## Qué incluye

- **Acceso privado**: dos cuentas independientes (nombre + clave). Las claves se guardan cifradas con `scrypt` y las sesiones usan cookies `HttpOnly`.
- **Recuerdos**: notas de texto, fotos, audios, vídeos y archivos, con título, fecha, etiquetas, búsqueda y filtros. Visor integrado para fotos y vídeos.
- **Importador de WhatsApp**: sube el `.zip` que exporta WhatsApp (Android o iPhone) con o sin archivos multimedia. Se importan los mensajes, se separan por autor y fecha, y las fotos, audios, vídeos y documentos se muestran dentro de la conversación.
- **Chat interno**: mensajes en tiempo real (SSE) entre las dos cuentas, con historial paginado.
- **Diseño responsive**: pensado para usarse igual desde el ordenador o el móvil.

## Probar en local

Requisitos: **Node.js 22.13 o superior** (recomendado Node 26).

```bash
npm install
npm run setup   # crea las dos cuentas (pide nombre y clave)
npm start       # arranca en http://localhost:3000
```

También puedes crear las cuentas con variables de entorno (`USER1_NAME`, `USER1_PASSWORD`, `USER2_NAME`, `USER2_PASSWORD`) antes del primer arranque; copia `.env.example` a `.env` y cámbialas.

Los datos (base de datos SQLite `rincon.db` y archivos subidos) se guardan en `./data` (o en `DATA_DIR`).

Para comprobar que todo funciona (login, recuerdos, importación de WhatsApp y chat):

```bash
npm test
```

## Importar un chat de WhatsApp

1. En el móvil, abre la conversación en WhatsApp y elige **Exportar chat** (Android: menú ⋮ → Más → Exportar chat; iPhone: nombre del contacto → Exportar chat).
2. Elige **incluir archivos multimedia** si quieres fotos, audios y vídeos (el ZIP será más grande).
3. Pasa el `.zip` al ordenador y súbelo desde la pestaña **WhatsApp**.

Formatos de mensaje soportados: `[dd/mm/aaaa, hh:mm:ss] Nombre: texto` (y variantes con AM/PM y años de dos cifras), mensajes multilínea, mensajes de sistema y adjuntos `<Media omitted>` / `IMG-...jpg (file attached)`.

## Desplegar en internet

La app necesita un servidor con **disco persistente** (SQLite y archivos subidos). La opción recomendada, que **no pide tarjeta**, es **Railway Free**:

- Ejecuta el `Dockerfile` y da HTTPS automático.
- Incluye 5 $ de crédito al mes, 1 volumen persistente de 0,5 GB y una URL propia `https://…up.railway.app`.
- El servicio se duerme tras unos minutos de inactividad y despierta con la siguiente visita.
- En el plan Free no se puede usar dominio propio (DuckDNS incluido); el dominio propio requiere el plan Hobby de pago.
- Guía paso a paso: [`docs/despliegue-railway.md`](docs/despliegue-railway.md)

Ramas: `main` es producción (Railway despliega desde ahí) y `develop` es desarrollo. GitHub Actions ejecuta las pruebas en ambas.

### Alternativa: Docker Compose local o VPS propio

```bash
cp .env.example .env   # edita las cuentas y claves
docker compose up -d --build
```

Pon delante un proxy con HTTPS (Caddy, Nginx + Certbot o Cloudflare Tunnel) apuntando al puerto `3000`. Los datos quedan en `./data`. Si el VPS lo permite, también se puede desplegar en Oracle Cloud Always Free, pero Oracle pide tarjeta para verificar la cuenta.

### Alternativa: Render

Render solo sirve para producción si contratas un plan con **disco persistente** montado en `/app/data` (el plan gratuito borra los archivos en cada despliegue). El archivo `render.yaml` ya incluye el disco.

### Variables de entorno

| Variable | Para qué sirve | Por defecto |
| --- | --- | --- |
| `PORT` | Puerto HTTP | `3000` |
| `DATA_DIR` | Carpeta de base de datos y archivos | `./data` |
| `USER1_NAME`, `USER1_PASSWORD`, `USER1_COLOR` | Primera cuenta (solo se crea si no hay usuarios) | — |
| `USER2_NAME`, `USER2_PASSWORD`, `USER2_COLOR` | Segunda cuenta | — |
| `USERS_JSON` | Alternativa JSON a `USER1_*` / `USER2_*` | — |
| `SYNC_USER_PASSWORDS` | Con `1`, aplica al arrancar las claves de `USER*_PASSWORD` aunque las cuentas ya existan | — |
| `MAX_UPLOAD_MB` | Tamaño máximo por recuerdo | `150` |
| `SESSION_DAYS` | Duración de la sesión | `30` |

## Seguridad y copias de seguridad

- Usa claves largas y únicas para cada cuenta.
- Sirve siempre la app por **HTTPS** en internet (el hosting o el proxy lo aportan).
- Al iniciar sesión se limitan los intentos fallidos por IP (15 cada 15 minutos).
- Todos los archivos y mensajes se sirven solo con sesión iniciada.
- **Copia de seguridad**: guarda la carpeta `DATA_DIR` (contiene `rincon.db` y `uploads/`). Con la app parada, basta con copiar toda la carpeta.

## Estructura

```text
server/
  index.js      API HTTP, rutas de recuerdos, WhatsApp y chat (SSE)
  db.js         SQLite (node:sqlite) y esquema
  auth.js       Claves scrypt, sesiones, límites de acceso
  whatsapp.js   Parser del ZIP exportado por WhatsApp
  setup.js      Asistente para crear las dos cuentas
public/
  index.html    Interfaz
  styles.css    Estilos
  app.js        Lógica del cliente
docs/
  despliegue-railway.md   Guía de despliegue gratuito en Railway (sin tarjeta)
```
