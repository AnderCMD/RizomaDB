<p align="center"><img src="https://raw.githubusercontent.com/AnderCMD/RizomaDB/main/assets/brand/logo-mark.svg" alt="RizomaDB" width="56"></p>

# CI/CD

Cómo viaja un cambio desde una rama hasta las personas usuarias, y qué es automático.

```
rama de funcionalidad ──push o PR──▶ dev ──PR (flujo Promote)──▶ main ──▶ sitio de documentación (GitHub Pages)
                                                            └──etiqueta v*──▶ flujo Release ──▶ (release de GitHub) ──▶ Marketplace
```

| Flujo | Se ejecuta en | Qué hace |
|---|---|---|
| `ci.yml` | push y pull request a `main` o `dev` | lint, compilación, comprobación de tipos, auditoría de licencias, verificación de que las páginas de referencia generadas están al día, las suites de pruebas contra contenedores de motores reales (un segundo trabajo, `engines-extra`, levanta CockroachDB, YugabyteDB, InfluxDB 3, Firestore y HydraDB desde el archivo compose), benchmarks, compila el VSIX y lo conserva como artefacto (14 días), compila el sitio de documentación, compila y prueba el VSIX de linux-x64 (`platform-package`), busca secretos (gitleaks) y ejecuta CodeQL. Un push más reciente reemplaza una ejecución en curso. |
| `pages.yml` | push a `main` que toque `docs/`, `site/` o el flujo, o manual | compila el sitio VitePress (inglés y español) y lo despliega en GitHub Pages. |
| `promote.yml` | manual | abre el pull request `dev` → `main` si dev tiene commits que main no tiene. |
| `release.yml` | etiqueta `v*`, o manual | compila el VSIX universal y uno por plataforma (con la biblioteca nativa de DuckDB), comprueba su tamaño, genera el SBOM y las sumas de verificación, atestigua la procedencia y los adjunta al release de GitHub (las notas salen de `CHANGELOG.md`). Un segundo job, `marketplace`, publica después el VSIX **universal** en el Marketplace de VS Code con `vsce publish --oidc` (publicación de confianza: no se guarda ningún token ni PAT). Solo corre con una etiqueta y no espera a nadie: el entorno `marketplace` no tiene revisor obligatorio (quitado el 2026-11-04), así que subir una etiqueta `v*` publica. Los VSIX por plataforma (con DuckDB) quedan solo en el release de GitHub. |
| `prune-releases.yml` | después de una ejecución correcta de *Release* iniciada por una etiqueta `v*`, o manual (en simulación salvo que lo desmarques) | conserva en GitHub las tres versiones `vX.Y.Z` más nuevas (la nueva y las dos anteriores) y borra los releases de GitHub más antiguos, con sus VSIX, y sus etiquetas (`scripts/prune-releases.sh`). El Marketplace conserva todas las versiones; ahí no se toca nada. |

Lo único que publica en el Marketplace es una etiqueta `v*`, y el entorno `marketplace` solo acepta despliegues desde esas etiquetas, así que la persona responsable es la puerta al ser quien sube la etiqueta. Open VSX no está publicado.

## Ajustes del repositorio
Son ajustes del repositorio, no código, así que los flujos no los aplican. Aplicados el 2026-11-04 (cambian respecto a las reglas del 2026-10-22):
- `main` es la estricta: se exige un pull request (con 0 aprobaciones), deben pasar las comprobaciones `test`, `engines-extra`, `site` y `secrets`, la rama debe estar actualizada con `main` antes de fusionar, y las reglas se aplican también a los administradores, así que la persona responsable tampoco puede saltárselas. Se bloquean los force-push y los borrados. No se exigen historial lineal, commits firmados, resolución de conversaciones ni code owners.
- `dev` es más laxa: no se exige ninguna comprobación ni pull request (haz push directo; la CI se ejecuta igualmente en cada push pero no lo condiciona, así que ejecuta antes los equivalentes locales de abajo), las reglas no se aplican a los administradores, la rama no necesita estar actualizada y se bloquean los force-push y los borrados.
- El token por defecto de los flujos es de solo lectura y Actions no puede aprobar pull requests.
- Como `main` debe estar actualizada, un pull request `dev` → `main` queda atrasado en cuanto `main` recibe un commit de fusión; pulsa *Update branch* en el pull request (vuelve a ejecutar las comprobaciones).

No activado: permitir que GitHub Actions cree pull requests (Settings → Actions → General), que `promote.yml` necesita para abrir el pull request `dev` → `main`.

## Equivalentes locales
`pnpm lint && pnpm build && pnpm typecheck && pnpm test`, luego `node scripts/gen-reference.mjs --check` (o sin `--check` para refrescar las páginas de referencia), luego `pnpm --filter rizomadb-client package`. Para el sitio: `cd site && node sync-docs.mjs && cd .. && pnpm --filter @rizomadb/site build`. Los motores que necesitan contenedores se levantan con `docker compose -f test/compose/docker-compose.yml up -d <motor>`.

## Hacer un release
1. Sube `version` en `apps/extension/package.json` y añade una sección `## [x.y.z] — fecha` a `CHANGELOG.md` y `CHANGELOG.es.md` (las notas del release de GitHub salen del inglés).
2. Con el CI en verde en `main`, y solo cuando quieras publicar, ponle la etiqueta: `git tag -a vX.Y.Z -m "RizomaDB X.Y.Z" && git push origin vX.Y.Z`. Después no hay ningún paso de aprobación. El flujo *Release* construye el VSIX universal y los seis por plataforma, los adjunta, con `SHA256SUMS`, el SBOM y la atestación de procedencia, al release de GitHub, y el job `marketplace` publica a continuación el VSIX universal; la verificación en el Marketplace tarda unos minutos.
3. Después, descarga `rizomadb-X.Y.Z.vsix` del release y compruébalo (`shasum -a 256 -c SHA256SUMS --ignore-missing` y `gh attestation verify rizomadb-X.Y.Z.vsix --repo AnderCMD/RizomaDB`). Para ensayar una compilación sin publicar, ejecuta *Release* a mano (*Run workflow*): construye los paquetes, pero el job `marketplace` solo corre con etiquetas.

### Configuración única (ya hecha)
- Marketplace → publisher AnderCMD → *Trusted Publishing*: política `RizomaDB release`, proveedor GitHub Actions, propietario `AnderCMD`, repositorio `RizomaDB`, workflow `release.yml`, entorno `marketplace`.
- GitHub → Settings → Environments → `marketplace`: sin revisor obligatorio, despliegues limitados a las etiquetas `v*`.
- Probado: el release `v1.2.5` ejecutó este job y publicó en el Marketplace mediante el intercambio OIDC, sin ningún token.

## Verificar un paquete de una versión
Cada VSIX de una versión viene con `SHA256SUMS`, un SBOM (`sbom.cdx.json`) y una atestación de procedencia de compilación de GitHub. Para comprobar una descarga:

```bash
sha256sum -c SHA256SUMS --ignore-missing
gh attestation verify rizomadb-linux-x64.vsix --repo AnderCMD/RizomaDB
```
La atestación prueba qué ejecución del workflow construyó el archivo; no es un certificado de firma de código.
