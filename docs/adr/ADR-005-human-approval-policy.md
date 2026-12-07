# ADR-005 — Política de aprobación humana y autoridad delegada

- **Estado:** Aceptada (mandato propietario)
- **Fecha:** 2026-12-06
- **Carrera:** 01
- **Decisores:** Propietario (mandato); Arquitectura Carrera 01

## Contexto
El AI CEO tendrá autonomía delegada pero el propietario conserva autoridad legal y final. Ciertas acciones tienen impacto financiero, legal, reputacional o irreversible.

## Decisión
Modelo de autoridad por capas:
- **Política declarativa** por tenant/agente/herramienta/acción: `deny | allow | allow_with_limits | require_approval`.
- **Aprobación humana** obligatoria para: transferencias/pagos, contratación, firma/aceptación de términos, compromisos legales, cambios de propiedad, publicaciones sensibles, comunicaciones masivas, borrado irreversible, acceso a datos restringidos y acciones de alto impacto configuradas.
- **Aprobación válida** solo si es: específica, informada, vinculada a payload/alcance hashado, con expiración, emitida por actor autorizado y auditada. No concede permisos futuros generales.
- **Emergency stop** global y por tenant/worker/agente; revoca leases/tokens activos y detiene nuevas ejecuciones.

## Alternativas consideradas
1. **Autonomía total sin aprobación.**
   - Pros: velocidad.
   - Contras: inaceptable por riesgo legal/financiero/reputacional.
2. **Aprobación humana para todo.**
   - Pros: control máximo.
   - Contras: inutiliza la autonomía; no cumple objetivo.
3. **Autonomía delegada con política + aprobaciones de alto impacto (elegida).**
   - Pros: balancea velocidad y control.
   - Contras: requiere motor de políticas y UX de aprobaciones fiable.

## Consecuencias
- El Control Plane incluye `Policy Engine` y `Approval Service`.
- Los workers deben consultar/recibir decisión de política antes de ejecutar acciones sensibles.
- Toda solicitud de aprobación incluye resumen, riesgo, coste estimado, tenant, acción exacta, payload y expiración.

## Riesgos
- Aprobación ambigua. Mitigación: payload estructurado + hash + alcance.
- Bypass por prompt injection. Mitigación: contenido externo es dato no confiable; policy en servidor.
- Fatiga de aprobaciones. Mitigación: solo alto impacto; lotes seguros no aplican a acciones reservadas.

## Seguimiento
- Implementar en Carrera 02 (policy/decision records) y Carrera 22/23 (UI/chat approvals).
