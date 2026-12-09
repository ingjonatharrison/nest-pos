# Abarrotes POS

Sistema de inventario y punto de venta para una tienda de abarrotes. Corre con Node.js, guarda todo en archivos JSON dentro de `data/` y no necesita base de datos ni internet.

Basado en [Nest POS](https://github.com/parrotplaylabs/nest-pos) de Parrot Playlabs (licencia MIT, ver `LICENSE`).

## Qué hace

- **Inventario:** productos con código, categoría, costo, precio de venta, margen y aviso de existencia baja. Cada producto se vende por **pieza**, por **kilo** o por **litro**; los productos a granel se pueden vender en gramos o mililitros (ej. 250 g de huevo de una caja de 20 kg).
- **Nueva venta:** varios productos por venta, precio editable, método de pago. El cliente y la referencia son opcionales.
- **Historial de ventas:** búsqueda por cliente, referencia o notas, con la ganancia de cada venta.
- **Resumen:** valor del inventario (a costo y a precio de venta), alertas de inventario bajo y, por mes: ventas, ingresos, ganancia, mejor día, productos más vendidos, una gráfica de ventas y ganancia por día y un comparativo de los últimos 12 meses.
- **Corte mensual:** al empezar un mes nuevo, el mes anterior se resume en `data/cortes.json` (ventas por día, totales y productos vendidos) y el detalle de cada venta pasa a `data/archivo/ventas-AAAA-MM.json`, que el sistema ya no carga. Así `sales.json` solo tiene el mes en curso y las gráficas de meses pasados se conservan.
- **Importar CSV:** carga o reabastece productos en bloque (suma cantidad a los existentes).
- **Exportar y respaldar:** CSV de inventario y ventas para Excel, y respaldo completo en JSON con opción de restaurar.

## Cómo correrlo (Windows)

```
npm.cmd install
npm.cmd start
```

Abre http://localhost:3848 en el navegador. Si PowerShell bloquea `npm`, usa `npm.cmd` como arriba.

## Configuración de la tienda

Copia `config/shop.example.json` a `config/shop.json` (ese archivo no se sube a Git) y cambia el nombre de la tienda, los métodos de pago, la moneda, etc. También puedes usar variables de entorno; ver `.env.example`.

## Datos

Todo vive en `data/` como JSON. Esa carpeta no se sube a Git porque contiene las ventas reales.

| Archivo | Contenido |
| --- | --- |
| `items.json` | Inventario |
| `sales.json` | Ventas del mes en curso |
| `cortes.json` | Resumen de cada mes cerrado (alimenta las gráficas) |
| `archivo/` | Detalle de las ventas de meses cerrados (no se carga; se puede respaldar o borrar) |
| `restocks.json` | Bitácora de importaciones CSV |

Haz respaldos seguido desde **Resumen → Descargar respaldo**.

## CSV de importación

Columna obligatoria: `name`. Opcionales: `quantity`, `wholesale` (costo), `srp` (precio de venta), `sku`, `category`, `low_stock` y `unit` (`pza`, `kg` o `l`; si se omite, es pieza). En productos a granel, `quantity`, `wholesale` y `srp` van por kilo (o por litro). Hay un ejemplo en `productos_prueba.csv`. Los encabezados se escriben en inglés porque así los lee el sistema. Los productos se buscan primero por `sku` y luego por nombre, y a los que ya existen se les suma la cantidad.

## Licencia

MIT, ver [LICENSE](LICENSE).
