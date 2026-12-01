#!/usr/bin/env bash
# Instala (una sola vez, se puede repetir sin problema) el respaldo diario a las 03:15 en el cron del root.
set -euo pipefail
RAIZ="$(cd "$(dirname "$0")/.." && pwd)"
chmod +x "$RAIZ"/deploy/respaldo-db.sh "$RAIZ"/deploy/restaurar-prueba.sh
LINEA="15 3 * * * $RAIZ/deploy/respaldo-db.sh >> /var/log/comandia-respaldo.log 2>&1"
( crontab -l 2>/dev/null | grep -v 'respaldo-db.sh' ; echo "$LINEA" ) | crontab -
echo "Cron instalado:"; crontab -l | grep respaldo-db.sh
echo "Haciendo el primer respaldo ahora..."
"$RAIZ"/deploy/respaldo-db.sh
