# Cáceres Kart · Simulador WebGPU

Simulador de karts del circuito de Cáceres Kart (Torreorgaz), con el trazado real (≈1.050 m) reconstruido desde la vista satélite. Kart modelado y horneado en Blender, físicas propias y render en WebGPU sin librerías (con respaldo WebGL2 para navegadores sin WebGPU).

**Jugar:** https://marioherrera97.github.io/caceres-kart/

Funciona en cualquier navegador actual: usa WebGPU si está disponible (Chrome/Edge, Chrome Android, Safari iOS 26+) y si no WebGL2 (iPhone con iOS 15–18, Firefox, etc.).

## Controles

| PC | Móvil | Acción |
|---|---|---|
| W / ↑ | botón verde | Acelerar |
| S / ↓ | botón rojo | Frenar · marcha atrás parado |
| A D / ← → | arrastrar en la mitad izquierda | Dirección |
| C | 🎥 | Cámara (persecución · casco · TV · dron · volante) |
| R | ↺ | Volver a la pista |
| V · clic en el minimapa | 🗺 | Sobrevolar el circuito (recorrido o panorámica) |
| P / Esc | ❚❚ | Pausa |
| O | — | Piloto automático |

También funciona con mando (stick izquierdo, RT acelera, LT frena, Y cámara). El mejor tiempo y el fantasma se guardan en tu navegador.

## Relieve

La pista tiene sus desniveles reales (unos 6 m entre la meta, que es el punto más bajo, y la parte alta junto a la carretera). Salen del **MDT05 del IGN** (malla de 5 m obtenida de la clase suelo del vuelo PNOA-LiDAR), descargado por WCS y suavizado para quitar el escalonado de 1 m que trae el servicio. `tools/build_terrain.py` georreferencia el trazado con el de OpenStreetMap, descarga el MDT y genera `src/terrainData.js`. Las pendientes afectan a la física (la gravedad empuja cuesta abajo y hacia el lado bajo del peralte), a la orientación del kart y a todo el escenario.

Datos de elevación: © Instituto Geográfico Nacional (IGN), CC BY 4.0. Trazado de referencia: © colaboradores de OpenStreetMap, ODbL.

