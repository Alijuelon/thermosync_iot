/**
 * Centralized API endpoint resolver so the Next.js frontend can talk either
 * to an external Python Flask API (`NEXT_PUBLIC_FLASK_API_URL`) or fall back
 * to the built-in Next.js routes (`/api/iot` and `/api/esp`).
 */

export function getConfiguredFlaskBaseUrl(): string {
  const raw = process.env.NEXT_PUBLIC_FLASK_API_URL || '';
  return raw.trim().replace(/\/+$/, '');
}

export function getIotApiUrl(): string {
  const flaskBase = getConfiguredFlaskBaseUrl();
  if (flaskBase) {
    return `${flaskBase}/api/iot`;
  }
  return '/api/iot';
}

export function getDefaultEspApiUrl(): string | undefined {
  const flaskBase = getConfiguredFlaskBaseUrl();
  if (flaskBase) {
    return `${flaskBase}/api/esp`;
  }
  if (
    typeof window !== 'undefined' &&
    !window.location.hostname.startsWith('ais-')
  ) {
    return `${window.location.origin}/api/esp`;
  }
  return undefined;
}
