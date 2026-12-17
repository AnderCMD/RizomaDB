<p align="center"><img src="https://raw.githubusercontent.com/AnderCMD/RizomaDB/main/assets/brand/logo-mark.svg" alt="RizomaDB" width="56"></p>

# Oracle Database

**Nivel:** 1 · **Versiones probadas en CI:** Oracle Free 23ai (modo Thin y modo de compatibilidad) y Oracle Database 11g XE 11.2 (modo de compatibilidad); se esperan 12c–21c, no probadas

## Autenticación y transporte
usuario/contraseña en modo thin (no hace falta Oracle Client); wallet/Kerberos NO están implementados. Conecta con un **nombre de servicio** o, para bases antiguas, un **SID**; ambos se pueden rellenar desde una URL `jdbc:oracle:thin:` (mira [Conexiones](../guias/conexiones.md#pegar-una-url-jdbc)). TCPS (TLS), alias TNS y URL OCI NO se admiten. Probado con Oracle Free 23ai por nombre de servicio, SID y descriptor, y con Oracle 11g XE por SID. El modo «thick» con Oracle Client NO se admite.

## Oracle 11g y anteriores: modo de compatibilidad
El modo Thin llega a Oracle Database 12.1 y posteriores. Cuando un servidor responde que es más antiguo (NJS-138), RizomaDB pasa solo a su **modo de compatibilidad**: un pequeño proceso Java (`rizoma-oracle-bridge.jar`, código propio de RizomaDB) que usa el driver JDBC Thin de Oracle `ojdbc8` 19.33, incluido en la extensión. No se descarga nada y no hay que cambiar la base de datos.

- **Necesita Java 8 o posterior** en el equipo. RizomaDB usa `rizomadb.oracle.javaPath` si está definido; si no, `JAVA_HOME`; si no (macOS), `/usr/libexec/java_home`; y si no, `java` del `PATH`. Sin Java, la conexión falla con un mensaje que lo dice.
- **Conectar con Java (JDBC)**, en el formulario de conexión, fuerza este modo con cualquier servidor (útil cuando el modo Thin no puede negociar, por ejemplo con un verificador de contraseñas antiguo).
- En servidores anteriores a 12c, el `FETCH FIRST n ROWS ONLY` que escribe RizomaDB se reescribe con `ROWNUM`, y la lista de esquemas deja fuera por nombre las cuentas propias de la base (no existe la columna `ORACLE_MAINTAINED`).
- Cancelar envía una interrupción dentro de la conexión (`oracle.net.disableOob`), porque la que va fuera de banda la descartan muchos cortafuegos y el reenvío de puertos de Docker.
- Probado con Oracle Database 11g XE 11.2.0.2 (`gvenzl/oracle-xe:11-slim`) con el kit de conformidad (envío por lotes, cancelación, transacciones, parámetros, enteros de 64 bits, diccionario) en `packages/drivers/oracle/src/jdbc.test.ts`, y las sentencias de la rejilla en `apps/extension/src/lib/oracleGrid.integration.test.mts`. Oracle 9i y 10g: no probados (ojdbc8 admite 11.2 y posteriores).

## Capacidades
Igual que PostgreSQL; EXPLAIN mediante PLAN_TABLE. Los sinónimos aparecen en el árbol (un grupo **Sinónimos** por esquema: los del propio esquema y, bajo el esquema actual, los públicos que apuntan a esquemas de usuario) y se autocompletan como las tablas a las que apuntan.

## PL/SQL: salida, errores de compilación y código almacenado
* **DBMS_OUTPUT** se activa en cada sesión (`dbms_output.enable(null)`). Después de cada sentencia que no es una consulta, y después de una que falla, RizomaDB lee las líneas pendientes en un solo viaje y las muestra en el panel de **Mensajes** de los resultados. Se conservan hasta 200.000 caracteres por sentencia; el panel indica cuántas líneas quedaron fuera.
* **Errores de compilación**: tras `CREATE … PROCEDURE | FUNCTION | PACKAGE [BODY] | TRIGGER | TYPE [BODY]`, RizomaDB lee `ALL_ERRORS` de esa unidad y lista cada error con su línea y columna. Oracle por sí solo solo dice «creado con errores de compilación».
* **Código almacenado en el árbol**: cada esquema tiene grupos de **Procedimientos**, **Funciones** y **Paquetes** (de `ALL_OBJECTS`); una unidad que no compila se marca como *no válida* (un paquete, cuando su especificación o su cuerpo no compila). **Abrir el código fuente** construye `CREATE OR REPLACE …` a partir de `ALL_SOURCE` (un paquete da su especificación y su cuerpo, cada uno terminado en `/`), en un editor vinculado a la conexión, así que ejecutarlo recompila la unidad.

Las tres cosas están probadas con Oracle Free 23ai en modo Thin y mediante JDBC, y con Oracle 11g XE (`packages/drivers/oracle/src/plsql.test.ts`). Los triggers y los tipos se compilan y se revisan, pero no aparecen en el árbol.

## Editar tablas sin clave primaria
Si hay un índice único sobre columnas `NOT NULL`, identifica las filas; si no, RizomaDB edita por **ROWID**: la rejilla lee `ROWIDTOCHAR(ROWID)` como una columna oculta llamada `ROWID`, y cada cambio es `… WHERE ROWID = CHARTOROWID(:n)`. Eso alcanza exactamente una fila, también con filas duplicadas y columnas LOB; una fila borrada entretanto se informa como conflicto y no se aplica nada. Probado con Oracle Free 23ai en `packages/core/src/editing.test.ts`.

## Lecturas del diccionario
El esquema, el autocompletado y el árbol leen el diccionario de datos (vistas `ALL_*`) por la misma sesión que tus sentencias, así que cada lectura está limitada a 30 segundos (un tiempo agotado se informa como tal, no como un cuelgue). Una lectura de esquema fallida o lenta no se reintenta durante 2 minutos. En un servidor con más de 50 esquemas, el autocompletado lee primero tu propio esquema y unos pocos más; al escribir `OTRO_ESQUEMA.` lee ese esquema en ese momento, una sola vez.

## Notas de tipos
NUMBER se lee como texto y se convierte (exacto); CLOB y NCLOB como texto, BLOB como bytes. Los tipos de columna muestran su tamaño: `VARCHAR2(10)`, `NUMBER(10,2)`, `RAW(16)`

## Modo de solo lectura
Sin modo de solo lectura de sesión: protección de sentencias en el cliente. `DBMS_SESSION.SLEEP` no se puede interrumpir con la cancelación; las consultas que consumen CPU sí

## Herramientas externas
ninguna (Data Pump necesita herramientas del fabricante)

## Licencia del driver
oracledb thin (Apache-2.0 OR UPL-1.0). Modo de compatibilidad: Oracle JDBC Thin `ojdbc8` 19.33.0.0 bajo los Oracle Free Use Terms and Conditions, distribuido sin modificar con el texto de su licencia (`dist/jdbc/ojdbc8-LICENSE.txt` dentro de la extensión); mira [Licencias de terceros](../legal/licencias-de-terceros.md)

## Pantalla de tabla (filtro, paginación, menú de columna)
Verificada contra un servidor real en `apps/extension/src/lib/engines.integration.test.mts`: Oracle Free 23ai (filtro, paginación, renombrar/tipo/valor por defecto/NOT NULL/agregar/eliminar columna; los nombres son los que Oracle guarda, en mayúsculas).

## Cómo ejecutar las pruebas de integración
`docker compose -f test/compose/docker-compose.yml up -d oracle oracle11` y luego `RZ_ENGINES=oracle pnpm test` (`oracle11` es una imagen x86: en Apple Silicon se ejecuta emulada y tarda unos minutos en arrancar; los puertos están en `test/compose/docker-compose.yml` y los ayudantes en `packages/test-engines`).
