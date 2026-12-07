# ADR-006 — Proveedores intercambiables mediante adaptadores

- **Estado:** Aceptada (mandato propietario)
- **Fecha:** 2026-12-06
- **Carrera:** 01
- **Decisores:** Propietario (mandato); Arquitectura Carrera 01

## Contexto
El sistema usará modelos LLM, voz, imagen, vídeo, storage, mensajería y conectores externos. Los proveedores cambian en precio, capacidad, límites y disponibilidad.

## Decisión
Usar patrón de adaptadores con contratos internos estables:
- `Model Gateway` para LLM/embeddings/rerank.
- `Media Provider Adapters` para TTS/STT/imagen/vídeo.
- `Connector Adapters` para GitHub, redes sociales, CRM, email, calendario, facturación, etc.
- `Storage Adapters` para objetos/artefactos.
- Registro de proveedores con capacidades, costes, límites, estado y política de uso.

El núcleo consume interfaces internas; los SDKs/APIs de proveedor quedan confinados al adaptador.

## Alternativas consideradas
1. **Acoplar núcleo a un proveedor.**
   - Pros: implementación rápida.
   - Contras: lock-in, riesgo de coste/cambio de API, incumple mandato.
2. **Abstracción genérica excesiva desde día 1.**
   - Pros: flexibilidad teórica.
   - Contras: sobreingeniería.
3. **Adaptadores mínimos por capacidad (elegida).**
   - Pros: portabilidad realista; bajo acoplamiento.
   - Contras: requiere disciplina de contratos y pruebas de contrato.

## Consecuencias
- Ningún documento de arquitectura nombra proveedor como dependencia del núcleo.
- Los manifests de integración (Carrera 06) registran proveedor concreto como configuración, no como arquitectura.
- Se deben registrar costes/licencias por asset generado (multimedia).

## Riesgos
- Mínimo común denominador pobre. Mitigación: capacidades opcionales declaradas por adaptador.
- Fugas de API propietaria. Mitigación: revisión de límites de módulo.

## Seguimiento
- Definir interfaces de adaptador en Carreras 02/06/19/20/21.
