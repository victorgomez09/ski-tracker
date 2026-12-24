- Opción 1: En el Emulador (Android Studio) (La más fácil)
  1. En la barra de herramientas derecha del emulador, pulsa sobre los 3 puntos (...) para abrir los Extended Controls.
  2. Ve a Location > Routes.
  3. Busca una estación (ej. Sierra Nevada), haz clic para poner el punto de salida y otro clic más abajo para la llegada.
  4. Abajo ajusta la velocidad (Playback speed) para simular la velocidad de un esquiador (ej. 3x o usando el perfil de bici/coche).
  5. Dale a Play route e inicia el tracking en la app.

- Opción 2: En un teléfono físico Android
  1. Instala una app para falsificar rutas GPS desde la Play Store, por ejemplo, Lockito o Fake GPS Location - GPS JoyStick.
  2. Ve a los Ajustes de tu móvil > Opciones de desarrollador > Busca Seleccionar aplicación para simular ubicación (Mock locations) y elige la app que acabas de instalar.
  3. Abre esa app, dibuja una pequeña ruta de bajada en alguna montaña y dale a iniciar.
  4. Abre Ski Tracker, dale a Play, ¡y verás cómo te mueves por el mapa y las estadísticas se actualizan en vivo!

## Pruebas de asociación de pistas

Para ejecutar las pruebas de integración del backend, indica una base de datos PostgreSQL con PostGIS. Las pruebas utilizan una tabla temporal y no modifican las pistas existentes.

```sh
cd apps/api
SKI_TRACKER_TEST_DATABASE_URL='<URL de PostgreSQL>' go test ./internal/service -run TestFindMatchedPistePostGIS
```

Sin esa variable, la prueba de integración se omite.