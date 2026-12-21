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

## Relieve del circuito

Obra derivada de [LiDAR-PNOA-cob3 2022-2025](https://centrodedescargas.cnig.es/CentroDescargas/detalleArchivo?sec=11991457), ortofoto PNOA y MDT05 IGN, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) [scne.es](https://www.scne.es/). La tesela de Extremadura de 2023 cubre toda la pista. Se filtran los retornos de suelo, se descartan valores atípicos locales y se suaviza una rejilla de 1 m. El MDT05 completa el entorno exterior. Se conserva la longitud del simulador y se ajustan las coordenadas de muestreo a la ortofoto.

El eje va de 430,01 a 436,28 m de altitud, con 6,28 m de desnivel calculado antes de redondear. El 95 % de los 39.847 puntos de suelo seleccionados dentro del trazado queda a menos de 4,1 cm de la superficie interpolada. Es una medida de ajuste a la propia nube, no una certificación topográfica.


## Vista de casco

Pulsa C para cambiar de vista. Casco ofrece un campo más amplio y Volante acerca los instrumentos. El volante y los guantes giran juntos. La pantalla muestra velocidad, revoluciones y vuelta. El conjunto para primer plano se carga aparte y mantiene la cámara sencilla como respaldo. Para arrancar directamente en esta vista con el piloto automático, añade `?demo&cam=4` a la dirección.
