# Plotema

[![Main CI](https://repo-badges.46.224.229.218.sslip.io/github/ci/tomasmarekk/plotema.svg?workflow=checks.yml&branch=main&variant=secondary&v=ci-main)](https://github.com/tomasmarekk/plotema/actions/workflows/checks.yml)
![Windows, macOS, Linux](https://repo-badges.46.224.229.218.sslip.io/badge/platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux.svg?variant=secondary&logo=ri%3ABsLaptop&valueColor=ffffff&labelTextColor=ffffff)
[![AGPL-3.0](https://repo-badges.46.224.229.218.sslip.io/badge/license-AGPL--3.0.svg?variant=secondary&logo=ri%3AFaBalanceScale&valueColor=ffffff)](../../LICENSE)

[English](../../README.md) · **Español** · [Русский](ru.md) · [Français](fr.md) · [简体中文](zh-CN.md) · [日本語](ja.md) · [한국어](ko.md) · [Deutsch](de.md) · [Português do Brasil](pt-BR.md)

Plotema es un editor de escritorio de código abierto para escribir guiones, novelas e historias ramificadas. Escribe una escena, prueba las decisiones que llevan a ella y luego lee la ruta completa como un guion continuo.

Trabaja sin conexión y sin necesidad de crear una cuenta. Para compartir un proyecto, [configura un espacio de trabajo en tu propio servidor](../../docs/hosting.md) e invita a quienes vayan a escribir o revisar el texto.

**[Descargas](https://github.com/tomasmarekk/plotema/releases)** · [Guía de uso](../../docs/guide.md) · [Copias de seguridad y recuperación](../../docs/guide.md#workspace-backups) · [Motor de ejecución de historias](../../crates/runtime/README.md)

![The Night Watch en el editor de guiones, con el diálogo de Mara y las tramas que confluyen en la escena](../screenshots/writing.png)

## Prueba dos versiones de la misma escena

La primera vez que abres Plotema, se carga *The Last Signal*. Mara está sola en un faro cuando oye una voz conocida por la radio. Su hermano quiere que apague la luz del faro.

1. En **The Night Watch**, elige **Play → Check the logbook → Continue**. Al llegar a **Footsteps Below**, Mara puede mostrarle la página a Ida con **Show Ida the page**.
2. Vuelve al inicio y elige **Answer the call → Continue**. En el mismo rellano de la escalera, Mara ahora puede preguntarle a Eli por la luz con **Ask Eli about the light**.
3. Abre **Inspect path**. En la primera ruta, Mara consigue una página del cuaderno de bitácora. En la segunda, recibe una llamada por radio y gana dos puntos de **Trust**. Selecciona **Edit path in script** para leer la conversación en contexto y reescribirla.

Las dos rutas comparten una única escena, *Footsteps Below*. Basta con cambiar una vez la descripción del sonido de la llave en la cerradura para que el nuevo texto aparezca en ambas rutas.

![Mapa de la historia con las dos ramas que parten de The Night Watch y confluyen en Footsteps Below](../screenshots/story-map.png)

Abre **File → New project** para empezar tu propia historia. Con **File → Projects → Sample project** obtienes una copia nueva del ejemplo.

## Del borrador a la grabación

| Si quieres… | Prueba lo siguiente |
| --- | --- |
| Adelantar una revelación | Reordena las [fichas de escena](../../docs/guide.md#planning-on-scene-cards) y comprueba [qué sabe cada personaje](../../docs/guide.md#checking-what-a-character-knows) al entrar en la escena. |
| Leer un capítulo sin interrupciones | [Escribe de una escena a otra](../../docs/guide.md#writing-across-scenes) sin perder la estructura que te permite navegar por el guion y exportarlo. |
| Comprobar el efecto de una reescritura | [Guarda una ruta como prueba de la historia](../../docs/guide.md#testing-a-story-after-a-rewrite). Vuelve a recorrerla para localizar la primera decisión que haya cambiado. |
| Enviarle el guion a otra persona del equipo | [Prepara el guion](../../docs/guide.md#preparing-a-screenplay) en PDF o Fountain. El intercambio en FDX es experimental. Revisa el resultado en el editor de destino. |
| Actualizar una traducción | Intercambia [archivos XLIFF](../../docs/guide.md#translating-a-project). Cuando cambia el diálogo original, las traducciones aprobadas vuelven a quedar pendientes de revisión. |
| Grabar una segunda toma | [Prepara las escenas de un intérprete](../../docs/guide.md#preparing-actor-sides). Si reescribes una frase ya grabada, Plotema la marca para [volver a grabarla](../../docs/guide.md#preparing-a-recording-session). |

![Tabla de diálogos con las intervenciones de Eli, el estado de grabación y las indicaciones de interpretación para la frase seleccionada](../screenshots/dialogue.png)

## Comparte una versión interactiva de la historia

Abre **File → Delivery → Build**, elige una escena inicial y un idioma y pulsa **Download HTML**. Envía el archivo a quien vaya a leer la historia. Podrá abrirlo sin conexión en un navegador moderno, sin instalar Plotema.

Para incluir la prosa, marca **Include action and directions**. Antes de compartir el archivo, revisa esos párrafos por si contienen notas privadas. [Cómo organizar una prueba de juego sin conexión](../../docs/guide.md#sending-an-offline-playtest)

El mapa de la historia muestra cómo se conectan las escenas. La vista **Locations** muestra dónde ocurren. Si Mara sale del faro ahora, ¿dónde podría estar cuando llegue la próxima llamada?

![Escenas situadas en una carta náutica de la costa de North Point, con rutas entre los distintos lugares](../screenshots/locations.png)

Si desarrollas un videojuego, empieza por el [formato de ejecución y el reproductor de historias](../../crates/runtime/README.md). Las guías de [Godot](../../integrations/godot/README.md), [Unity](../../integrations/unity/README.md) y [Unreal Engine](../../integrations/unreal/README.md) explican cómo integrar Plotema, ofrecen ejemplos y detallan las limitaciones actuales.

## Descarga Plotema

**0.1.0 RC1 es una versión preliminar.** [Haz una copia de seguridad de tu espacio de trabajo](../../docs/guide.md#workspace-backups) antes de abrir un proyecto existente. En la [página de versiones](https://github.com/tomasmarekk/plotema/releases), busca el paquete adecuado para tu equipo.

| Sistema | Paquete de escritorio |
| --- | --- |
| Windows x64 | Instalador `-setup.exe` o ejecutable independiente `.exe` |
| macOS | `.dmg` para chips de Apple (`arm64`) o Intel (`x64`) |
| Linux x64 | `.deb` o `.AppImage` |

Las versiones para Windows se distribuyen sin firma. Las de macOS llevan una firma ad hoc y carecen de certificación notarial de Apple. El sistema operativo podría bloquearlas. Usa `SHA256SUMS` para verificar el archivo descargado.

### Ejecución desde el código fuente

Instala la versión estable de Rust, Node.js 24 LTS (24.7 o posterior), npm, tar y los [requisitos previos de Tauri 2](https://v2.tauri.app/start/prerequisites/) para tu plataforma. Desde la raíz del repositorio, ejecuta los siguientes comandos.

```sh
rustup target add wasm32-unknown-unknown
npm ci
npm run desktop
```

Consulta las [opciones de compilación de la aplicación de escritorio](../../docs/guide.md#desktop-development) y la sección de [arquitectura y comprobaciones](../../docs/guide.md#architecture-and-checks) para saber cómo ejecutar las pruebas.

## Ayuda a mejorar Plotema

Si algo falla, [abre una incidencia](https://github.com/tomasmarekk/plotema/issues) e indica tu sistema operativo, la versión de Plotema, los pasos que seguiste y el resultado que esperabas. Un ejemplo breve con *The Last Signal* ayuda a reproducir el problema sin tener que compartir tu manuscrito.

Plotema se distribuye bajo la licencia [GNU Affero General Public License v3.0](../../LICENSE).
