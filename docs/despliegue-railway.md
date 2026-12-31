# Despliegue en Railway Free (sin tarjeta)

Railway tiene un plan **Free** que no pide tarjeta y que encaja con esta app sin cambiar el código: ejecuta el `Dockerfile`, da HTTPS automático y permite un volumen persistente donde viven SQLite y los archivos subidos.

## Lo que incluye Railway Free

- **0 €** y **sin tarjeta**.
- **5 $ de crédito al mes** para CPU, RAM, tráfico y volumen. Al empezar hay además una prueba de 30 días con más margen.
- **1 proyecto** con hasta 3 servicios; cada servicio puede usar hasta 1 vCPU y 0,5 GB de RAM.
- **1 volumen de 0,5 GB** (para `rincon.db` y `uploads/`) y **1 bucket de 10 GB** opcional para cuando haya muchos archivos.
- Una URL HTTPS propia del tipo `https://nuestro-rincon.up.railway.app`.
- El servicio **se duerme** a los 5–10 minutos sin tráfico saliente y despierta con la siguiente visita.

### Límites que conviene conocer

- En el plan Free, los servicios de contenedor **no admiten dominio propio** (DuckDNS tampoco): la dirección será la de Railway. El dominio propio es del plan Hobby (5 $/mes, con tarjeta).
- Al despertar de la siesta, la primera petición puede tardar unos segundos o devolver un 502 puntual; basta con recargar.
- Con el volumen de 0,5 GB hay espacio de sobra para el uso actual (la base de datos y los archivos rondan los 7 MB), pero si se llena de fotos y vídeos habrá que pasar los archivos al bucket de 10 GB o limpiar contenido.
- Si se agota el crédito mensual, el servicio se pausa hasta el siguiente ciclo; los datos del volumen se conservan.

## 1. Crear el proyecto en Railway

1. Entra en <https://railway.com> e inicia sesión con **GitHub** (cuenta `luis-byt`). No hace falta tarjeta.
2. **New Project → Deploy from GitHub repo** y elige `luis-byt/nuestro-rincon`. Si Railway pide instalar su app de GitHub, dale acceso solo a ese repositorio.
3. Rama de producción: `main`. Railway construirá la imagen con el `Dockerfile` incluido.

## 2. Añadir el volumen persistente

En el servicio de la app:

1. **Settings → Volumes → Add Volume** (o botón **+** del lienzo).
2. Monta el volumen en **`/app/data`**.

Todo lo que la app guarde en `DATA_DIR` quedará ahí y sobrevivirá a los redespliegues y a las siestas.

## 3. Configurar las variables

En la pestaña **Variables** del servicio, añade:

| Variable | Valor |
| --- | --- |
| `DATA_DIR` | `/app/data` |
| `USER1_NAME` | `Luiso` |
| `USER1_PASSWORD` | Una clave larga y distinta |
| `USER1_COLOR` | `#7c5cbf` |
| `USER2_NAME` | `Tania` |
| `USER2_PASSWORD` | Otra clave larga y distinta |
| `USER2_COLOR` | `#3f9b6e` |
| `MAX_UPLOAD_MB` | `150` |
| `SESSION_DAYS` | `30` |

No hace falta definir `PORT`: Railway lo inyecta y la app ya lo usa. Las cuentas solo se crean si la base de datos está vacía; si luego migras tu base de datos actual, se conservan las cuentas que ya tienes.

Si prefieres hacerlo por CLI:

```bash
npm install -g @railway/cli
railway login
railway link
railway variable set "DATA_DIR=/app/data" "MAX_UPLOAD_MB=150"
```

## 4. Generar la URL pública

1. **Settings → Networking → Generate Domain**.
2. Elige el puerto `3000` si te lo pregunta (normalmente lo detecta solo).
3. Puedes renombrar el subdominio de Railway para que quede como `https://nuestro-rincon.up.railway.app` desde el propio panel o con:

```bash
railway domain update <subdominio-anterior>.up.railway.app --domain nuestro-rincon
```

Abre la URL en el móvil y en el ordenador: verás la pantalla de acceso de Nuestro Rincón.

## 5. Migrar los datos locales (opcional)

Los datos locales están en `data/` (`rincon.db` y `uploads/`). Para subirlos al volumen de Railway sin perder nada:

1. Para el servidor local para que SQLite cierre bien la base de datos.
2. Sube el contenido al volumen (la raíz del volumen es `/app/data` dentro del contenedor):

```bash
railway volume files upload ./data/rincon.db /rincon.db
railway volume files upload ./data/uploads /uploads
```

3. Comprueba que el volumen tiene los archivos (`railway volume files list /`) y redespliega el servicio.

No subas `rincon.db-wal` ni `rincon.db-shm` si el servidor se paró correctamente: SQLite ya volcó esos cambios en `rincon.db`.

## 6. Evitar las siestas (opcional)

Si no quieres que la primera visita del día tarde o falle:

- Mientras haya una pestaña abierta, el chat mantiene una conexión SSE con un ping cada 25 s, así que el servicio permanece despierto.
- Puedes crear un monitor gratuito (por ejemplo UptimeRobot o cron-job.org) que haga una petición `GET` a `https://TU_URL/api/me` cada 5 minutos.

El consumo de este uso tan pequeño (unos 80 MB de RAM y 0,5 GB de volumen) suele quedar muy por debajo de los 5 $ mensuales, pero conviene revisar **Usage** en Railway de vez en cuando. Sin monitor, la app se duerme y despierta sola con la siguiente visita.

## 7. Ramas y despliegue

- `main`: producción. Railway despliega automáticamente cada push a `main`.
- `develop`: desarrollo. Los cambios se prueban aquí; GitHub Actions ejecuta las pruebas en cada push. Cuando estén listos, se fusionan en `main`.
- Los secretos y los datos (`data/`, `.env`) no se suben a GitHub.

## 8. Copias de seguridad

Guarda de vez en cuando una copia del volumen en tu ordenador:

```bash
railway volume files download /rincon.db ./rincon-backup.db
railway volume files download /uploads ./uploads-backup
```

También puedes explorar el volumen con `railway volume browse /`.

## Alternativa con tarjeta

Si algún día tienes tarjeta y quieres dominio propio (DuckDNS o uno comprado) con una máquina siempre encendida y más disco, Oracle Cloud Always Free sigue siendo la mejor opción: máquina ARM, Docker y cambio de DNS. El `Dockerfile` y `docker-compose.yml` del repositorio sirven igual; solo habría que añadir un proxy HTTPS (Caddy o Nginx) delante.
