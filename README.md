# Cáceres Kart · Simulador

Simulador de karts del circuito real de Cáceres Kart (Torreorgaz), pensado para el móvil. Sin librerías ni paso de compilación: módulos de JavaScript y WebGL2.

**Jugar:** https://marioherrera97.github.io/caceres-kart/

## Qué es real y qué es aproximado

| Elemento | De dónde sale |
|---|---|
| Trazado y anchura | Bordes del asfalto medidos sobre la ortofoto PNOA (1.041 m, entre 6,5 y 9,3 m de ancho) |
| Cuestas y peraltes | LiDAR PNOA de 2023 a 1 m dentro del recinto, MDT05 fuera |
| Color del suelo, caminos, roderas | Ortofoto PNOA (14 cm/píxel cerca, 1 m lejos) |
| Árboles, edificios, coches, valla, pórticos | Posición tomada de la ortofoto; alturas de árboles del modelo de vegetación del IGN |
| Horizonte | Perfil de las sierras calculado con el MDT del IGN hasta 58 km |
| Muros de neumáticos, banderas, parrilla | Colores y colocación según fotos del circuito; la posición exacta es aproximada |
| Fachadas, alturas de edificios, bordes de hormigón | Aproximados |
| Física | Modelo propio de cuatro ruedas; no está calibrado con telemetría de los karts reales |

## Controles

| Móvil | PC | Acción |
|---|---|---|
| Pedal de gas | W / ↑ | Acelerar (baja el dedo para soltar poco a poco) |
| Pedal de freno | S / ↓ | Frenar · marcha atrás parado |
| Volante, inclinar o botones | A D / ← → | Dirección |
| Cámara | C | Casco, volante, persecución, TV, dron |
| Flecha circular | R | Volver a la pista |
| Pausa | P / Esc | Pausa y ajustes |
| Minimapa | V | Sobrevolar el circuito |
| Ajustes | T · L · G · M | Ayudas · trazada · fantasma · sonido |
| — | O | Piloto automático (no cuenta para el récord) |

También funciona con mando. En la dirección: `?demo` arranca con piloto automático, `?demo=race` una carrera, `&cam=0…4` elige cámara y `&q=baja|media|alta` los gráficos.

## Física (`src/physics.js`)

Chasis rígido sobre cuatro ruedas a 240 pasos por segundo. Cada rueda tiene su carga, su superficie y su deslizamiento. El eje trasero es macizo, así que el kart subvira hasta que el avance de la dirección descarga la rueda trasera interior. Motor y freno actúan solo detrás. Los bordes, la hierba y los baches levantan las ruedas de verdad.

## Regenerar los datos

```
python3 tools/build_scene.py carpeta_descargas    # ortofoto, relieve, árboles, edificios, horizonte
python3 tools/build_assets.py carpeta_descargas   # cielo, follaje, ruido y kart ligero de los rivales
```

## Créditos

- Obra derivada de LiDAR-PNOA-cob3 2022-2025, ortofoto PNOA, MDT05/25/200 y MDSn, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) [scne.es](https://www.scne.es/).
- Cielo: «Kloofendal 48d Partly Cloudy (Pure Sky)», Poly Haven, CC0.
- Kart y puesto de conducción modelados en Blender.
