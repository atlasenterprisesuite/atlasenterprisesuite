# ATLAS Creator y Final Cut Pro para Mac

Este adaptador MCP local usa la entrada y salida estándar (stdio). Funciona en un cliente MCP de escritorio en el Mac donde están los medios. No registra herramientas en la cuenta de ChatGPT, en Supabase ni en el servidor compartido. Usa un proceso por usuario y una carpeta privada por proyecto. Solo coloca allí medios de confianza que quieras autorizar. El XML contiene rutas locales y referencia los originales. Mantén los archivos en su lugar.

## Configuración

Desde la raíz del repositorio, con Node 22 o superior y ffprobe en PATH, ejecuta en Terminal

```sh
mkdir -p "$HOME/Movies/ATLAS"
node packages/creator/final-cut.mjs "$HOME/Movies/ATLAS" --config --allow-open
```

Agrega la entrada atlas-final-cut que imprime el comando a mcpServers en tu cliente local y reinícialo. Conserva las demás entradas. Para exportar sin abrir aplicaciones omite --allow-open. Si descargaste el archivo suelto, cambia packages/creator/final-cut.mjs por su ruta.

## Primer montaje

Coloca toma.mov y mezcla.wav en esa carpeta. Solicita al cliente que llame a atlas_final_cut con estos argumentos

```json
{"video":"toma.mov","audio":"mezcla.wav","title":"Tu Mano Me Sostiene","open":true}
```

En Final Cut elige la biblioteca y verifica imagen, duración y audio. La pista original sigue activa. Silénciala si solo quieres escuchar la mezcla. La pista adicional empieza en cero y se recorta al final de la imagen. Ajusta manualmente el desfase del playback. No hay sincronización labial automática. Si recibes open-failed, importa el XML generado desde Archivo > Importar > XML. open-requested indica únicamente que macOS aceptó la solicitud.

Usa video SDR MOV o MP4 con inicio cero, orientación ya aplicada y frecuencia constante de 24, 25, 30, 50, 60 o sus variantes 23.976, 29.97 y 59.94. Usa audio mono o estéreo de 44.1 o 48 kHz. La comparación de tasas nominal y media no detecta todas las variaciones. Normaliza antes las tomas HDR, rotadas o de frecuencia variable del iPhone.

## Pruebas

Con ffmpeg y ffprobe instalados ejecuta
```sh
node --test tests/node/creator-final-cut.test.mjs
```
Sin esas herramientas solo se comprueban el protocolo y restricciones básicas. La prueba sintética no certifica la importación en Final Cut.
