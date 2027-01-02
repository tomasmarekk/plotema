![The Night Watch en el editor de guiones de Plotema, con la escaleta y dos tramas que se cruzan](../screenshots/writing.png)

[![Main CI](https://repo-badges.46.224.229.218.sslip.io/github/ci/tomasmarekk/plotema.svg?workflow=checks.yml&branch=main&variant=secondary&v=ci-main)](https://github.com/tomasmarekk/plotema/actions/workflows/checks.yml)
![Windows, macOS, Linux](https://repo-badges.46.224.229.218.sslip.io/badge/platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux.svg?variant=secondary&logo=ri%3ABsLaptop&valueColor=ffffff&labelTextColor=ffffff)
[![AGPL-3.0](https://repo-badges.46.224.229.218.sslip.io/badge/license-AGPL--3.0.svg?variant=secondary&logo=ri%3AFaBalanceScale&valueColor=ffffff)](../../LICENSE)

**Software de código abierto para escribir guiones de cine, televisión y videojuegos.**

Escribe un guion, traza la estructura de una temporada o crea diálogos que cambien según las decisiones del jugador. El guion, el mapa de la historia y la tabla de diálogos comparten las mismas escenas. Basta con reescribir una frase para ver qué traducciones hay que revisar y qué tomas hay que repetir.

Trabaja sin conexión en Windows, macOS o Linux sin necesidad de crear una cuenta. [Aloja un espacio de trabajo compartido](../../docs/hosting.md) para tu equipo de guionistas.

**[Descarga Plotema](#descarga-plotema)** · [Explora el proyecto de ejemplo](#juega-a-the-last-signal) · [Guía de uso](../../docs/guide.md)

**0.1.0 RC1** es una versión preliminar. Si ya tienes datos guardados, [haz una copia de seguridad de tu espacio de trabajo](../../docs/guide.md#workspace-backups) antes de abrirlo con esta versión.

Lee esta página en [English](../../README.md) · **Español** · [Русский](ru.md) · [Français](fr.md) · [简体中文](zh-CN.md) · [日本語](ja.md) · [한국어](ko.md) · [Deutsch](de.md) · [Português do Brasil](pt-BR.md)

## Escribe para cine y televisión

En **File → New project**, elige **Feature film** para crear una escaleta en tres actos o **Series** para planificar los episodios. Si ya tienes la primera frase en mente, empieza con una escena en blanco.

- **Prueba otro comienzo.** Mueve las [tarjetas de escena](../../docs/guide.md#trying-and-saving-a-different-order) y compara el nuevo orden con el de tu borrador antes de aplicar los cambios.
- **Encuentra la frase justa.** Lee [distintas versiones de un diálogo](../../docs/guide.md#trying-alternate-lines) en contexto, escribe [dos voces simultáneas](../../docs/guide.md#writing-two-voices-at-once) o ensaya un papel en una [lectura de mesa](../../docs/guide.md#rehearsing-a-script-or-a-played-path) con tus intervenciones ocultas.
- **Planifica el rodaje.** Sincroniza las [viñetas del storyboard](../../docs/guide.md#cutting-a-storyboard) con los diálogos, [consulta quién aparece en cada escena](../../docs/guide.md#tracking-a-cast-across-scenes) y [haz una lista de la utilería y el vestuario](../../docs/guide.md#breaking-down-a-script-for-production).
- **Distribuye las páginas revisadas.** Conserva la numeración de las páginas al reescribir el guion y [exporta solo las que hayan cambiado](../../docs/guide.md#issuing-pages-to-cast-and-crew) para el reparto y el equipo técnico.

**Pruébalo en el proyecto de ejemplo.** En *The Last Signal*, selecciona **The Night Watch** y abre [Storyboard](../../docs/guide.md#cutting-a-storyboard). En `00:07.400`, el storyboard corta a un plano de la reacción de Mara mientras Eli sigue hablando. Adelanta el corte y observa cómo cambia la escena.

¿Escribes una novela? [Pasa de una escena a otra sin dejar de escribir](../../docs/guide.md#writing-across-scenes) con el esquema de capítulos a la vista. También hay [plantillas de proyecto](../../docs/guide.md#starting-from-a-template) para obras de teatro y ficciones sonoras.

## Escribe para videojuegos y ficción interactiva

Conecta las escenas en el mapa de la historia. Haz que una respuesta dependa de una decisión anterior, juega para probar el resultado y [edita todo el recorrido como un guion continuo](../../docs/guide.md#writing-along-a-playable-path).

![En el mapa de la historia, de The Night Watch salen dos rutas que pasan por A Familiar Voice y The Logbook y vuelven a unirse en Footsteps Below](../screenshots/story-map.png)

### Juega a The Last Signal

Por la radio se oye una voz que parece la del hermano desaparecido de Mara. ¿Respondes o consultas el libro de registro del faro? Ambas opciones llevan a la misma escalera, pero cada una desbloquea una respuesta distinta.

<details>
<summary>Prueba las dos rutas y reescribe la escena que tienen en común</summary>

Al crear un espacio de trabajo en la aplicación de escritorio se abre *The Last Signal*. Para empezar con una copia nueva, elige **File → Projects → Sample project**.

1. En **The Night Watch**, elige **Play → Check the logbook → Continue**. En **Footsteps Below**, abre **Inspect path**. El valor de **Evidence** es **Logbook**, así que Mara puede mostrarle la página a Ida con **Show Ida the page**.
2. Elige **Restart → Answer the call → Continue**. Al volver a la misma escena, el valor de **Evidence** es ahora **Radio call** y el de **Trust** es **2**. Mara puede preguntarle a Eli por la luz con **Ask Eli about the light**.
3. Elige **Edit path in script**. Modifica «A key scrapes in the lock» y vuelve a recorrer las dos rutas. Con un solo cambio, la escena se actualiza en ambas.

</details>

[Guarda una ruta como prueba de la historia](../../docs/guide.md#testing-a-story-after-a-rewrite) para detectar si al reescribir el guion cambian las opciones disponibles, el estado de la historia o los finales.

## Cuida la coherencia de la historia

Mara encuentra dos monedas en su abrigo. ¿Oyó el jugador la conversación que explica por qué son importantes? [Compara las rutas](../../docs/guide.md#checking-setups-and-payoffs) para descubrir en cuál se omite esa conversación.

En cualquier intervención del diálogo, consulta [qué saben los personajes](../../docs/guide.md#checking-what-a-character-knows) y [quién tiene un objeto concreto](../../docs/guide.md#tracking-an-object-through-a-story). Reutiliza las [fichas de los personajes](../../docs/guide.md#reusing-a-cast-in-another-project) y las [entradas sobre el mundo de la historia y sus localizaciones](../../docs/guide.md#reusing-a-world-across-episodes) de un episodio a otro.

## Lleva los diálogos al estudio de grabación

La primera intervención de Eli en *The Night Watch* lleva las etiquetas **Final** y **Recorded**.

![La primera llamada de Eli por radio figura como Final y Recorded en la tabla de diálogos](../screenshots/dialogue.png)

Cambia «Can you see us?» por «Can you still see us?» y abre **Dialogue**. La frase ahora lleva las etiquetas **In review** y **Pickup**. El equipo puede ver qué toma hay que repetir.

- **Para el reparto**, [prepara separatas](../../docs/guide.md#preparing-actor-sides) con las escenas elegidas, los pies de diálogo de los demás personajes y una nota para cada intérprete.
- **Para la dirección**, [planifica una sesión de grabación](../../docs/guide.md#preparing-a-recording-session), compara tomas y lleva un registro de las frases que hay que volver a grabar.
- **Para el equipo de traducción**, [intercambia archivos XLIFF](../../docs/guide.md#exchange-translations-with-a-localization-team) y revisa las traducciones aprobadas cuando cambie el diálogo original.

## Escribe en equipo

[Reparte las escenas entre los guionistas](../../docs/guide.md#assigning-scenes-to-writers), sugiere cambios en una frase concreta y [revisa las modificaciones](../../docs/guide.md#reviewing-a-script) con el equipo en el navegador. Compara versiones y [recupera una frase anterior](../../docs/guide.md#tracking-versions-and-recovering-a-line) sin sustituir todo el borrador.

## Comparte un guion o una historia jugable

**Guiones.** Elige **File → Page preview → Save PDF** para obtener una [copia de lectura](../../docs/guide.md#preparing-a-screenplay). [Importa](../../docs/guide.md#reviewing-a-screenplay-before-import) o [exporta](../../docs/guide.md#sending-an-editable-screenplay) guiones en formato Fountain y Final Draft FDX. El intercambio de archivos FDX es experimental. Comprueba el resultado en el editor de destino.

**Pruebas de juego sin conexión.** Los lectores pueden abrir un único archivo HTML en un navegador moderno y [enviarte su recorrido con comentarios](../../docs/guide.md#reviewing-feedback-from-several-branches). No necesitan instalar nada ni crear una cuenta.

<details>
<summary>Prepara una prueba de juego sin conexión de The Last Signal</summary>

1. Abre **File → Delivery → Build**. Elige la escena inicial y qué parte de la historia quieres incluir. Para el proyecto de ejemplo, activa **Include action and directions** para que los lectores vean la página del libro de registro y lo que ocurre en la escalera.
2. Añade las traducciones si las hay y elige **Download HTML**. Abre el archivo sin conexión y prueba las dos rutas.

</details>

[Revisa el archivo antes de compartirlo](../../docs/guide.md#sending-an-offline-playtest). Los lectores pueden examinar todas las ramas incluidas, incluso las opciones bloqueadas, además del texto original y las traducciones seleccionadas. Los archivos de audio se mantienen aparte.

**Videojuegos.** [Importa enlaces estáticos de Twine](../../docs/guide.md#bringing-a-branching-story-from-twine) o crea tus propias ramificaciones. Plotema no ejecuta scripts ni macros de Twine. Consulta la documentación del [motor de ejecución de historias](../../crates/runtime/README.md) y las guías de [Unreal Engine](../../integrations/unreal/README.md), [Unity](../../integrations/unity/README.md) y [diálogos reactivos en Godot](../../integrations/godot/README.md).

## Descarga Plotema

Busca la versión **0.1.0 RC1** en [GitHub Releases](https://github.com/tomasmarekk/plotema/releases). Si los paquetes aún no aparecen, puedes [ejecutar Plotema desde el código fuente](#ejecutar-plotema-desde-el-código-fuente). La aplicación muestra la etiqueta RC1 en **Settings**.

| Sistema | Paquete de escritorio |
| --- | --- |
| Windows x64 | Instalador `-windows-x64-setup.exe` o aplicación sin instalación `-windows-x64.exe` |
| macOS | `.dmg` para chips de Apple (`arm64`) o Intel (`x64`) |
| Linux x64 | `.deb` o `.AppImage` |

Las versiones para Windows no están firmadas. La aplicación sin instalación requiere WebView2 y usa tu espacio de trabajo habitual de forma predeterminada. Las versiones para macOS tienen una firma ad hoc y no están notarizadas por Apple. Es posible que tu sistema operativo bloquee estas versiones. Compara el hash SHA-256 del archivo con el valor correspondiente en `SHA256SUMS`.

### Ejecutar Plotema desde el código fuente

<details>
<summary>Compila y ejecuta el editor de escritorio</summary>

Instala la versión estable de Rust mediante rustup, Node.js 24 LTS (24.7 o posterior), npm, tar y los [requisitos previos de Tauri 2](https://v2.tauri.app/start/prerequisites/). Ejecuta estos comandos desde la raíz del repositorio.

```sh
rustup target add wasm32-unknown-unknown
npm ci
npm run desktop
```

Consulta las opciones de compilación en [Desarrollo de la aplicación de escritorio](../../docs/guide.md#desktop-development) y las pruebas en [Arquitectura y comprobaciones](../../docs/guide.md#architecture-and-checks).

</details>

### Controla Plotema con el SDK y MCP

Con el [SDK de Node.js y el servidor MCP](../../sdk/README.md) puedes editar guiones, probar rutas y controlar el editor de escritorio. Tras instalar las dependencias, ejecuta `npm run sdk:build`. En el cliente MCP, empieza con `plotema_projects` y `plotema_scenes`. Añade `--write` para permitir cambios.

### Ayuda a mejorar Plotema

Al [informar de un problema](https://github.com/tomasmarekk/plotema/issues), indica tu sistema operativo, la versión de Plotema, los pasos que seguiste, qué esperabas que ocurriera y qué ocurrió. Usar un ejemplo de *The Last Signal* te permite mantener tu manuscrito en privado.

Plotema se distribuye bajo la licencia [GNU Affero General Public License, exclusivamente en su versión 3](../../LICENSE) (`AGPL-3.0-only`).
