<p align="center"><img src="https://raw.githubusercontent.com/AnderCMD/RizomaDB/main/assets/brand/logo-mark.svg" alt="RizomaDB" width="56"></p>

# Solución de problemas

**No puedo editar una celda.** Se pueden editar las tablas abiertas desde el árbol y las consultas `SELECT * FROM tabla …` de una sola tabla: con clave primaria, documentos de MongoDB o (en SQLite, PostgreSQL, MySQL, SQL Server y Oracle) tablas sin clave primaria cuyas filas se puedan distinguir. Las vistas, las demás consultas y las conexiones de solo lectura no; la rejilla explica cuál aplica. Comprueba que la conexión no sea de solo lectura y que el entorno no sea `prod` con protección de solo lectura.

**La conexión falla en localhost con un error de TLS.** Para `localhost` el formulario desmarca TLS por defecto. Si guardaste una conexión antes con TLS activado, edítala o créala de nuevo. Los servidores reales suelen necesitar TLS; mira la página del motor.

**«Cargar más» nunca aparece.** No hay más filas, o se alcanzó el límite de filas (`rizomadb.query.maxRows`); el pie dice cuál. Las sentencias que no son lecturas no devuelven filas que paginar.

**Las páginas repiten o se saltan filas.** La paginación vuelve a ejecutar la consulta y salta las filas ya mostradas, así que sin un `ORDER BY` el motor puede devolver las filas en otro orden. Ordena el resultado en la consulta o en el cuadro de orden.

**Se rechaza un filtro.** El texto no puede contener `;`, comentarios ni corchetes sin pareja. Escribe una sola condición.

**El árbol no muestra tablas de HydraDB.** HydraDB no puede listar etiquetas. Escribe las que quieras en el campo *Etiquetas que se muestran en el árbol* de la conexión.

**HydraDB responde «internal query execution error».** Casi siempre es un **ID de celda** equivocado; HydraDB no puede listar celdas, así que pregunta al operador.

**Todo es de solo lectura después de editar un archivo de política.** Un archivo de política que no se puede leer hace que todas las escrituras fallen por seguridad. Abre el canal de salida *RizomaDB policy* para ver el error.

**Una pantalla está en el idioma equivocado.** Cambia `rizomadb.language` y reabre las pantallas abiertas. Los nombres de comandos y ajustes siguen el idioma de VS Code.

**Todos los botones de ejecutar dicen que ya hay una consulta en curso.** Un motor que ignoraba Cancelar dejaba la ejecución abierta para siempre. Ahora se abandona 1,5 segundos después de cancelar (o tras `rizomadb.query.timeoutSeconds`) y esa conexión se cierra; vuelve a ejecutar y se reconecta. Si aun así lo ves, ejecuta **RizomaDB: Desconectar todas**.

**Una sentencia tarda en empezar justo después de conectar (Oracle y otros diccionarios grandes).** El autocompletado y los diagnósticos leen el diccionario de datos por la misma sesión que tus sentencias, que el motor ejecuta de una en una. Esa lectura espera mientras corre una sentencia tuya y se divide en consultas pequeñas, así que tu sentencia espera como mucho a una de ellas, no a todo el esquema. La lectura dispone de 60 segundos de trabajo del diccionario en total y, si falla o es demasiado lenta, no se reintenta durante 2 minutos. Las sentencias que ejecutas tú no tienen ese límite.

**Una conexión que usaba aparece como desconectada.** Abrir otra conexión la cierra mientras `rizomadb.connections.singleActive` esté activado (por defecto), y `rizomadb.connections.idleMinutes`, si lo pones por encima de `0`, la cierra tras esos minutos sin uso. En ambos casos se reconecta cuando ejecutas algo.

**Oracle anterior a 12.1 (11g, «NJS-138»).** RizomaDB pasa solo a su modo de compatibilidad, que usa el driver JDBC de Oracle incluido en la extensión: no hay que instalar nada salvo Java 8 o posterior. Si dice que no encontró Java, instala uno (de cualquier proveedor) o indica en `rizomadb.oracle.javaPath` la ruta de su ejecutable `java`. Si el proceso de compatibilidad termina de forma inesperada, el mensaje trae la última línea de error de Java. Detalles: [Oracle](../motores/oracle.md#oracle-11g-y-anteriores-modo-de-compatibilidad).

**Una pantalla dice «Could not register service worker» o se queda en blanco.** Es un problema de VS Code, no de la extensión: cierra todas las ventanas de VS Code y ábrelo de nuevo. Si se repite, cierra VS Code por completo y borra la carpeta de caché `Service Worker` (en macOS, `~/Library/Application Support/Code/Service Worker`).

**La ventana se pone lenta o se congela con una base de datos enorme.** Un nodo lista como máximo 2.000 tablas (usa **Abrir datos de la tabla** desde la paleta de comandos para llegar a cualquiera), y el autocompletado SQL lee solo nombres de tablas en esquemas de más de 1.500 tablas. Un servidor que no responde se abandona a los 45 segundos. Si aun así pasa, dinos el motor, cuántas tablas tiene y qué hiciste justo antes.

**Un archivo `.sql` grande (un volcado de datos) no muestra errores subrayados ni autocompletado.** Los archivos de más de 1 MB no se analizan, porque hacerlo en cada pulsación detendría VS Code. Los botones de ejecutar y la ejecución de sentencias siguen funcionando.

**El formulario de conexión volvía a «Nueva conexión» al cambiar de pestaña.** Corregido en 1.2.2: la pantalla ahora conserva lo que escribiste. Actualiza la extensión.

¿Sigues atascado? El canal de salida *RizomaDB policy* y la barra de estado muestran qué está bloqueando una acción. Abre una incidencia con el motor, la versión y los pasos.
