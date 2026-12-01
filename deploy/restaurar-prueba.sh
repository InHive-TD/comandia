#!/usr/bin/env bash
# Comprueba que el último respaldo de producción SÍ se puede restaurar: lo carga en una base temporal
# (comandia_restaura_prueba), cuenta empresas, pedidos y pagos, y la borra. No toca producción ni staging.
set -euo pipefail
DESTINO=/opt/comandia/respaldos
ARCHIVO="$(ls -1t "$DESTINO"/comandia_prod-*.sql.gz | head -1)"
echo "Probando con: $ARCHIVO"
SQL='mysql -u root -p"$MYSQL_ROOT_PASSWORD"'
docker exec comandia-db-1 sh -c "$SQL -e 'DROP DATABASE IF EXISTS comandia_restaura_prueba; CREATE DATABASE comandia_restaura_prueba CHARACTER SET utf8mb4'"
zcat "$ARCHIVO" | docker exec -i comandia-db-1 sh -c "$SQL comandia_restaura_prueba"
docker exec comandia-db-1 sh -c "$SQL -N -e \"SELECT 'empresas', COUNT(*) FROM comandia_restaura_prueba.negocios UNION ALL SELECT 'pedidos', COUNT(*) FROM comandia_restaura_prueba.ordenes UNION ALL SELECT 'pagos', COUNT(*) FROM comandia_restaura_prueba.pagos\""
docker exec comandia-db-1 sh -c "$SQL -e 'DROP DATABASE comandia_restaura_prueba'"
echo "Restauración de prueba correcta. (Para restaurar de verdad hay que detener la app de producción; pídeme el procedimiento.)"
