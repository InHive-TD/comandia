#!/usr/bin/env bash
# Respaldo de Comandia: la base de datos y las fotos/llave de cifrado de cada ambiente.
#   respaldo-db.sh            → staging y producción
#   respaldo-db.sh prod       → solo producción (lo usa construir-prod.sh antes de cada promoción)
# TODAS las empresas viven en la misma base (comandia_prod), así que un respaldo cubre a todos los clientes,
# también a los que se den de alta después. No hay nada que configurar por cliente.
# Se guardan 14 días de respaldos diarios y 8 semanas de los del domingo, en /opt/comandia/respaldos (solo root).
# IMPORTANTE: las fotos y la llave que cifra los tokens de pago (_privado/secreto) están en el volumen de fotos.
# Sin esa llave, una base restaurada NO puede leer los tokens de Mercado Pago/Stripe/Clip: por eso se respalda aparte.
set -euo pipefail
umask 077
DESTINO=/opt/comandia/respaldos
mkdir -p "$DESTINO"; chmod 700 "$DESTINO"
QUE="${1:-todo}"
case "$QUE" in prod) AMBIENTES="prod";; stg) AMBIENTES="stg";; todo) AMBIENTES="stg prod";; *) echo "Uso: $0 [prod|stg]"; exit 2;; esac
FECHA="$(date +%F-%H%M)"
FALLO=0
for A in $AMBIENTES; do
  BASE="comandia_$A"; VOL="comandia_fotos_$([ "$A" = prod ] && echo prod || echo staging)"
  ARCHIVO="$DESTINO/$BASE-$FECHA.sql.gz"
  if docker exec comandia-db-1 sh -c "mysqldump -u root -p\"\$MYSQL_ROOT_PASSWORD\" --single-transaction --routines --triggers $BASE" | gzip > "$ARCHIVO" \
     && gzip -t "$ARCHIVO" && [ "$(stat -c %s "$ARCHIVO")" -gt 2000 ] && zcat "$ARCHIVO" | tail -n 3 | grep -q "Dump completed"; then
    echo "Respaldo de base listo: $ARCHIVO ($(du -h "$ARCHIVO" | cut -f1))"
  else
    echo "ERROR: el respaldo de $BASE salió incompleto: $ARCHIVO" >&2; rm -f "$ARCHIVO"; FALLO=1
  fi
  # Fotos + llave de cifrado (volumen de la app). Se usa la propia imagen de la app, que ya está en el servidor.
  FOTOS="$DESTINO/fotos-$A-$FECHA.tar.gz"
  IMAGEN="$([ "$A" = prod ] && echo comandia-app:prod || echo comandia-app:local)"
  if docker run --rm --entrypoint tar -v "$VOL":/datos:ro "$IMAGEN" -czf - -C /datos . > "$FOTOS" && gzip -t "$FOTOS"; then
    echo "Respaldo de fotos y llave listo: $FOTOS ($(du -h "$FOTOS" | cut -f1))"
  else
    echo "ERROR: el respaldo de fotos de $A falló" >&2; rm -f "$FOTOS"; FALLO=1
  fi
done
# Domingo: copia semanal que se conserva 8 semanas
if [ "$(date +%u)" = 7 ] && [ "$FALLO" = 0 ]; then
  mkdir -p "$DESTINO/semanales"
  for F in "$DESTINO"/*-"$FECHA".*gz; do cp -p "$F" "$DESTINO/semanales/"; done
fi
find "$DESTINO" -maxdepth 1 -name '*.gz' -mtime +14 -delete
find "$DESTINO/semanales" -name '*.gz' -mtime +56 -delete 2>/dev/null || true
echo "$(date '+%F %T') $([ $FALLO = 0 ] && echo OK || echo CON-ERRORES)" >> "$DESTINO/ultimo-respaldo.log"
exit $FALLO
