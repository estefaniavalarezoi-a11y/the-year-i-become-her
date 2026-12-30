# Acceso solo para compradoras (Hotmart)

Webhook: `https://the-year-i-become-her.estefaniavalarezoi.workers.dev/api/hotmart`

Secretos del Worker en Cloudflare (tipo Secret): `HOTMART_HOTTOK`, `SUPABASE_SERVICE_KEY`. Opcional: `HOTMART_PRODUCT_ID`.
Eventos que usa: PURCHASE_APPROVED / PURCHASE_COMPLETE (habilita y manda el link), PURCHASE_REFUNDED / PURCHASE_CHARGEBACK / PURCHASE_CANCELED (cierra la cuenta, solo las que abrió el webhook).
Pruebas: `node --test worker/hotmart.test.mjs`
